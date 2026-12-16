//! 针对 Codex 与 Antigravity 在额度耗尽或 Hook 缺失时未触发 Stop 的会话状态校准器。
//! 仅读取宿主本机公开日志/会话记录中的终态信号，绝不保存提示词、错误原文或本机路径。

mod antigravity;
use antigravity::ChildWait;
use pet_bridge::codex::rollout;
use pet_core::{
    EventEnvelope, EventKind, JournalStore, PetSnapshot, SCHEMA_VERSION, SessionKey,
    SessionProjection, SessionStatus, Source, SourceIdentity, TurnOutcome,
    codex::{self, TurnState},
    decode_event,
};
#[cfg(test)]
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const CODEX_ERROR_GRACE_MS: u64 = 250;
const CODEX_NORMAL_GRACE_MS: u64 = 400;
const CODEX_RECENT_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
const ANTIGRAVITY_GRACE_MS: u64 = 4_000;
const ANTIGRAVITY_RESUME_WINDOW_MS: u64 = 15_000;
const SIGNAL_TTL_MS: u64 = 60_000;
const MAX_LOG_READ_BYTES: u64 = 512 * 1024;
const MAX_CODEX_DATE_DIRS: usize = 64;
const ANTIGRAVITY_PRODUCTS: [&str; 3] = ["antigravity", "antigravity-cli", "antigravity-ide"];
const QUOTA_SUMMARY: &str = "额度已达上限";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AntigravitySignalKind {
    QuotaExceeded,
    ExecutorError,
    StopHookFailed,
}

struct SignalTarget {
    turn: Option<String>,
    step: Option<u64>,
    wait: ChildWait,
}

struct AntigravitySignal {
    targets: HashMap<SessionKey, SignalTarget>,
    product_dir: PathBuf,
    kind: AntigravitySignalKind,
    observed_at_ms: u64,
}

#[derive(Clone, Debug)]
struct LogCursor {
    path: PathBuf,
    offset: u64,
}

pub struct SessionReconciler {
    codex_sessions_dir: Option<PathBuf>,
    antigravity_product_dirs: Vec<PathBuf>,
    codex_paths: HashMap<String, PathBuf>,
    codex_files: HashMap<String, rollout::Rollout>,
    codex_misses: HashMap<String, (u64, u64)>,
    codex_first_seen: HashMap<(SessionKey, String), u64>,
    ag_log_cursors: HashMap<PathBuf, LogCursor>,
    ag_pending_signals: Vec<AntigravitySignal>,
    ag_transcripts: antigravity::Transcripts,
    ag_child_wait: HashMap<String, ChildWait>,
}

impl SessionReconciler {
    pub fn for_user() -> Self {
        Self::with_roots(
            default_codex_sessions_dir(),
            default_antigravity_product_dirs(),
        )
    }

    #[cfg(test)]
    pub fn disabled() -> Self {
        Self::with_roots(None, Vec::new())
    }

    pub fn with_roots(
        codex_sessions_dir: Option<PathBuf>,
        antigravity_product_dirs: Vec<PathBuf>,
    ) -> Self {
        Self {
            codex_sessions_dir,
            antigravity_product_dirs,
            codex_paths: HashMap::new(),
            codex_files: HashMap::new(),
            codex_misses: HashMap::new(),
            codex_first_seen: HashMap::new(),
            ag_log_cursors: HashMap::new(),
            ag_pending_signals: Vec::new(),
            ag_transcripts: antigravity::Transcripts::default(),
            ag_child_wait: HashMap::new(),
        }
    }

    pub fn needs_fast_poll(&self) -> bool {
        !self.ag_pending_signals.is_empty()
    }

    pub fn forget_signals(&mut self, key: &SessionKey) {
        for signal in &mut self.ag_pending_signals {
            signal.targets.remove(key);
        }
    }

