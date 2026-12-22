//! 从 Antigravity 本机日志识别额度耗尽、执行器错误等终止信号，并在宽限期后收尾会话。

use super::{
    QUOTA_SUMMARY, SessionReconciler,
    antigravity::{self, ChildWait},
    build_turn_ended, is_regular_dir, is_regular_file, is_safe_path_segment, regular_file_mtime_ms,
    user_home,
};
use pet_core::{EventEnvelope, JournalStore, PetSnapshot, SessionKey, SessionStatus, TurnOutcome};
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const ANTIGRAVITY_GRACE_MS: u64 = 4_000;
const ANTIGRAVITY_RESUME_WINDOW_MS: u64 = 15_000;
const SIGNAL_TTL_MS: u64 = 60_000;
const MAX_LOG_READ_BYTES: u64 = 512 * 1024;
const ANTIGRAVITY_PRODUCTS: [&str; 3] = ["antigravity", "antigravity-cli", "antigravity-ide"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AntigravitySignalKind {
    QuotaExceeded,
    ExecutorError,
    StopHookFailed,
}

pub(super) struct SignalTarget {
    turn: Option<String>,
    step: Option<u64>,
    wait: ChildWait,
}

pub(super) struct AntigravitySignal {
    pub(super) targets: HashMap<SessionKey, SignalTarget>,
    product_dir: PathBuf,
    kind: AntigravitySignalKind,
    observed_at_ms: u64,
}

#[derive(Clone, Debug)]
pub(super) struct LogCursor {
    path: PathBuf,
    offset: u64,
}

impl SessionReconciler {
    pub(super) fn fast_forward_antigravity_logs(&mut self) {
        for product_dir in &self.antigravity_product_dirs {
            if let Some(log_path) = resolve_antigravity_log(product_dir)
                && let Some(len) = is_regular_file(&log_path)
            {
                self.ag_log_cursors.insert(
                    product_dir.clone(),
                    LogCursor {
                        path: log_path,
                        offset: len,
                    },
                );
            }
        }
    }

    pub(super) fn reconcile_antigravity(
        &mut self,
        snapshot: &PetSnapshot,
        now_ms: u64,
        journal: Option<&JournalStore>,
    ) -> Vec<EventEnvelope> {
        let mut events = Vec::new();
        let mut running = Vec::new();
        let pending = journal
            .map(JournalStore::antigravity_stops)
            .unwrap_or_default();
        for s in snapshot
            .sessions
            .iter()
            .filter(|s| antigravity::recent(s, now_ms))
        {
            if s.status == SessionStatus::NeedsAttention
                || pending
                    .iter()
                    .any(|stop| stop.envelope.session_key() == s.key)
            {
                continue;
            }
            let active = matches!(s.status, SessionStatus::Running | SessionStatus::Unknown);
            if let Some(previous) = antigravity::step_id(s.turn_id.as_deref()) {
                let (progress, modified) = self
                    .ag_transcripts
                    .read(&self.antigravity_product_dirs, &s.key.session_id);
                // transcript 没有完成记录，旧锚点无法证明已结束的会话仍在运行。
                let recent_write = modified >= s.last_event_at_ms
                    && now_ms.saturating_sub(modified) <= ANTIGRAVITY_RESUME_WINDOW_MS;
                if let Some(next) = progress.anchor
                    && next > previous
                    && (active || recent_write)
                    && let Some(start) = antigravity::start_event(s, next, now_ms)
                {
                    events.push(start);
                    continue;
                }
            }
            if active {
                running.push(s);
            }
        }
        let Some(earliest) = running.iter().map(|s| s.last_event_at_ms).min() else {
            if pending.is_empty() && events.is_empty() {
                self.fast_forward_antigravity_logs();
                self.ag_pending_signals.clear();
            }
            return events;
        };

        // 日志没有会话 ID，在发现信号时固定候选回合与步骤，不能在等待期间改投其他会话。
        let first_new = self.ag_pending_signals.len();
        for product_dir in self.antigravity_product_dirs.clone() {
            self.poll_antigravity_log(&product_dir, earliest, now_ms);
        }
        for signal in &mut self.ag_pending_signals[first_new..] {
            let mut targets = running.clone();
            if targets.len() > 1 {
                let matched: Vec<_> = targets
                    .iter()
                    .copied()
                    .filter(|s| {
                        antigravity_db_modified_near(&signal.product_dir, &s.key.session_id, now_ms)
                    })
                    .collect();
                if !matched.is_empty() {
                    targets = matched;
                } else {
                    targets.retain(|s| s.status == SessionStatus::Running);
                    if targets.len() > 1 && signal.kind != AntigravitySignalKind::QuotaExceeded {
                        continue;
                    }
                }
            }
            for s in targets {
                let (progress, modified) = self
                    .ag_transcripts
                    .read(&self.antigravity_product_dirs, &s.key.session_id);
                if modified > now_ms.saturating_add(2_000) || s.last_event_at_ms > now_ms {
                    continue;
                }
                signal.targets.insert(
                    s.key.clone(),
                    SignalTarget {
                        turn: s.turn_id.clone(),
                        step: progress.step,
                        wait: ChildWait::default(),
                    },
                );
            }
        }
        let mut emitted = HashSet::new();
        self.ag_pending_signals.retain_mut(|signal| {
            let elapsed = now_ms.saturating_sub(signal.observed_at_ms);
            let hook_failed = signal.kind == AntigravitySignalKind::StopHookFailed;
            if !hook_failed && elapsed > SIGNAL_TTL_MS {
                return false;
            }
            signal.targets.retain(|key, target| {
                let Some(session) = running.iter().find(|s| &s.key == key) else {
                    return false;
                };
                if emitted.contains(key)
                    || session.turn_id != target.turn
                    || session.last_event_at_ms > signal.observed_at_ms
                    || self
                        .ag_transcripts
                        .read(&self.antigravity_product_dirs, &key.session_id)
                        .0
                        .step
                        > target.step
                {
                    return false;
                }
                if hook_failed
                    && (target
                        .wait
                        .blocks(antigravity::active_descendant(snapshot, key), now_ms)
                        || antigravity::undelivered(
                            &self.antigravity_product_dirs,
                            &key.session_id,
                        ))
                    || elapsed < ANTIGRAVITY_GRACE_MS
                {
                    return true;
                }
                let (outcome, summary) = match signal.kind {
                    AntigravitySignalKind::QuotaExceeded => {
                        (TurnOutcome::Failed, Some(QUOTA_SUMMARY.to_owned()))
                    }
                    AntigravitySignalKind::ExecutorError => (TurnOutcome::Failed, None),
                    AntigravitySignalKind::StopHookFailed => (TurnOutcome::Unknown, None),
                };
                let id = format!(
                    "reconcile:antigravity:{}:{}:{}:{}:turn_ended",
                    key.installation_id,
                    key.session_id,
                    session.turn_id.as_deref().unwrap_or("none"),
                    signal.observed_at_ms
                );
                if let Some(event) = build_turn_ended(id, session, outcome, summary, now_ms) {
                    emitted.insert(key.clone());
                    events.push(event);
                }
                false
            });
            !signal.targets.is_empty()
        });
        events
    }

    fn poll_antigravity_log(&mut self, product_dir: &Path, earliest_start_ms: u64, now_ms: u64) {
        let Some(log_path) = resolve_antigravity_log(product_dir) else {
            return;
        };
        let Some(len) = is_regular_file(&log_path) else {
            return;
        };
        let cursor = match self.ag_log_cursors.get_mut(product_dir) {
            Some(cursor) => {
                if cursor.path != log_path || len < cursor.offset {
                    cursor.path = log_path.clone();
                    cursor.offset = 0;
                }
                cursor
            }
            None => {
                let mtime_ms = regular_file_mtime_ms(&log_path).unwrap_or(0);
                // 首次发现日志文件：若在会话启动后才被修改，从末尾回扫少量字节；否则直接跳到 EOF。
                let initial_offset = if mtime_ms >= earliest_start_ms.saturating_sub(2_000) {
                    len.saturating_sub(64 * 1024)
                } else {
                    len
                };
                self.ag_log_cursors.insert(
                    product_dir.to_path_buf(),
                    LogCursor {
                        path: log_path.clone(),
                        offset: initial_offset,
                    },
                );
                self.ag_log_cursors.get_mut(product_dir).unwrap()
            }
        };
        if len == cursor.offset {
            return;
        }
        let Ok(mut file) = File::open(&log_path) else {
            return;
        };
        if cursor.offset > 0 && file.seek(SeekFrom::Start(cursor.offset)).is_err() {
            return;
        }
        let to_read = (len - cursor.offset).min(MAX_LOG_READ_BYTES);
        let mut buf = Vec::with_capacity(to_read.min(64 * 1024) as usize);
        if file.take(to_read).read_to_end(&mut buf).is_err() {
            return;
        }
        let Some(last_nl) = buf.iter().rposition(|&b| b == b'\n') else {
            return;
        };
        let consumed = last_nl + 1;
        cursor.offset += consumed as u64;
        let text = String::from_utf8_lossy(&buf[..consumed]);
        for line in text.lines() {
            let Some(kind) = classify_antigravity_log_line(line) else {
                continue;
            };
            let duplicate_burst = self.ag_pending_signals.iter().any(|existing| {
                existing.product_dir == product_dir
                    && existing.kind == kind
                    && now_ms.saturating_sub(existing.observed_at_ms) <= 1_500
            });
            if !duplicate_burst {
                self.ag_pending_signals.push(AntigravitySignal {
                    targets: HashMap::new(),
                    product_dir: product_dir.to_path_buf(),
                    kind,
                    observed_at_ms: now_ms,
                });
            }
        }
    }
}

fn classify_antigravity_log_line(line: &str) -> Option<AntigravitySignalKind> {
    if line.contains("codex-pet_Stop")
        && (line.contains("stophooks.go") || line.to_ascii_lowercase().contains("failed"))
    {
        return Some(AntigravitySignalKind::StopHookFailed);
    }
    if line.contains("agent executor error:") {
        let lower = line.to_ascii_lowercase();
        if lower.contains("resource_exhausted")
            || lower.contains("quota_exhausted")
            || lower.contains("quota_exceeded")
            || lower.contains("individual quota")
            || lower.contains("quota reached")
            || lower.contains("quota exceeded")
            || lower.contains("rate_limit_exceeded")
            || lower.contains("code 429")
        {
            return Some(AntigravitySignalKind::QuotaExceeded);
        }
        return Some(AntigravitySignalKind::ExecutorError);
    }
    None
}

fn resolve_antigravity_log(product_dir: &Path) -> Option<PathBuf> {
    let log_dir = product_dir.join("log");
    let canonical_log_dir = fs::canonicalize(&log_dir).ok()?;
    if !is_regular_dir(&log_dir) {
        return None;
    }
    let symlink_path = product_dir.join("cli.log");
    if let Ok(resolved) = fs::canonicalize(&symlink_path)
        && resolved.starts_with(&canonical_log_dir)
        && is_regular_file(&resolved).is_some()
    {
        return Some(resolved);
    }
    let entries = fs::read_dir(&log_dir).ok()?;
    let mut newest: Option<(u64, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with("cli-") || !name.ends_with(".log") {
            continue;
        }
        let path = entry.path();
        if is_regular_file(&path).is_none() {
            continue;
        }
        let mtime = regular_file_mtime_ms(&path).unwrap_or(0);
        if newest.as_ref().is_none_or(|(best, _)| mtime > *best) {
            newest = Some((mtime, path));
        }
    }
    newest.map(|(_, path)| path)
}

fn antigravity_db_modified_near(product_dir: &Path, session_id: &str, observed_at_ms: u64) -> bool {
    if !is_safe_path_segment(session_id) {
        return false;
    }
    let db_path = product_dir
        .join("conversations")
        .join(format!("{session_id}.db"));
    let Some(mtime) = regular_file_mtime_ms(&db_path) else {
        return false;
    };
    mtime >= observed_at_ms.saturating_sub(10_000) && mtime <= observed_at_ms.saturating_add(5_000)
}

pub(super) fn default_antigravity_product_dirs() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(config_home) = env::var_os("ANTIGRAVITY_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        && let Some(parent) = config_home.parent()
    {
        roots.push(parent.to_path_buf());
    }
    if let Some(home) = user_home() {
        let default_root = home.join(".gemini");
        if !roots.contains(&default_root) {
            roots.push(default_root);
        }
    }
    let mut dirs = Vec::new();
    for root in roots {
        for product in ANTIGRAVITY_PRODUCTS {
            dirs.push(root.join(product));
        }
    }
    dirs
}

#[cfg(test)]
mod tests {
    use super::*;
    use pet_core::{EventKind, SCHEMA_VERSION, SessionStore, Source, SourceIdentity};

    fn ag_running_snapshot(session_id: &str, turn_id: Option<&str>, at_ms: u64) -> PetSnapshot {
        let mut store = SessionStore::default();
        store.apply(&EventEnvelope {
            schema_version: SCHEMA_VERSION,
            event_id: "ag-start-1".into(),
            identity: SourceIdentity {
                source: Source::Antigravity,
                installation_id: "inst-ag".into(),
                instance_id: format!("hook-session:{session_id}"),
            },
            session_id: session_id.into(),
            parent_session_id: None,
            is_subagent: false,
            turn_id: turn_id.map(str::to_owned),
            upstream_event_id: None,
            sequence: Some(0),
            observation: None,
            question_birth: None,
            direct_question_owner: None,
            occurred_at_ms: at_ms,
            received_at_ms: None,
            summary: None,
            project: None,
            kind: EventKind::TurnStarted,
        });
        store.snapshot()
    }

    #[test]
    fn antigravity_quota_log_reconciles_stuck_running_session_after_grace_and_ignores_stale_history()
     {
        let dir = tempfile::tempdir().unwrap();
        let product_dir = dir.path().join("antigravity");
        let log_dir = product_dir.join("log");
        fs::create_dir_all(&log_dir).unwrap();
        let log_file = log_dir.join("cli-20261207_120000.log");
        fs::write(
            &log_file,
            "E1207 11:00:00.000000 100 errorreport.go:247] agent executor error: generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached.\n",
        )
        .unwrap();

        let mut reconciler = SessionReconciler::with_roots(None, vec![product_dir.clone()]);
        // 空闲时同步游标：历史报错不应影响后续新会话
        reconciler.sync_cursors(&PetSnapshot::default());

        let sid = "418e2b3c-f1b9-4f24-b0b3-6be54c50b00a";
        let now = 1_800_000_000_000u64;
        let snapshot = ag_running_snapshot(sid, Some("step-0"), now);
        assert!(reconciler.reconcile(&snapshot, now + 10_000).is_empty());

        // 运行中追加新的额度上限错误
        use std::io::Write;
        let mut f = fs::OpenOptions::new().append(true).open(&log_file).unwrap();
        writeln!(
            f,
            "E1207 12:35:00.411574 505136 errorreport.go:247] agent executor error: generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 94h."
        )
        .unwrap();
        drop(f);

        // 首次观测记录信号，宽限期内等待真实 Stop Hook
        assert!(reconciler.reconcile(&snapshot, now + 12_000).is_empty());
        // 超过宽限期仍处于 Running，则主动结束工作状态
        let events = reconciler.reconcile(&snapshot, now + 12_000 + ANTIGRAVITY_GRACE_MS);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed
            }
        );
        assert_eq!(events[0].summary.as_deref(), Some(QUOTA_SUMMARY));
        assert_eq!(events[0].turn_id.as_deref(), Some("step-0"));
        assert_eq!(
            events[0].session_key(),
            SessionKey {
                source: Source::Antigravity,
                installation_id: "inst-ag".into(),
                session_id: sid.into(),
            }
        );
    }

    #[test]
    fn antigravity_reconciler_skips_session_whose_transcript_continues_advancing() {
        let dir = tempfile::tempdir().unwrap();
        let product_dir = dir.path().join("antigravity");
        let log_dir = product_dir.join("log");
        let sid = "active-session-id";
        let logs_dir = product_dir
            .join("brain")
            .join(sid)
            .join(".system_generated/logs");
        fs::create_dir_all(&log_dir).unwrap();
        fs::create_dir_all(&logs_dir).unwrap();
        let log_file = log_dir.join("cli-20261207_120000.log");
        fs::write(&log_file, "").unwrap();

        let mut reconciler = SessionReconciler::with_roots(None, vec![product_dir.clone()]);
        reconciler.sync_cursors(&PetSnapshot::default());

        let transcript = logs_dir.join("transcript.jsonl");
        fs::write(&transcript, "{\"step_index\":0,\"type\":\"USER_INPUT\"}\n").unwrap();
        let mtime = regular_file_mtime_ms(&transcript).unwrap();
        // 假设报错观测时间早于 transcript 的最新写入时间（说明会话仍在推进）
        let observed = mtime.saturating_sub(5_000);
        let snapshot = ag_running_snapshot(sid, Some("step-0"), observed.saturating_sub(1_000));

        fs::write(
            &log_file,
            "E1207 12:35:00.411574 505136 errorreport.go:247] agent executor error: generating and executing: RESOURCE_EXHAUSTED (code 429): Individual quota reached.\n",
        )
        .unwrap();

        assert!(reconciler.reconcile(&snapshot, observed).is_empty());
        assert!(
            reconciler
                .reconcile(&snapshot, observed + ANTIGRAVITY_GRACE_MS)
                .is_empty(),
            "transcript 在报错后仍有新写入，不应误判为已停止"
        );
    }

    #[test]
    fn antigravity_provider_stop_failure_respects_unknown_session_and_wakeup_queue() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let queue = root.join("brain/p/.system_generated/messages/undelivered");
        fs::create_dir_all(&queue).unwrap();
        fs::create_dir_all(root.join("log")).unwrap();
        fs::write(queue.join("pending.json"), "private").unwrap();
        let log = root.join("log/cli-test.log");
        fs::write(
            &log,
            "provider.go:42] agent executor error: codex-pet_Stop failed private detail\n",
        )
        .unwrap();
        let now = regular_file_mtime_ms(&log).unwrap();
        let mut snap = ag_running_snapshot("p", Some("step-7"), now);
        snap.sessions[0].status = SessionStatus::Unknown;
        let mut reader = SessionReconciler::with_roots(None, vec![root.to_owned()]);
        reader.sync_cursors(&snap);
        assert!(reader.reconcile(&snap, now).is_empty());
        reader.sync_cursors(&snap);
        assert!(reader.reconcile(&snap, now + 5000).is_empty());
        fs::remove_file(queue.join("pending.json")).unwrap();
        let events = reader.reconcile(&snap, now + 8000);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Unknown
            }
        );
        assert_eq!(events[0].sequence, Some(127));
        assert!(!serde_json::to_string(&events).unwrap().contains("private"));
    }

    #[test]
    fn antigravity_offline_stop_accepts_same_turn_flush_through_grace() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("brain/p/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        let transcript = logs.join("transcript.jsonl");
        fs::write(
            &transcript,
            "{\"step_index\":0,\"type\":\"USER_INPUT\"}\n{\"step_index\":5,\"type\":\"PLANNER_RESPONSE\"}\n",
        )
        .unwrap();
        let modified = regular_file_mtime_ms(&transcript).unwrap();
        let now = modified + 5000;
        let mut reader = SessionReconciler::with_roots(None, vec![dir.path().to_owned()]);
        let snap = ag_running_snapshot("p", Some("step-0"), modified - 1000);
        for (delay, expected_status) in [
            (5, SessionStatus::Ended),
            (600, SessionStatus::Ended),
            (601, SessionStatus::Running),
        ] {
            let root = dir
                .path()
                .canonicalize()
                .unwrap()
                .join(format!("app-{delay}"));
            let mut journal =
                JournalStore::open_with_clock(pet_core::AppPaths::under(&root), move || now)
                    .unwrap();
            journal
                .ingest(antigravity::start_event(&snap.sessions[0], 0, modified - 1000).unwrap())
                .unwrap();
            let stop = build_turn_ended(
                "stop".into(),
                &snap.sessions[0],
                TurnOutcome::Completed,
                None,
                modified - delay,
            )
            .unwrap();
            let (step, waiting) = reader.stop_watermark(&stop, &journal.snapshot(), now);
            journal.defer_antigravity_stop(stop, step, waiting).unwrap();
            reader.poll_stops(&mut journal, now).unwrap();
            assert!(journal.antigravity_stops().is_empty());
            assert_eq!(
                journal.snapshot().sessions[0].status,
                expected_status,
                "刷盘延迟 {delay} ms"
            );
        }
    }

    #[test]
    fn antigravity_terminal_recovery_requires_recent_transcript_since_last_event() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("brain/p/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        let transcript = logs.join("transcript.jsonl");
        fs::write(&transcript, "{\"step_index\":8,\"type\":\"USER_INPUT\"}\n").unwrap();
        let modified = regular_file_mtime_ms(&transcript).unwrap();
        let mut reader = SessionReconciler::with_roots(None, vec![dir.path().to_owned()]);
        let mut snap = ag_running_snapshot("p", Some("step-2"), modified);
        for status in [
            SessionStatus::Ended,
            SessionStatus::Failed,
            SessionStatus::Interrupted,
        ] {
            snap.sessions[0].status = status;
            snap.sessions[0].last_event_at_ms = modified;
            assert!(reader.reconcile(&snap, modified + 15_001).is_empty());
            let events = reader.reconcile(&snap, modified + 15_000);
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].turn_id.as_deref(), Some("step-8"));
            snap.sessions[0].last_event_at_ms = modified + 1;
            assert!(reader.reconcile(&snap, modified + 1000).is_empty());
        }
        for status in [SessionStatus::Running, SessionStatus::Unknown] {
            snap.sessions[0].status = status;
            snap.sessions[0].last_event_at_ms = modified + 1;
            let events = reader.reconcile(&snap, modified + 86_400_000);
            assert_eq!(events.len(), 1);
            assert_eq!(events[0].kind, EventKind::TurnStarted);
            assert_eq!(events[0].turn_id.as_deref(), Some("step-8"));
        }
    }

    #[test]
    fn antigravity_continues_after_missing_preinvocation_without_treating_error_message_as_terminal()
     {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("brain/p/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        let transcript = logs.join("transcript.jsonl");
        fs::write(&transcript, "{\"step_index\":8,\"source\":\"SYSTEM\",\"type\":\"SYSTEM_MESSAGE\"}\n{\"step_index\":9,\"source\":\"SYSTEM\",\"type\":\"ERROR_MESSAGE\",\"content\":\"private\"}\n").unwrap();
        let now = regular_file_mtime_ms(&transcript).unwrap();
        let mut snap = ag_running_snapshot("p", Some("step-2"), now - 1000);
        snap.sessions[0].status = SessionStatus::Failed;
        let mut reader = SessionReconciler::with_roots(None, vec![dir.path().to_owned()]);
        let events = reader.reconcile(&snap, now);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, EventKind::TurnStarted);
        assert_eq!(events[0].sequence, Some(128));
        assert_eq!(events[0].turn_id.as_deref(), Some("step-8"));
        assert!(!serde_json::to_string(&events).unwrap().contains("private"));
        let snap = ag_running_snapshot("p", Some("step-8"), now);
        assert!(reader.reconcile(&snap, now + 120_000).is_empty());
    }

    #[test]
    fn antigravity_stop_failure_waits_for_attention_child_and_discards_on_new_step() {
        let root = tempfile::tempdir().unwrap();
        let logs = root.path().join("brain/p/.system_generated/logs");
        fs::create_dir_all(&logs).unwrap();
        fs::create_dir_all(root.path().join("log")).unwrap();
        let transcript = logs.join("transcript.jsonl");
        fs::write(&transcript, "{\"type\":\"USER_INPUT\",\"step_index\":2}\n").unwrap();
        let log = root.path().join("log/cli-test.log");
        fs::write(&log, "stophooks.go:12] codex-pet_Stop failed\n").unwrap();
        let now = regular_file_mtime_ms(&log).unwrap();
        let mut snap = ag_running_snapshot("p", Some("step-2"), now);
        let mut child = ag_running_snapshot("c", Some("step-1"), now)
            .sessions
            .remove(0);
        child.parent_session_id = Some("p".into());
        child.status = SessionStatus::NeedsAttention;
        snap.sessions.push(child);
        let mut reader = SessionReconciler::with_roots(None, vec![root.path().to_owned()]);
        assert!(reader.reconcile(&snap, now).is_empty());
        assert!(reader.reconcile(&snap, now + 10_000).is_empty());
        snap.sessions[1].status = SessionStatus::Ended;
        assert!(reader.reconcile(&snap, now + 11_000).is_empty());
        fs::write(
            &transcript,
            "{\"type\":\"USER_INPUT\",\"step_index\":2}\n{\"step_index\":3}\n",
        )
        .unwrap();
        assert!(reader.reconcile(&snap, now + 14_000).is_empty());
        assert!(!reader.needs_fast_poll());
    }

    #[test]
    fn antigravity_parent_traversal_ignores_cycles_and_other_installations() {
        let mut snap = ag_running_snapshot("p", Some("step-1"), 10);
        for (id, parent) in [("a", "b"), ("b", "a"), ("c", "p")] {
            let mut child = ag_running_snapshot(id, Some("step-2"), 10)
                .sessions
                .remove(0);
            child.parent_session_id = Some(parent.into());
            if id == "c" {
                child.key.installation_id = "foreign".into();
            }
            snap.sessions.push(child);
        }
        assert!(!antigravity::active_descendant(
            &snap,
            &snap.sessions[0].key
        ));
        snap.sessions[2].parent_session_id = Some("p".into());
        assert!(antigravity::active_descendant(&snap, &snap.sessions[0].key));
    }
}
