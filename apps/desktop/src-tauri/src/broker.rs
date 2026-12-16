//! 收件、离线补发和日志维护共用一个后台写入线程。
use crate::reconciler::SessionReconciler;
use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::{HeaderValue, StatusCode, header},
    routing::post,
};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use pet_bridge::{
    delivery::{Discovery, EVENTS_ROUTE},
    outbox::Outbox,
};
use pet_core::{
    AppPaths, EventEnvelope, EventKind, IngestAck, JournalStore, MAX_EVENT_BYTES, PetSnapshot,
    SessionKey, Source, StorageError, TurnOutcome, decode_event, paths::wall_clock_ms,
};
use std::{
    fs, io,
    net::{Ipv4Addr, TcpListener},
    sync::{
        Arc, RwLock,
        mpsc::{self, SyncSender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::{broadcast, oneshot};

const RECONCILE_INTERVAL: Duration = Duration::from_millis(500);
const SCAN_INTERVAL: Duration = Duration::from_secs(2);
const COMPACT_INTERVAL: Duration = Duration::from_secs(5 * 60);
const BODY_TIMEOUT: Duration = Duration::from_secs(2);

pub type BrokerError = StorageError;

pub struct BrokerHandle {
    view: BrokerView,
    commands: SyncSender<Work>,
    worker: Option<JoinHandle<()>>,
    server: Option<JoinHandle<()>>,
    stop_server: Option<oneshot::Sender<()>>,
}

#[derive(Clone)]
pub(crate) struct BrokerView(Arc<Shared>);

struct Shared {
    commands: SyncSender<Work>,
    latest: RwLock<PetSnapshot>,
    faults: RwLock<Vec<FaultStage>>,
    updates: broadcast::Sender<PetSnapshot>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FaultStage {
    Listener,
    OutboxScan,
    JournalAppend,
    OutboxConfirm,
    JournalCompact,
}

impl FaultStage {
    fn message(self) -> &'static str {
        match self {
            Self::Listener => "本机入口已停止",
            Self::OutboxScan => "无法扫描待发送区",
            Self::JournalAppend => "事件日志写入失败",
            Self::OutboxConfirm => "待发送区确认失败",
            Self::JournalCompact => "事件日志压缩失败",
        }
    }
}

impl BrokerView {
    fn new(commands: SyncSender<Work>) -> Self {
        Self(Arc::new(Shared {
            commands,
            latest: RwLock::new(PetSnapshot::default()),
            faults: RwLock::new(Vec::new()),
            updates: broadcast::channel(32).0,
        }))
    }

    pub(crate) fn snapshot(&self) -> PetSnapshot {
        self.0.latest.read().unwrap().clone()
    }

    pub(crate) async fn history(&self, action: HistoryAction) -> Result<PetSnapshot, BrokerError> {
        let (reply, result) = oneshot::channel();
        self.0
            .commands
            .try_send(Work::History(action, reply))
            .map_err(|_| io::Error::other("通知服务忙或已停止，请重试"))?;
        result
            .await
            .map_err(|_| io::Error::other("通知写入线程已停止"))?
    }

    pub(crate) fn fault(&self) -> Option<&'static str> {
        self.0
            .faults
            .read()
            .unwrap()
            .first()
            .copied()
            .map(FaultStage::message)
    }

    fn set_fault(&self, stage: FaultStage, _error: &BrokerError) {
        let mut faults = self.0.faults.write().unwrap();
        if !faults.contains(&stage) {
            faults.push(stage);
            drop(faults);
            eprintln!("桌宠通知：{}", stage.message());
        }
    }

    fn track<T>(
        &self,
        stage: FaultStage,
        result: Result<T, BrokerError>,
    ) -> Result<T, BrokerError> {
        match &result {
            Ok(_) => self
                .0
                .faults
                .write()
                .unwrap()
                .retain(|fault| *fault != stage),
            Err(error) => self.set_fault(stage, error),
        }
        result
    }

    fn publish(&self, snapshot: PetSnapshot) {
        let mut latest = self.0.latest.write().unwrap();
        if latest.revision != snapshot.revision {
            *latest = snapshot;
            let _ = self.0.updates.send(latest.clone());
        }
    }
}

pub(crate) struct BrokerStartup {
    paths: AppPaths,
    writer: Option<Writer>,
    recovered: bool,
}

impl BrokerStartup {
    pub(crate) fn new(paths: AppPaths) -> Self {
        Self {
            paths,
            writer: None,
            recovered: false,
        }
    }

    pub(crate) fn attempt(&mut self) -> Result<BrokerHandle, BrokerError> {
        let paths = &self.paths;
        if self.writer.is_none() {
            let journal = JournalStore::open(paths.clone())?;
            let outbox = Outbox::new(paths.clone())?;
            self.writer = Some(Writer::new(journal, outbox));
        }
        let writer = self.writer.as_mut().expect("已打开日志写入器");
        if !self.recovered {
            writer.journal.recover(wall_clock_ms())?;
            self.recovered = true;
        }

        let (commands, jobs) = mpsc::sync_channel(64);
        // 先注册监测，再读初始队列。扫描期间发生的变更会留在频道内。
        let watcher = match watch_outbox(paths, commands.clone()) {
            Ok(watcher) => Some(watcher),
            Err(_) => {
                eprintln!("桌宠通知：无法监测待发送区，继续定时回扫");
                None
            }
        };
        let view = BrokerView::new(commands.clone());
        writer.drain(None, &view)?;
        writer.sync_cursors();
        writer.reconcile(&view);
        *view.0.latest.write().unwrap() = writer.journal.snapshot();

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let discovery = Discovery::new(listener.local_addr()?.port());
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let listener = {
            let _runtime = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };

        let (stop_server, shutdown) = oneshot::channel();
        let mut broker = BrokerHandle {
            view: view.clone(),
            commands: commands.clone(),
            worker: None,
            server: None,
            stop_server: Some(stop_server),
        };
        // 发布完成才交接日志。失败时先断开交接，再回收候命线程。
        let (handoff, waiting) = mpsc::channel::<Writer>();
        let worker_view = view.clone();
        let worker_paths = paths.clone();
        let worker_discovery = discovery.clone();
        broker.worker = Some(
            thread::Builder::new()
                .name("pet-notification-writer".into())
                .spawn(move || {
                    let Ok(mut writer) = waiting.recv() else {
                        return;
                    };
                    let _watcher = watcher;
                    writer.run(jobs, worker_view);
                    // 在仍持有日志写锁时移除本次发现记录。
                    if Discovery::read(&worker_paths)
                        .is_ok_and(|current| current == worker_discovery)
                    {
                        let _ = fs::remove_file(&worker_paths.discovery);
                    }
                })?,
        );
        let app = Router::new()
            .route(EVENTS_ROUTE, post(ingest))
            .with_state(HttpState {
                commands,
                authorization: format!("Bearer {}", discovery.token),
            });
        broker.server = Some(
            thread::Builder::new()
                .name("pet-notification-loopback".into())
                .spawn(move || {
                    runtime.block_on(async {
                        tokio::select! {
                            biased;
                            _ = shutdown => {}
                            result = async { axum::serve(listener, app).await } => {
                                let error = result.err().unwrap_or_else(|| io::Error::other("监听任务意外结束"));
                                view.set_fault(FaultStage::Listener, &error.into());
                            }
                        }
                    });
                })?,
        );
        discovery.publish(paths)?;
        let writer = self.writer.take().expect("启动完成后交接日志写入器");
        if let Err(mpsc::SendError(writer)) = handoff.send(writer) {
            self.writer = Some(writer);
            return Err(io::Error::other("通知写入线程在交接前停止").into());
        }
        Ok(broker)
    }
}

impl BrokerHandle {
    /// 读取日志和补发会执行磁盘操作，应用须从后台启动。
    pub fn start(paths: AppPaths) -> Result<Self, BrokerError> {
        BrokerStartup::new(paths).attempt()
    }

    pub fn snapshot(&self) -> PetSnapshot {
        self.view.snapshot()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<PetSnapshot> {
        self.view.0.updates.subscribe()
    }

    pub async fn history(&self, action: HistoryAction) -> Result<PetSnapshot, BrokerError> {
        self.view.history(action).await
    }

    pub fn rescan(&self) {
        let _ = self.commands.try_send(Work::Rescan);
    }

    pub(crate) fn view(&self) -> BrokerView {
        self.view.clone()
    }
}

impl Drop for BrokerHandle {
    fn drop(&mut self) {
        if let Some(stop) = self.stop_server.take() {
            let _ = stop.send(());
        }
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
        let _ = self.commands.send(Work::Stop);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub enum HistoryAction {
    MarkRead(SessionKey),
    MarkReadMany(Vec<SessionKey>),
    Clear,
}

enum Work {
    History(
        HistoryAction,
        oneshot::Sender<Result<PetSnapshot, BrokerError>>,
    ),
    Ingest(
        Box<EventEnvelope>,
        oneshot::Sender<Result<IngestAck, BrokerError>>,
    ),
    Rescan,
    Stop,
}

struct Writer {
    journal: JournalStore,
    outbox: Outbox,
    reconciler: SessionReconciler,
    pending_confirmations: Vec<String>,
}

impl Writer {
    fn new(journal: JournalStore, outbox: Outbox) -> Self {
        Self::with_reconciler(journal, outbox, SessionReconciler::for_user())
    }

    fn with_reconciler(
        journal: JournalStore,
        outbox: Outbox,
        reconciler: SessionReconciler,
    ) -> Self {
        Self {
            journal,
            outbox,
            reconciler,
            pending_confirmations: Vec::new(),
        }
    }

    fn run(&mut self, jobs: mpsc::Receiver<Work>, view: BrokerView) {
        let mut next_scan = Instant::now() + SCAN_INTERVAL;
        let mut next_reconcile = Instant::now() + RECONCILE_INTERVAL;
        let mut next_compact = Instant::now() + COMPACT_INTERVAL;
        loop {
            let now = Instant::now();
            // 回扫弥补系统休眠以及文件监测漏报，持续有请求时也不能饿死维护。
            if now >= next_scan {
                self.process(None, &view).ok();
                self.reconcile(&view);
                next_scan = Instant::now() + SCAN_INTERVAL;
                next_reconcile = Instant::now() + RECONCILE_INTERVAL;
            } else if now >= next_reconcile {
                if !self.journal.antigravity_stops().is_empty() || self.reconciler.needs_fast_poll()
                {
                    self.reconcile(&view);
                } else {
                    let events = self.reconciler.reconcile_codex(
                        &self.journal.snapshot(),
                        wall_clock_ms(),
                        Some(&self.journal),
                    );
                    self.append_reconciled(events, &view);
                }
                next_reconcile = Instant::now() + RECONCILE_INTERVAL;
            }
            if now >= next_compact {
                self.compact(&view);
                next_compact = Instant::now() + COMPACT_INTERVAL;
            }
            let deadline = next_scan.min(next_compact).min(next_reconcile);
            match jobs.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(Work::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Ok(Work::History(action, reply)) => {
                    let result = match action {
                        HistoryAction::MarkRead(key) => self.journal.mark_read(&key),
                        HistoryAction::MarkReadMany(keys) => self.journal.mark_read_many(&keys),
                        HistoryAction::Clear => self.journal.clear_history(),
                    };
                    if let Ok(snapshot) = &result {
                        view.publish(snapshot.clone());
                    }
                    let _ = reply.send(result);
                }
                Ok(Work::Rescan) => {
                    self.process(None, &view).ok();
                }
                Ok(Work::Ingest(event, reply)) => {
                    let result = self
                        .process(Some(*event), &view)
                        .map(|ack| ack.expect("HTTP 收件应有确认"));
                    let _ = reply.send(result);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    }

    fn compact(&mut self, view: &BrokerView) {
        let result = self.journal.compact(wall_clock_ms());
        if view.track(FaultStage::JournalCompact, result).is_ok() {
            view.publish(self.journal.snapshot());
        }
    }

    fn reconcile(&mut self, view: &BrokerView) {
        self.reconcile_at(view, wall_clock_ms());
    }

    fn reconcile_at(&mut self, view: &BrokerView, now_ms: u64) {
        if !self.journal.antigravity_stops().is_empty() {
            let result = self.reconciler.poll_stops(&mut self.journal, now_ms);
            if !matches!(result, Ok(false)) {
                let _ = view.track(FaultStage::JournalAppend, result);
            }
            view.publish(self.journal.snapshot());
        }
        let snapshot = self.journal.snapshot();
        let events = self
            .reconciler
            .reconcile_with_history(&snapshot, now_ms, Some(&self.journal));
        self.append_reconciled(events, view);
    }

    fn sync_cursors(&mut self) {
        if self.journal.antigravity_stops().is_empty() {
            self.reconciler.sync_cursors(&self.journal.snapshot());
        }
    }

    fn append_reconciled(&mut self, events: Vec<EventEnvelope>, view: &BrokerView) {
        let mut appended = false;
        for event in events {
            if self.append(event, view).is_ok() {
                appended = true;
            }
        }
        if appended {
            let next = self.journal.snapshot();
            self.sync_cursors();
            view.publish(next);
        }
    }

    fn process(
        &mut self,
        incoming: Option<EventEnvelope>,
        view: &BrokerView,
    ) -> Result<Option<IngestAck>, StorageError> {
        let ack = self.drain(incoming, view)?;
        view.publish(self.journal.snapshot());
        Ok(ack)
    }

    fn append(
        &mut self,
        event: EventEnvelope,
        view: &BrokerView,
    ) -> Result<IngestAck, StorageError> {
        let ag = (event.identity.source == Source::Antigravity
            && matches!(
                event.kind,
                EventKind::TurnStarted | EventKind::TurnEnded { .. }
            ))
        .then(|| event.session_key());
        let result = if ag.is_some()
            && matches!(
                event.kind,
                EventKind::TurnEnded {
                    outcome: TurnOutcome::Completed
                }
            ) {
            let (step, waiting) =
                self.reconciler
                    .stop_watermark(&event, &self.journal.snapshot(), wall_clock_ms());
            self.journal.defer_antigravity_stop(event, step, waiting)
        } else {
            self.journal.ingest(event)
        };
        if let Some(key) = ag
            && result.as_ref().is_ok_and(|ack| !ack.duplicate)
        {
            self.reconciler.forget_signals(&key);
        }
        // 重复确认来自去重记录，不会重新执行失败的日志写入。
        if result.as_ref().is_ok_and(|ack| ack.duplicate) {
            return result;
        }
        view.track(FaultStage::JournalAppend, result)
    }

    fn confirm(&mut self, view: &BrokerView) -> Result<(), StorageError> {
        if self.pending_confirmations.is_empty() {
            return Ok(());
        }
        let result = self
            .outbox
            .acknowledge_many(self.pending_confirmations.iter().map(String::as_str));
        view.track(FaultStage::OutboxConfirm, result)?;
        self.pending_confirmations.clear();
        Ok(())
    }

    fn drain(
        &mut self,
        incoming: Option<EventEnvelope>,
        view: &BrokerView,
    ) -> Result<Option<IngestAck>, StorageError> {
        // 重试原有 ID，即使其他进程已经重放确认计划且队列已空。
        self.confirm(view)?;
        self.sync_cursors();
        let pending = view.track(FaultStage::OutboxScan, self.outbox.pending(wall_clock_ms()))?;
        let mut confirmed = Vec::with_capacity(pending.len());
        let mut response = None;
        // HTTP 到达时同时接收先入队的事件，避免抢在来源前一条离线事件之前。
        for queued in pending {
            let ack = self.append(queued.envelope, view)?;
            if incoming
                .as_ref()
                .is_some_and(|event| event.event_id == ack.event_id)
            {
                // 该次请求由 bridge 收到完整 ACK 后清理，也可由后续回扫收尾。
                response = Some(ack);
            } else {
                confirmed.push(ack.event_id);
            }
        }
        self.pending_confirmations = confirmed;
        self.confirm(view)?;
        if let Some(event) = incoming
            && response.is_none()
        {
            response = Some(self.append(event, view)?);
        }
        self.sync_cursors();
        Ok(response)
    }
}

fn watch_outbox(
    paths: &AppPaths,
    commands: SyncSender<Work>,
) -> notify::Result<RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let relevant = result.map_or(true, |event| {
            event.need_rescan()
                || (!event.kind.is_access()
                    && !event.kind.is_remove()
                    && event.paths.iter().any(|path| {
                        path.file_name()
                            .and_then(|name| name.to_str())
                            .is_some_and(|name| name.starts_with("q-") && name.ends_with(".json"))
                    }))
        });
        if relevant {
            let _ = commands.try_send(Work::Rescan);
        }
    })?;
    watcher.watch(&paths.outbox, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

#[derive(Clone)]
struct HttpState {
    commands: SyncSender<Work>,
    authorization: String,
}

async fn ingest(
    State(state): State<HttpState>,
    request: Request,
) -> Result<Json<IngestAck>, StatusCode> {
    let headers = request.headers();
    if headers.contains_key(header::ORIGIN) {
        return Err(StatusCode::FORBIDDEN);
    }
    if !headers
        .get(header::AUTHORIZATION)
        .map(HeaderValue::as_bytes)
        .is_some_and(|token| bool::from(token.ct_eq(state.authorization.as_bytes())))
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let bytes = tokio::time::timeout(BODY_TIMEOUT, to_bytes(request.into_body(), MAX_EVENT_BYTES))
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    let event = decode_event(&bytes).map_err(|_| StatusCode::BAD_REQUEST)?;
    let (reply, response) = oneshot::channel();
    state
        .commands
        .try_send(Work::Ingest(Box::new(event), reply))
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let ack = response
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(ack))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn writer() -> (tempfile::TempDir, AppPaths, Writer, BrokerView) {
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&root.path().canonicalize().unwrap().join("app"));
        let mut journal = JournalStore::open(paths.clone()).unwrap();
        journal.recover(wall_clock_ms()).unwrap();
        let view = BrokerView::new(mpsc::sync_channel(1).0);
        let writer = Writer::with_reconciler(
            journal,
            Outbox::new(paths.clone()).unwrap(),
            SessionReconciler::disabled(),
        );
        (root, paths, writer, view)
    }

    fn event(id: &str) -> EventEnvelope {
        let mut event = decode_event(br#"{"schemaVersion":2,"eventId":"fixture","identity":{"source":"deepseek","installationId":"fixture-install","instanceId":"fixture-instance"},"sessionId":"fixture-session","turnId":"fixture-turn","occurredAtMs":100,"kind":{"type":"turn_started"}}"#).unwrap();
        event.event_id = id.into();
        event.occurred_at_ms = wall_clock_ms();
        event
    }

    fn block_journal(paths: &AppPaths) {
        fs::rename(&paths.journal, paths.root.join("working-journal")).unwrap();
        fs::create_dir(&paths.journal).unwrap();
    }

    fn restore_journal(paths: &AppPaths) {
        fs::remove_dir(&paths.journal).unwrap();
        fs::rename(paths.root.join("working-journal"), &paths.journal).unwrap();
    }

    #[test]
    fn empty_scan_and_duplicate_ack_leave_append_fault_until_append_succeeds() {
        let (_root, paths, mut writer, view) = writer();
        writer.process(Some(event("known")), &view).unwrap();

        block_journal(&paths);
        assert!(writer.process(Some(event("new")), &view).is_err());
        let failed = view.fault().expect("追加失败应该报告故障");
        writer.process(None, &view).unwrap();
        assert_eq!(view.fault(), Some(failed), "空回扫未执行日志追加");

        assert!(
            writer
                .process(Some(event("known")), &view)
                .unwrap()
                .unwrap()
                .duplicate
        );
        assert_eq!(view.fault(), Some(failed), "重复确认未执行日志追加");

        restore_journal(&paths);
        assert!(
            !writer
                .process(Some(event("new")), &view)
                .unwrap()
                .unwrap()
                .duplicate
        );
        assert_eq!(view.fault(), None);
    }

    #[test]
    fn compaction_and_append_only_clear_their_own_faults() {
        let (_root, paths, mut writer, view) = writer();
        block_journal(&paths);
        writer.compact(&view);
        assert_eq!(view.fault(), Some("事件日志压缩失败"));
        writer.process(None, &view).unwrap();
        assert_eq!(
            view.fault(),
            Some("事件日志压缩失败"),
            "空回扫未执行日志压缩"
        );

        assert!(writer.process(Some(event("new")), &view).is_err());
        restore_journal(&paths);
        writer.compact(&view);
        assert!(view.fault().is_some(), "压缩成功后仍有追加故障");
        assert_ne!(view.fault(), Some("事件日志压缩失败"));

        // 记录第二次压缩失败，验证接下来的成功追加也不隐藏它。
        block_journal(&paths);
        writer.compact(&view);
        restore_journal(&paths);
        writer.process(Some(event("new")), &view).unwrap();
        assert_eq!(view.fault(), Some("事件日志压缩失败"), "写入成功未执行压缩");
        writer.compact(&view);
        assert_eq!(view.fault(), None);
    }

    #[test]
    fn interrupted_confirmation_retries_its_ids_even_after_another_scan_finished_cleanup() {
        use std::{path::PathBuf, sync::Mutex};

        let (_root, paths, mut writer, view) = writer();
        let hold = Arc::new(Mutex::new(None::<PathBuf>));
        let from_clock = hold.clone();
        let backup = paths.root.join("blocked-queue-item");
        let clock_backup = backup.clone();
        writer.outbox = Outbox::with_clock(paths.clone(), move || {
            if let Some(slot) = from_clock.lock().unwrap().take() {
                // acknowledge_many 已读入这批槽位。阻塞后一个删除，保留原计划。
                fs::rename(&slot, &clock_backup).unwrap();
                fs::create_dir(slot).unwrap();
            }
            wall_clock_ms()
        })
        .unwrap();
        writer.outbox.enqueue(&event("first-confirm")).unwrap();
        writer.outbox.enqueue(&event("second-confirm")).unwrap();
        let pending = writer.outbox.pending(wall_clock_ms()).unwrap();
        *hold.lock().unwrap() = Some(pending[1].path.clone());

        assert!(writer.process(None, &view).is_err());
        assert_eq!(view.fault(), Some("待发送区确认失败"));
        let journal = fs::read_to_string(&paths.journal).unwrap();
        assert!(journal.contains("first-confirm"));
        assert!(journal.contains("second-confirm"));
        assert!(!pending[0].path.exists(), "确认计划已执行第一项删除");
        let disk_plan = fs::read_to_string(paths.outbox.join(".outbox-state.json")).unwrap();
        assert!(disk_plan.contains(pending[1].path.file_name().unwrap().to_str().unwrap()));

        view.set_fault(
            FaultStage::Listener,
            &io::Error::other("独立监听故障").into(),
        );
        fs::remove_dir(&pending[1].path).unwrap();
        fs::rename(backup, &pending[1].path).unwrap();
        let other_reader = Outbox::new(paths).unwrap();
        assert!(other_reader.pending(wall_clock_ms()).unwrap().is_empty());
        writer.process(None, &view).unwrap();
        assert_eq!(
            view.fault(),
            Some("本机入口已停止"),
            "应重试原确认 ID 并只清该故障"
        );
    }

    #[test]
    fn empty_scan_without_a_transaction_cannot_clear_confirmation_fault() {
        let (_root, _paths, mut writer, view) = writer();
        view.set_fault(
            FaultStage::OutboxConfirm,
            &io::Error::other("无确认计划的故障状态").into(),
        );
        writer.process(None, &view).unwrap();
        assert_eq!(view.fault(), Some("待发送区确认失败"));
    }

    #[test]
    fn file_processing_keeps_listener_failure_visible() {
        let (_root, _paths, mut writer, view) = writer();
        let stopped = "本机入口已停止";
        view.set_fault(
            FaultStage::Listener,
            &io::Error::other("测试监听线程退出").into(),
        );
        writer.process(None, &view).unwrap();
        writer.outbox.enqueue(&event("queued")).unwrap();
        writer.process(None, &view).unwrap();
        writer.compact(&view);
        assert_eq!(view.snapshot().sessions.len(), 1);
        assert_eq!(view.fault(), Some(stopped));
    }

    #[test]
    fn reconcile_transitions_stuck_codex_quota_session_out_of_running() {
        use pet_core::{EventKind, SessionStatus, Source, SourceIdentity, TurnOutcome};

        let root = tempfile::tempdir().unwrap();
        let app_dir = root.path().canonicalize().unwrap().join("app");
        let codex_sessions = root.path().canonicalize().unwrap().join("codex-sessions");
        let day_dir = codex_sessions.join("2026/12/07");
        fs::create_dir_all(&day_dir).unwrap();

        let paths = AppPaths::under(&app_dir);
        let mut journal = JournalStore::open(paths.clone()).unwrap();
        journal.recover(wall_clock_ms()).unwrap();
        let view = BrokerView::new(mpsc::sync_channel(1).0);
        let reconciler = SessionReconciler::with_roots(Some(codex_sessions), Vec::new());
        let mut writer = Writer::with_reconciler(journal, Outbox::new(paths).unwrap(), reconciler);

        let sid = "codex-quota-session";
        let turn_id = "codex-quota-turn";
        let start = EventEnvelope {
            schema_version: pet_core::SCHEMA_VERSION,
            event_id: "codex-start".into(),
            identity: SourceIdentity {
                source: Source::Codex,
                installation_id: "install-1".into(),
                instance_id: format!("hook-session:{sid}"),
            },
            session_id: sid.into(),
            parent_session_id: None,
            is_subagent: false,
            turn_id: Some(turn_id.into()),
            upstream_event_id: None,
            sequence: None,
            observation: None,
            question_birth: None,
            direct_question_owner: None,
            occurred_at_ms: wall_clock_ms(),
            received_at_ms: None,
            summary: None,
            project: None,
            kind: EventKind::TurnStarted,
        };
        writer.process(Some(start), &view).unwrap();
        assert_eq!(view.snapshot().sessions[0].status, SessionStatus::Running);

        let rollout = day_dir.join(format!("rollout-2026-12-07T12-00-00-{sid}.jsonl"));
        fs::write(
            &rollout,
            format!(
                "{}\n{}\n",
                serde_json::json!({"type":"event_msg","payload":{"type":"task_started","turn_id":turn_id}}),
                serde_json::json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":turn_id,"error":{"codex_error_info":"usage_limit_exceeded"}}})
            ),
        )
        .unwrap();

        fs::File::open(&rollout)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(2))
            .unwrap();
        writer.reconcile(&view);
        let snap = view.snapshot();
        assert_eq!(snap.sessions[0].status, SessionStatus::Failed);
        assert_eq!(snap.notifications.len(), 1);
        assert_eq!(
            snap.notifications[0].summary.as_deref(),
            Some("额度已达上限")
        );
        assert!(matches!(
            snap.notifications[0].kind,
            pet_core::NotificationKind::TurnEnded {
                outcome: TurnOutcome::Failed
            }
        ));
    }

    fn append_rollout(path: &std::path::Path, rows: &[serde_json::Value]) {
        use std::{io::Write, time::SystemTime};
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        for row in rows {
            writeln!(
                file,
                "{}",
                serde_json::json!({"type":"event_msg","payload":row})
            )
            .unwrap();
        }
        file.set_modified(SystemTime::now() - Duration::from_secs(3))
            .unwrap();
    }

    #[test]
    fn codex_offline_blocked_stop_second_turn_quota_and_wakeup_survive_restart() {
        use pet_core::{NotificationKind, SessionStatus, Source, SourceIdentity, TurnOutcome};
        use serde_json::json;
        let (dir, paths, mut writer, view) = writer();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("session.jsonl");
        let identity = SourceIdentity {
            source: Source::Codex,
            installation_id: "i".into(),
            instance_id: "hook-session:session".into(),
        };
        let hook = |turn: &str, name: &str| {
            pet_bridge::codex::normalize_codex(
                &json!({
                    "session_id":"session", "turn_id":turn, "hook_event_name":name,
                    "transcript_path":path
                }),
                &identity,
                wall_clock_ms(),
            )
            .unwrap()
            .remove(0)
        };
        writer.reconciler = SessionReconciler::with_roots(Some(root.clone()), vec![]);
        writer
            .outbox
            .enqueue(&hook("a", "UserPromptSubmit"))
            .unwrap();
        append_rollout(&path, &[json!({"type":"task_started","turn_id":"a"})]);
        writer.outbox.enqueue(&hook("a", "Stop")).unwrap();
        writer.process(None, &view).unwrap();
        writer.reconcile(&view);
        assert!(view.snapshot().notifications.is_empty());
        assert_eq!(view.snapshot().sessions[0].status, SessionStatus::Running);
        append_rollout(&path, &[json!({"type":"task_complete","turn_id":"a"})]);
        writer
            .outbox
            .enqueue(&hook("b", "UserPromptSubmit"))
            .unwrap();
        writer.process(None, &view).unwrap();
        assert_eq!(view.snapshot().sessions[0].status, SessionStatus::Running);
        assert_eq!(view.snapshot().sessions[0].turn_id.as_deref(), Some("b"));
        append_rollout(
            &path,
            &[
                json!({"type":"task_started","turn_id":"b"}),
                json!({"type":"error","will_retry":false,"codex_error_info":"usage_limit_exceeded","message":"private detail"}),
                json!({"type":"task_complete","turn_id":"b","error":{"message":"generic failure"}}),
            ],
        );
        drop(writer);
        let mut journal = JournalStore::open(paths.clone()).unwrap();
        let snap = journal.recover(wall_clock_ms()).unwrap();
        assert_eq!(snap.sessions[0].status, SessionStatus::Unknown);
        let mut writer = Writer::with_reconciler(
            journal,
            Outbox::new(paths.clone()).unwrap(),
            SessionReconciler::with_roots(Some(root), vec![]),
        );
        writer.reconcile(&view);
        let snap = view.snapshot();
        assert_eq!(snap.sessions[0].status, SessionStatus::Failed);
        assert_eq!(snap.notifications.len(), 2);
        assert_eq!(
            snap.notifications[0].kind,
            NotificationKind::TurnEnded {
                outcome: TurnOutcome::Completed
            }
        );
        assert_eq!(
            snap.notifications[1].summary.as_deref(),
            Some("额度已达上限")
        );
        assert!(
            !fs::read_to_string(&paths.journal)
                .unwrap()
                .contains("private detail")
        );
        writer.journal.clear_history().unwrap();
        append_rollout(&path, &[json!({"type":"task_started","turn_id":"c"})]);
        writer.reconcile(&view);
        let snap = view.snapshot();
        assert!(snap.notifications.is_empty());
        assert_eq!(snap.sessions[0].status, SessionStatus::Running);
        assert_eq!(snap.sessions[0].turn_id.as_deref(), Some("c"));
        append_rollout(&path, &[json!({"type":"turn_aborted","turn_id":"c"})]);
        writer.reconcile(&view);
        writer.process(Some(hook("c", "Interrupt")), &view).unwrap();
        writer.reconcile(&view);
        assert_eq!(
            view.snapshot().sessions[0].status,
            SessionStatus::Interrupted
        );
        assert_eq!(view.snapshot().notifications.len(), 1);
    }

    #[test]
    fn codex_non_retry_error_is_corrected_in_place_after_recovery() {
        use pet_core::{SessionStatus, Source};
        use serde_json::json;
        let (dir, _, mut writer, view) = writer();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("fixture-session.jsonl");
        writer.reconciler = SessionReconciler::with_roots(Some(root), vec![]);
        let mut start = event("start");
        start.identity.source = Source::Codex;
        start.identity.instance_id = "hook-session:fixture-session".into();
        start.sequence = Some(16);
        writer.process(Some(start), &view).unwrap();
        append_rollout(
            &path,
            &[
                json!({"type":"task_started","turn_id":"fixture-turn"}),
                json!({"type":"error","will_retry":true,"message":"usage limit"}),
            ],
        );
        writer.reconcile(&view);
        assert!(view.snapshot().notifications.is_empty());
        append_rollout(
            &path,
            &[json!({"type":"error","will_retry":false,"message":"usage limit"})],
        );
        writer.reconcile(&view);
        let snap = view.snapshot();
        assert_eq!(snap.sessions[0].status, SessionStatus::Failed);
        assert_eq!(snap.sessions[0].summary.as_deref(), Some("额度已达上限"));
        append_rollout(&path, &[json!({"type":"task_complete","error":""})]);
        writer.reconcile(&view);
        let corrected = view.snapshot();
        assert_eq!(corrected.sessions[0].status, SessionStatus::Ended);
        assert!(corrected.sessions[0].summary.is_none());
        assert_eq!(corrected.notifications.len(), 1);
        assert_eq!(corrected.notifications[0].id, snap.notifications[0].id);
        assert!(corrected.notifications[0].summary.is_none());
    }

    fn ag_event(
        id: &str,
        sid: &str,
        step: u64,
        end: Option<pet_core::TurnOutcome>,
    ) -> EventEnvelope {
        let mut e = event(id);
        e.identity.source = pet_core::Source::Antigravity;
        e.identity.instance_id = format!("hook-session:{sid}");
        e.session_id = sid.into();
        e.turn_id = Some(format!("step-{step}"));
        e.sequence = Some(step * 16 + u64::from(end.is_some()));
        if let Some(outcome) = end {
            e.kind = pet_core::EventKind::TurnEnded { outcome };
        }
        e
    }

    #[test]
    fn antigravity_ack_deduplicates_before_confirmation_and_wakeup_cancels_stop() {
        use pet_core::{SessionStatus, TurnOutcome::*};
        let (root, paths, mut writer, view) = writer();
        let logs = root.path().join("brain/parent/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        let transcript = logs.join("transcript.jsonl");
        fs::write(&transcript, "{\"step_index\":2,\"type\":\"USER_INPUT\"}\n").unwrap();
        writer.reconciler = SessionReconciler::with_roots(None, vec![root.path().to_owned()]);
        writer
            .process(Some(ag_event("start", "parent", 2, None)), &view)
            .unwrap();
        let stop = ag_event("stop", "parent", 2, Some(Completed));
        writer.outbox.enqueue(&stop).unwrap();
        let ack = writer.process(Some(stop.clone()), &view).unwrap().unwrap();
        assert!(!ack.duplicate);
        assert_eq!(ack.event_id, "stop");
        assert!(
            writer
                .process(Some(stop.clone()), &view)
                .unwrap()
                .unwrap()
                .duplicate
        );
        assert_eq!(view.snapshot().sessions[0].status, SessionStatus::Running);
        assert!(view.snapshot().notifications.is_empty());
        fs::write(&transcript, "{\"step_index\":2,\"type\":\"USER_INPUT\"}\n{\"step_index\":3,\"type\":\"PLANNER_RESPONSE\",\"content\":\"private continuation\"}\n").unwrap();
        writer.reconcile_at(&view, wall_clock_ms() + 2000);
        assert!(view.snapshot().notifications.is_empty());
        writer
            .process(Some(ag_event("final", "parent", 2, Some(Failed))), &view)
            .unwrap();
        assert!(
            writer
                .process(Some(stop), &view)
                .unwrap()
                .unwrap()
                .duplicate
        );
        assert_eq!(view.snapshot().sessions[0].status, SessionStatus::Failed);
        assert_eq!(view.snapshot().notifications.len(), 1);
        assert!(
            !fs::read_to_string(paths.journal)
                .unwrap()
                .contains("private continuation")
        );
    }

    #[test]
    fn antigravity_stop_survives_compaction_and_recovery_without_early_notification() {
        use pet_core::{SessionStatus, TurnOutcome};
        let (_root, paths, mut writer, view) = writer();
        writer
            .process(Some(ag_event("start", "parent", 2, None)), &view)
            .unwrap();
        let stop = ag_event("stop", "parent", 2, Some(TurnOutcome::Completed));
        writer.process(Some(stop.clone()), &view).unwrap();
        writer.compact(&view);
        drop(writer);
        let mut journal = JournalStore::open(paths.clone()).unwrap();
        let snap = journal.recover(wall_clock_ms()).unwrap();
        assert!(snap.notifications.is_empty());
        let mut writer = Writer::with_reconciler(
            journal,
            Outbox::new(paths).unwrap(),
            SessionReconciler::disabled(),
        );
        writer.reconcile_at(&view, stop.occurred_at_ms + 1000);
        assert_eq!(view.snapshot().sessions[0].status, SessionStatus::Ended);
        assert!(
            writer
                .process(Some(stop), &view)
                .unwrap()
                .unwrap()
                .duplicate
        );
        assert_eq!(view.snapshot().notifications.len(), 1);
    }

    #[test]
    fn antigravity_waits_for_grandchild_and_queue_then_allows_a_parent_wakeup() {
        use pet_core::TurnOutcome::*;
        let (root, _, mut writer, view) = writer();
        writer.reconciler = SessionReconciler::with_roots(None, vec![root.path().to_owned()]);
        let queue = root
            .path()
            .join("brain/p/.system_generated/messages/undelivered");
        fs::create_dir_all(&queue).unwrap();
        writer
            .process(Some(ag_event("start", "p", 1, None)), &view)
            .unwrap();
        let mut child = ag_event("child", "c", 1, Some(Interrupted));
        child.parent_session_id = Some("p".into());
        let mut grandchild = ag_event("grandchild", "g", 1, None);
        grandchild.parent_session_id = Some("c".into());
        writer.process(Some(child), &view).unwrap();
        writer.process(Some(grandchild), &view).unwrap();
        let mut stop = ag_event("stop", "p", 1, Some(Completed));
        stop.occurred_at_ms -= 10_000;
        writer.outbox.enqueue(&stop).unwrap();
        writer.process(None, &view).unwrap();
        let now = wall_clock_ms();
        let parent_ends = || {
            view.snapshot()
                .notifications
                .iter()
                .filter(|n| n.key.session_id == "p")
                .count()
        };
        writer.reconcile_at(&view, now + 120_000);
        assert_eq!(parent_ends(), 0);
        writer
            .process(Some(ag_event("g-end", "g", 1, Some(Interrupted))), &view)
            .unwrap();
        writer.reconcile_at(&view, now + 121_000);
        writer.reconcile_at(&view, now + 122_000);
        assert_eq!(parent_ends(), 0);
        fs::write(queue.join("wake.json"), "private message").unwrap();
        writer.reconcile_at(&view, now + 130_000);
        assert_eq!(parent_ends(), 0);
        fs::remove_file(queue.join("wake.json")).unwrap();
        writer.reconcile_at(&view, now + 133_000);
        assert_eq!(parent_ends(), 1);
    }

    #[test]
    fn antigravity_new_hook_or_transcript_anchor_supersedes_pending_completion() {
        use pet_core::{SessionStatus, TurnOutcome::*};
        let (root, _, mut writer, view) = writer();
        writer.reconciler = SessionReconciler::with_roots(None, vec![root.path().to_owned()]);
        let logs = root.path().join("brain/p/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        writer
            .process(Some(ag_event("start", "p", 2, None)), &view)
            .unwrap();
        writer
            .process(Some(ag_event("stop", "p", 2, Some(Completed))), &view)
            .unwrap();
        writer
            .process(Some(ag_event("again", "p", 2, None)), &view)
            .unwrap();
        writer.reconcile_at(&view, wall_clock_ms() + 2000);
        assert!(view.snapshot().notifications.is_empty());
        writer
            .process(Some(ag_event("stop2", "p", 2, Some(Completed))), &view)
            .unwrap();
        fs::write(
            logs.join("transcript.jsonl"),
            "{\"step_index\":10,\"source\":\"SYSTEM\",\"type\":\"SYSTEM_MESSAGE\"}\n",
        )
        .unwrap();
        writer.reconcile_at(&view, wall_clock_ms() + 3000);
        let snap = view.snapshot();
        assert!(snap.notifications.is_empty());
        assert_eq!(snap.sessions[0].turn_id.as_deref(), Some("step-10"));
        assert_eq!(snap.sessions[0].status, SessionStatus::Running);
    }

    #[test]
    fn antigravity_offline_stop_checks_steps_even_if_start_was_lost() {
        use pet_core::{SessionStatus, TurnOutcome};
        let (root, _, mut writer, view) = writer();
        writer.reconciler = SessionReconciler::with_roots(None, vec![root.path().to_owned()]);
        let logs = root.path().join("brain/p/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        fs::write(
            logs.join("transcript.jsonl"),
            "{\"step_index\":3,\"type\":\"USER_INPUT\"}\n",
        )
        .unwrap();
        let now = wall_clock_ms();
        for sid in ["p", "quiet"] {
            let mut stop = ag_event(sid, sid, 1, Some(TurnOutcome::Completed));
            stop.occurred_at_ms = now - 10_000;
            writer.outbox.enqueue(&stop).unwrap();
        }
        writer.process(None, &view).unwrap();
        writer.reconcile_at(&view, now);
        let snap = view.snapshot();
        assert_eq!(snap.notifications.len(), 1);
        assert_eq!(snap.notifications[0].key.session_id, "quiet");
        let parent = snap
            .sessions
            .iter()
            .find(|s| s.key.session_id == "p")
            .unwrap();
        assert_eq!(parent.turn_id.as_deref(), Some("step-3"));
        assert_eq!(parent.status, SessionStatus::Running);
    }

    #[test]
    fn antigravity_newer_stop_wins_and_other_outcomes_bypass_grace() {
        use pet_core::{NotificationKind, TurnOutcome::*};
        let (_root, _, mut writer, view) = writer();
        for (id, step) in [("older", 1), ("newer", 3), ("late", 1)] {
            writer
                .process(Some(ag_event(id, "p", step, Some(Completed))), &view)
                .unwrap();
        }
        for (sid, outcome) in [
            ("failed", Failed),
            ("cancel", Interrupted),
            ("limit", Unknown),
        ] {
            writer
                .process(
                    Some(ag_event(
                        &format!("{sid}-candidate"),
                        sid,
                        1,
                        Some(Completed),
                    )),
                    &view,
                )
                .unwrap();
            writer
                .process(Some(ag_event(sid, sid, 1, Some(outcome))), &view)
                .unwrap();
            assert!(
                view.snapshot()
                    .notifications
                    .iter()
                    .any(|n| n.key.session_id == sid
                        && n.kind == NotificationKind::TurnEnded { outcome })
            );
        }
        assert_eq!(view.snapshot().notifications.len(), 3);
        writer.reconcile_at(&view, wall_clock_ms() + 1500);
        let snap = view.snapshot();
        assert_eq!(snap.notifications.len(), 4);
        assert_eq!(
            snap.notifications
                .iter()
                .find(|n| n.key.session_id == "p")
                .unwrap()
                .turn_id
                .as_deref(),
            Some("step-3")
        );
    }

    #[tokio::test]
    async fn antigravity_http_ack_precedes_confirmation_on_the_fast_tick() {
        use axum::body::Body;
        let (_root, _, mut writer, _) = writer();
        let (commands, jobs) = mpsc::sync_channel(8);
        let view = BrokerView::new(commands.clone());
        let mut updates = view.0.updates.subscribe();
        let worker = thread::spawn(move || writer.run(jobs, view));
        let state = HttpState {
            commands: commands.clone(),
            authorization: "Bearer test".into(),
        };
        let stop = ag_event("http-stop", "p", 1, Some(TurnOutcome::Completed));
        for duplicate in [false, true] {
            let request = Request::builder()
                .header(header::AUTHORIZATION, "Bearer test")
                .body(Body::from(serde_json::to_vec(&stop).unwrap()))
                .unwrap();
            let Json(ack) = ingest(State(state.clone()), request).await.unwrap();
            assert_eq!(ack.event_id, "http-stop");
            assert_eq!(ack.duplicate, duplicate);
            assert_eq!(ack.revision, 0);
        }
        let result = tokio::time::timeout(Duration::from_millis(1800), updates.recv()).await;
        commands.send(Work::Stop).unwrap();
        worker.join().unwrap();
        let snapshot = result.expect("不能等到两秒的 outbox 回扫").unwrap();
        assert_eq!(snapshot.notifications.len(), 1);
        assert_eq!(snapshot.sessions[0].status, pet_core::SessionStatus::Ended);
    }
}