    /// 重启后的 Unknown 会话也可能正在等待宿主的结束信号。
    pub fn sync_cursors(&mut self, snapshot: &PetSnapshot) {
        let now = pet_core::paths::wall_clock_ms();
        if !snapshot.sessions.iter().any(|s| {
            antigravity::recent(s, now)
                && matches!(s.status, SessionStatus::Running | SessionStatus::Unknown)
        }) {
            self.fast_forward_antigravity_logs();
            self.ag_pending_signals.clear();
        }
    }

    #[cfg(test)]
    fn reconcile(&mut self, snapshot: &PetSnapshot, now_ms: u64) -> Vec<EventEnvelope> {
        self.reconcile_with_history(snapshot, now_ms, None)
    }

    pub fn reconcile_with_history(
        &mut self,
        snapshot: &PetSnapshot,
        now_ms: u64,
        journal: Option<&JournalStore>,
    ) -> Vec<EventEnvelope> {
        let mut emitted = self.reconcile_codex(snapshot, now_ms, journal);
        emitted.extend(self.reconcile_antigravity(snapshot, now_ms, journal));
        emitted
    }

    pub fn reconcile_codex(
        &mut self,
        snapshot: &PetSnapshot,
        now_ms: u64,
        journal: Option<&JournalStore>,
    ) -> Vec<EventEnvelope> {
        let Some(dir) = self
            .codex_sessions_dir
            .clone()
            .filter(|dir| rollout::safe_directory(dir) && is_regular_dir(dir))
        else {
            return Vec::new();
        };
        // 重启会把 Running 降级为 Unknown。已结束的近期线程也可能被子代理再次唤醒。
        let sessions: Vec<_> = snapshot
            .sessions
            .iter()
            .filter(|s| {
                s.key.source == Source::Codex
                    && rollout::safe_id(&s.key.session_id)
                    && s.turn_id.is_some()
                    && s.status != SessionStatus::NeedsAttention
                    && (s.status == SessionStatus::Running
                        || now_ms.saturating_sub(s.last_event_at_ms) <= CODEX_RECENT_MS)
            })
            .collect();
        let active: HashSet<_> = sessions.iter().map(|s| s.key.session_id.as_str()).collect();
        self.codex_paths
            .retain(|id, _| active.contains(id.as_str()));
        self.codex_files
            .retain(|id, _| active.contains(id.as_str()));
        self.codex_misses
            .retain(|id, _| active.contains(id.as_str()));

        let mut ready = Vec::new();
        let mut waiting = HashSet::new();
        for session in sessions {
            let sid = &session.key.session_id;
            let Some(path) = self.resolve_codex_rollout(&dir, session, now_ms) else {
                continue;
            };
            let file = self.codex_files.entry(sid.clone()).or_default();
            if file.update(&path, sid).is_none() {
                continue;
            }
            // 只用子线程自身元数据做内部等待判断，绝不向统一事件填入推测的直接父 ID。
            if session.is_subagent
                && let Some(parent) = &file.parent
                && let Some(last) = file.turns.back()
                && last.terminal.is_none()
                && journal.is_none_or(|store| {
                    store.codex_turn_state(&session.key, &last.id) != TurnState::Confirmed
                })
                && (session.status == SessionStatus::Running
                    || session.status == SessionStatus::Unknown
                    || session.turn_id.as_ref() != Some(&last.id))
            {
                waiting.insert((&session.key.installation_id, parent.clone()));
            }
            ready.push((session, path));
        }

        let mut events = Vec::new();
        let mut pending = HashMap::new();
        for (session, path) in ready {
            let key = &session.key;
            let file = &self.codex_files[&key.session_id];
            let current = session.turn_id.as_deref();
            let anchor = file
                .turns
                .iter()
                .position(|turn| Some(turn.id.as_str()) == current);
            for (i, turn) in file.turns.iter().enumerate() {
                let is_current = Some(turn.id.as_str()) == current;
                let state = match journal {
                    Some(store) => store.codex_turn_state(key, &turn.id),
                    None if is_current
                        && matches!(
                            session.status,
                            SessionStatus::Ended
                                | SessionStatus::Failed
                                | SessionStatus::Interrupted
                        ) =>
                    {
                        TurnState::Confirmed
                    }
                    None if is_current => TurnState::Started,
                    None => TurnState::Unseen,
                };
                // 只补已接收过开始的回合和锚点之后的续跑。即使 outbox 一次补发多轮，
                // 也不能把 fork 复制的历史或安装前的记录当成本次任务。
                if state == TurnState::Confirmed {
                    continue;
                }
                if state == TurnState::Unseen {
                    if !turn.started || anchor.is_none_or(|index| i <= index) {
                        continue;
                    }
                    if let Some(start) = codex_event(session, turn, None, now_ms) {
                        events.push(start);
                    }
                }
                let Some(end) = turn.terminal else {
                    continue;
                };
                if state == TurnState::Provisional && end.provisional {
                    continue;
                }
                let id = (key.clone(), turn.id.clone());
                let latest = i + 1 == file.turns.len();
                if latest
                    && end.outcome == TurnOutcome::Completed
                    && waiting.contains(&(&key.installation_id, key.session_id.clone()))
                {
                    // 子线程完成后再留一个短窗口，让父线程的 trigger_turn 有机会落盘。
                    pending.insert(id, now_ms);
                    continue;
                }
                let first =
                    self.codex_first_seen.get(&id).copied().unwrap_or_else(|| {
                        regular_file_mtime_ms(&path).unwrap_or(now_ms).min(now_ms)
                    });
                let grace = if end.outcome == TurnOutcome::Failed {
                    CODEX_ERROR_GRACE_MS
                } else {
                    CODEX_NORMAL_GRACE_MS
                };
                if latest && now_ms.saturating_sub(first) < grace {
                    pending.insert(id, first);
                    continue;
                }
                if let Some(event) = codex_event(session, turn, Some(end), now_ms) {
                    events.push(event);
                }
            }
        }
        self.codex_first_seen = pending;
        events
    }

    fn resolve_codex_rollout(
        &mut self,
        sessions_dir: &Path,
        session: &SessionProjection,
        now_ms: u64,
    ) -> Option<PathBuf> {
        let session_id = session.key.session_id.as_str();
        if let Some(cached) = self.codex_paths.get(session_id)
            && is_regular_file(cached).is_some()
        {
            return Some(cached.clone());
        }
        if self
            .codex_misses
            .get(session_id)
            .is_some_and(|&(last_event, next)| {
                last_event == session.last_event_at_ms && next > now_ms
            })
        {
            return None;
        }
        let Some(found) = find_codex_rollout_file(sessions_dir, session_id) else {
            // 临时会话没有 rollout，避免每次定时校准都遍历日期目录。
            let retry = if session.status == SessionStatus::Running {
                1_000
            } else {
                60_000
            };
            self.codex_misses.insert(
                session_id.to_owned(),
                (session.last_event_at_ms, now_ms.saturating_add(retry)),
            );
            return None;
        };
        self.codex_paths
            .insert(session_id.to_owned(), found.clone());
        Some(found)
    }

    fn fast_forward_antigravity_logs(&mut self) {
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

    fn reconcile_antigravity(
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

fn codex_event(
    session: &SessionProjection,
    turn: &rollout::Turn,
    end: Option<rollout::Terminal>,
    now_ms: u64,
) -> Option<EventEnvelope> {
    let key = &session.key;
    let (phase, kind) = match end {
        None => ("start", EventKind::TurnStarted),
        Some(terminal) => (
            "end",
            EventKind::TurnEnded {
                outcome: terminal.outcome,
            },
        ),
    };
    let event_id = if end.is_some_and(|t| t.provisional) {
        codex::error_id(key, &turn.id)
    } else {
        format!(
            "reconcile:codex:{phase}:{}:{}:{}",
            key.installation_id, key.session_id, turn.id
        )
    };
    let mut event = session_event(event_id, session, kind, now_ms);
    event.turn_id = Some(turn.id.clone());
    event.sequence = codex::sequence(&turn.id, Some(turn.ordinal), end.is_some());
    event.summary = end
        .is_some_and(|t| t.quota)
        .then(|| QUOTA_SUMMARY.to_owned());
    decode_event(&serde_json::to_vec(&event).ok()?).ok()
}

fn build_turn_ended(
    event_id: String,
    session: &SessionProjection,
    outcome: TurnOutcome,
    summary: Option<String>,
    now_ms: u64,
) -> Option<EventEnvelope> {
    let mut envelope = session_event(event_id, session, EventKind::TurnEnded { outcome }, now_ms);
    envelope.sequence = antigravity::step_id(session.turn_id.as_deref())
        .map(|step| step.saturating_mul(16).saturating_add(15));
    envelope.summary = summary;
    decode_event(&serde_json::to_vec(&envelope).ok()?).ok()
}

fn session_event(
    event_id: String,
    session: &SessionProjection,
    kind: EventKind,
    now_ms: u64,
) -> EventEnvelope {
    EventEnvelope {
        schema_version: SCHEMA_VERSION,
        event_id,
        identity: SourceIdentity {
            source: session.key.source,
            installation_id: session.key.installation_id.clone(),
            instance_id: format!("hook-session:{}", session.key.session_id),
        },
        session_id: session.key.session_id.clone(),
        parent_session_id: session.parent_session_id.clone(),
        is_subagent: session.is_subagent,
        turn_id: session.turn_id.clone(),
        upstream_event_id: None,
        sequence: None,
        observation: None,
        question_birth: None,
        direct_question_owner: None,
        occurred_at_ms: now_ms,
        received_at_ms: None,
        summary: None,
        project: session.project.clone(),
        kind,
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

fn find_codex_rollout_file(sessions_dir: &Path, session_id: &str) -> Option<PathBuf> {
    let suffix = format!("-{session_id}.jsonl");
    let exact = format!("{session_id}.jsonl");
    let search = |dir: &Path| {
        fs::read_dir(dir).ok()?.flatten().find_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            if name != exact && !name.ends_with(&suffix) {
                return None;
            }
            let path = entry.path();
            is_regular_file(&path).map(|_| path)
        })
    };
    if let Some(path) = search(sessions_dir) {
        return Some(path);
    }
    // 恢复旧会话仍写入创建当日目录。按 UUIDv7 的 UTC 日期及相邻本地日期
    // 直达，避免旧会话掉出目录扫描窗口，也减少常规会话的查找成本。
    if let Some(uuid) = codex::turn_uuid(session_id)
        && let Ok(created) =
            time::OffsetDateTime::from_unix_timestamp((uuid.as_u128() >> 80) as i64 / 1000)
    {
        let date = created.date();
        for day in [Some(date), date.previous_day(), date.next_day()]
            .into_iter()
            .flatten()
        {
            let dir = sessions_dir.join(format!(
                "{:04}/{:02}/{:02}",
                day.year(),
                u8::from(day.month()),
                day.day()
            ));
            if rollout::safe_directory(&dir)
                && let Some(path) = search(&dir)
            {
                return Some(path);
            }
        }
    }
    // 按年/月/日倒序扫描（最新日期最先命中）
    let mut visited_days = 0usize;
    for year in sorted_subdirs_desc(sessions_dir) {
        for month in sorted_subdirs_desc(&year) {
            for day in sorted_subdirs_desc(&month) {
                visited_days += 1;
                if visited_days > MAX_CODEX_DATE_DIRS {
                    return None;
                }
                if let Some(path) = search(&day) {
                    return Some(path);
                }
            }
        }
    }
    None
}

fn sorted_subdirs_desc(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut dirs: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !fs::symlink_metadata(&path)
                .is_ok_and(|meta| meta.is_dir() && !pet_core::paths::is_link(&meta))
            {
                return None;
            }
            let name = entry.file_name().to_str()?.to_owned();
            Some((name, path))
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    dirs.into_iter().map(|(_, path)| path).collect()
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

fn default_codex_sessions_dir() -> Option<PathBuf> {
    if let Some(codex_home) = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Some(codex_home.join("sessions"));
    }
    user_home().map(|home| home.join(".codex").join("sessions"))
}

fn default_antigravity_product_dirs() -> Vec<PathBuf> {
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

fn user_home() -> Option<PathBuf> {
    env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

fn is_safe_path_segment(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn is_regular_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.is_dir() && !meta.file_type().is_symlink())
        .unwrap_or(false)
}

fn is_regular_file(path: &Path) -> Option<u64> {
    let meta = fs::symlink_metadata(path).ok()?;
    (meta.is_file() && !meta.file_type().is_symlink()).then_some(meta.len())
}

fn regular_file_mtime_ms(path: &Path) -> Option<u64> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return None;
    }
    meta.modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use pet_core::{SessionKey, SessionStore};
    use serde_json::json;

    fn codex_running_snapshot(session_id: &str, turn_id: &str, at_ms: u64) -> PetSnapshot {
        let mut store = SessionStore::default();
        store.apply(&EventEnvelope {
            schema_version: SCHEMA_VERSION,
            event_id: "start-1".into(),
            identity: SourceIdentity {
                source: Source::Codex,
                installation_id: "inst-codex".into(),
                instance_id: format!("hook-session:{session_id}"),
            },
            session_id: session_id.into(),
            parent_session_id: None,
            is_subagent: false,
            turn_id: Some(turn_id.into()),
            upstream_event_id: None,
            sequence: None,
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
    fn codex_usage_limit_rollout_exits_running_with_failed_and_quota_summary() {
        let dir = tempfile::tempdir().unwrap();
        let day_dir = dir.path().join("sessions/2026/12/04");
        fs::create_dir_all(&day_dir).unwrap();
        let sid = "01a24065-b83e-74c1-89f7-535dd3231244";
        let turn_id = "01a24065-b9c6-7583-92dd-0852f3239d53";
        let rollout = day_dir.join(format!("rollout-2026-12-04T17-32-17-{sid}.jsonl"));
        fs::write(
            &rollout,
            format!(
                "{}\n{}\n",
                json!({"type": "event_msg", "payload": {"type": "task_started", "turn_id": turn_id}}),
                json!({
                    "type": "event_msg",
                    "payload": {
                        "type": "task_complete",
                        "turn_id": turn_id,
                        "error": {
                            "message": "You’ve hit your usage limit. Secret account info.",
                            "codex_error_info": "usage_limit_exceeded"
                        }
                    }
                })
            ),
        )
        .unwrap();

        let mut reconciler = SessionReconciler::with_roots(
            Some(dir.path().canonicalize().unwrap().join("sessions")),
            Vec::new(),
        );
        let now = regular_file_mtime_ms(&rollout).unwrap();
        let snapshot = codex_running_snapshot(sid, turn_id, now);
        // 宽限期内先不触发，超过错误宽限期后立即收敛
        assert!(reconciler.reconcile(&snapshot, now).is_empty());
        let events = reconciler.reconcile(&snapshot, now + CODEX_ERROR_GRACE_MS);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed
            }
        );
        assert_eq!(events[0].summary.as_deref(), Some(QUOTA_SUMMARY));
        assert_eq!(events[0].turn_id.as_deref(), Some(turn_id));
        let encoded = serde_json::to_string(&events[0]).unwrap();
        assert!(!encoded.contains("Secret account info"));

        // 投递回 SessionStore 后应退出 Running 并进入 Failed
        let mut store = SessionStore::default();
        store.apply(&EventEnvelope {
            schema_version: SCHEMA_VERSION,
            event_id: "start".into(),
            identity: events[0].identity.clone(),
            session_id: sid.into(),
            parent_session_id: None,
            is_subagent: false,
            turn_id: Some(turn_id.into()),
            upstream_event_id: None,
            sequence: None,
            observation: None,
            question_birth: None,
            direct_question_owner: None,
            occurred_at_ms: now,
            received_at_ms: None,
            summary: None,
            project: None,
            kind: EventKind::TurnStarted,
        });
        assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Running);
        assert!(store.apply(&events[0]).should_notify);
        assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Failed);
    }

    #[test]
    fn codex_normal_completion_and_abort_wait_for_hook_grace_before_reconciling() {
        let dir = tempfile::tempdir().unwrap();
        let day_dir = dir.path().join("sessions/2026/12/07");
        fs::create_dir_all(&day_dir).unwrap();
        let sid = "codex-abort-session";
        let turn_id = "turn-abort";
        let rollout = day_dir.join(format!("rollout-2026-12-07T10-00-00-{sid}.jsonl"));
        fs::write(
            &rollout,
            format!(
                "{}\n{}\n",
                json!({"type": "event_msg", "payload": {"type": "task_started", "turn_id": turn_id}}),
                json!({"type": "event_msg", "payload": {"type": "turn_aborted", "turn_id": turn_id, "reason": "interrupted"}})
            ),
        )
        .unwrap();

        let mut reconciler = SessionReconciler::with_roots(
            Some(dir.path().canonicalize().unwrap().join("sessions")),
            Vec::new(),
        );
        let now = regular_file_mtime_ms(&rollout).unwrap();
        let snapshot = codex_running_snapshot(sid, turn_id, now);
        assert!(
            reconciler
                .reconcile(&snapshot, now + CODEX_NORMAL_GRACE_MS - 1)
                .is_empty()
        );
        let events = reconciler.reconcile(&snapshot, now + CODEX_NORMAL_GRACE_MS);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Interrupted
            }
        );
        assert_eq!(events[0].summary, None);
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

    fn write_rollout(path: &Path, payloads: &[Value]) {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        for payload in payloads {
            writeln!(file, "{}", json!({"type":"event_msg","payload":payload})).unwrap();
        }
    }

    #[test]
    fn codex_stream_skips_oversized_lines_and_retains_partial_terminal_across_polls() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stream.jsonl");
        write_rollout(&path, &[json!({"type":"task_started","turn_id":"one"})]);
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{}", "x".repeat(4 * 1024 * 1024 + 30)).unwrap();
        write!(file, "{}", json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"one","error":null}})).unwrap();
        let mut reader =
            SessionReconciler::with_roots(Some(dir.path().canonicalize().unwrap()), vec![]);
        let now = pet_core::paths::wall_clock_ms();
        let mut snap = codex_running_snapshot("stream", "one", now);
        snap.sessions[0].status = SessionStatus::Unknown;
        assert!(reader.reconcile(&snap, now).is_empty());
        writeln!(file).unwrap();
        let events = reader.reconcile(&snap, now + 10_000);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].sequence, Some(17));
        assert_eq!(
            events[0].kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Completed
            }
        );
    }

    #[test]
    fn codex_detects_continuation_after_confirmed_end_and_ignores_copied_fork_history() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("child.jsonl");
        fs::write(&path, concat!(
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"child\",\"forked_from_id\":\"parent\"}}\n",
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"parent\"}}\n"
        )).unwrap();
        write_rollout(
            &path,
            &[
                json!({"type":"task_started","turn_id":"copied"}),
                json!({"type":"turn_aborted","turn_id":"copied"}),
                json!({"type":"task_started","turn_id":"one"}),
                json!({"type":"task_complete","turn_id":"one"}),
                json!({"type":"task_started","turn_id":"two"}),
            ],
        );
        let mut reader =
            SessionReconciler::with_roots(Some(dir.path().canonicalize().unwrap()), vec![]);
        let now = pet_core::paths::wall_clock_ms();
        let mut snap = codex_running_snapshot("child", "one", now);
        snap.sessions[0].is_subagent = true;
        snap.sessions[0].status = SessionStatus::Ended;
        let events = reader.reconcile(&snap, now + 10_000);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, EventKind::TurnStarted);
        assert_eq!(events[0].turn_id.as_deref(), Some("two"));
        assert!(events[0].is_subagent);
        assert_eq!(events[0].parent_session_id, None);
    }

    #[test]
    fn codex_waits_for_active_child_then_reconciles_parent_continuation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let parent = root.join("parent.jsonl");
        let child = root.join("child.jsonl");
        fs::write(&child, format!("{}\n", json!({"type":"session_meta","payload":{
            "id":"child","source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent"}}}
        }}))).unwrap();
        write_rollout(
            &child,
            &[json!({"type":"task_started","turn_id":"child-turn"})],
        );
        write_rollout(
            &parent,
            &[
                json!({"type":"task_started","turn_id":"first"}),
                json!({"type":"task_complete","turn_id":"first"}),
            ],
        );
        let now = pet_core::paths::wall_clock_ms();
        let mut reader = SessionReconciler::with_roots(Some(root), vec![]);
        let mut snap = codex_running_snapshot("parent", "first", now);
        let mut sub = codex_running_snapshot("child", "child-turn", now)
            .sessions
            .remove(0);
        sub.is_subagent = true;
        snap.sessions.push(sub);
        assert!(reader.reconcile(&snap, now + 5_000).is_empty());
        write_rollout(
            &parent,
            &[json!({"type":"task_started","turn_id":"second"})],
        );
        write_rollout(
            &child,
            &[json!({"type":"task_complete","turn_id":"child-turn"})],
        );
        let events = reader.reconcile(&snap, now + 10_000);
        assert_eq!(events.len(), 3);
        assert!(events.iter().all(|e| e.parent_session_id.is_none()));
        assert!(events.iter().any(|e| e.session_id == "parent"
            && e.kind == EventKind::TurnStarted
            && e.turn_id.as_deref() == Some("second")));
        assert!(events.iter().any(|e| e.session_id == "child"
            && e.is_subagent
            && e.kind
                == EventKind::TurnEnded {
                    outcome: TurnOutcome::Completed
                }));
    }

    #[test]
    fn codex_explicit_terminal_without_start_still_closes_only_the_matching_hook() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("session.jsonl");
        write_rollout(
            &path,
            &[
                json!({"type":"task_complete","turn_id":"prior"}),
                json!({"type":"task_complete","turn_id":"one","error":"model failed"}),
            ],
        );
        let mut reader = SessionReconciler::with_roots(Some(root), vec![]);
        let now = pet_core::paths::wall_clock_ms();
        let snap = codex_running_snapshot("session", "one", now);
        let events = reader.reconcile(&snap, now + 10_000);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed
            }
        );
        assert_eq!(events[0].turn_id.as_deref(), Some("one"));
        assert_eq!(events[0].summary, None);
    }

    #[test]
    fn codex_resumed_uuid_session_is_found_beyond_the_recent_directory_window() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        // 018cc251-f400 为 2024-01-01 UTC，宿主可能在相邻本地日期创建文件。
        let sid = "018cc251-f400-7000-8000-000000000000";
        let day = root.join("2023/12/31");
        fs::create_dir_all(&day).unwrap();
        let path = day.join(format!("rollout-old-{sid}.jsonl"));
        fs::write(&path, b"{}\n").unwrap();
        for n in 1..=65 {
            fs::create_dir_all(root.join(format!("2026/{:02}/{:02}", n / 28 + 1, n % 28 + 1)))
                .unwrap();
        }
        assert_eq!(find_codex_rollout_file(&root, sid), Some(path));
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
