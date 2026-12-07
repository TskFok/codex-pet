//! 针对 Codex 与 Antigravity 在额度耗尽或 Hook 缺失时未触发 Stop 的会话状态校准器。
//! 仅读取宿主本机公开日志/会话记录中的终态信号，绝不保存提示词、错误原文或本机路径。

use pet_core::{
    EventEnvelope, EventKind, PetSnapshot, SCHEMA_VERSION, SessionProjection, SessionStatus,
    Source, SourceIdentity, TurnOutcome, decode_event,
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const CODEX_ERROR_GRACE_MS: u64 = 1_000;
const CODEX_NORMAL_GRACE_MS: u64 = 5_000;
const ANTIGRAVITY_GRACE_MS: u64 = 4_000;
const SIGNAL_TTL_MS: u64 = 60_000;
const MAX_ROLLOUT_CHUNK_BYTES: u64 = 2 * 1024 * 1024;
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

#[derive(Clone, Debug)]
struct AntigravitySignal {
    product_dir: PathBuf,
    kind: AntigravitySignalKind,
    observed_at_ms: u64,
}

#[derive(Clone, Debug)]
struct LogCursor {
    path: PathBuf,
    offset: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CodexTerminal {
    outcome: TurnOutcome,
    quota_reached: bool,
    immediate_error: bool,
}

#[derive(Default)]
struct CodexFileState {
    offset: u64,
    turns: HashMap<String, CodexTerminal>,
    latest_turn_id: Option<String>,
    turn_order: Vec<String>,
}

pub struct SessionReconciler {
    codex_sessions_dir: Option<PathBuf>,
    antigravity_product_dirs: Vec<PathBuf>,
    codex_paths: HashMap<String, PathBuf>,
    codex_files: HashMap<PathBuf, CodexFileState>,
    codex_first_seen: HashMap<(String, Option<String>), u64>,
    ag_log_cursors: HashMap<PathBuf, LogCursor>,
    ag_pending_signals: Vec<AntigravitySignal>,
}

impl SessionReconciler {
    pub fn for_user() -> Self {
        Self::with_roots(default_codex_sessions_dir(), default_antigravity_product_dirs())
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
            codex_first_seen: HashMap::new(),
            ag_log_cursors: HashMap::new(),
            ag_pending_signals: Vec::new(),
        }
    }

    /// 当当前不存在运行中的 Antigravity 会话时，将日志游标推进到文件末尾，
    /// 避免在后续新会话启动时误读历史报错。
    pub fn sync_cursors(&mut self, snapshot: &PetSnapshot) {
        let has_running_ag = snapshot.sessions.iter().any(|session| {
            session.key.source == Source::Antigravity && session.status == SessionStatus::Running
        });
        if !has_running_ag {
            self.fast_forward_antigravity_logs();
            self.ag_pending_signals.clear();
        }
    }

    pub fn reconcile(&mut self, snapshot: &PetSnapshot, now_ms: u64) -> Vec<EventEnvelope> {
        let mut emitted = Vec::new();
        let running_codex: Vec<&SessionProjection> = snapshot
            .sessions
            .iter()
            .filter(|s| s.key.source == Source::Codex && s.status == SessionStatus::Running)
            .collect();
        let running_ag: Vec<&SessionProjection> = snapshot
            .sessions
            .iter()
            .filter(|s| s.key.source == Source::Antigravity && s.status == SessionStatus::Running)
            .collect();

        self.prune_codex_tracking(&running_codex);
        if !running_codex.is_empty() {
            emitted.extend(self.reconcile_codex(&running_codex, now_ms));
        }

        if running_ag.is_empty() {
            self.fast_forward_antigravity_logs();
            self.ag_pending_signals.clear();
        } else {
            emitted.extend(self.reconcile_antigravity(&running_ag, now_ms));
        }

        emitted
    }

    fn prune_codex_tracking(&mut self, running: &[&SessionProjection]) {
        if running.is_empty() {
            self.codex_first_seen.clear();
            return;
        }
        let active: HashSet<(&str, Option<&str>)> = running
            .iter()
            .map(|s| (s.key.session_id.as_str(), s.turn_id.as_deref()))
            .collect();
        self.codex_first_seen
            .retain(|(sid, turn), _| active.contains(&(sid.as_str(), turn.as_deref())));
    }

    fn reconcile_codex(
        &mut self,
        running: &[&SessionProjection],
        now_ms: u64,
    ) -> Vec<EventEnvelope> {
        let Some(sessions_dir) = self.codex_sessions_dir.clone() else {
            return Vec::new();
        };
        if !is_regular_dir(&sessions_dir) {
            return Vec::new();
        }

        let mut events = Vec::new();
        for session in running {
            let sid = &session.key.session_id;
            if !is_safe_path_segment(sid) {
                continue;
            }
            let Some(path) = self.resolve_codex_rollout(&sessions_dir, sid) else {
                continue;
            };
            self.update_codex_file(&path);
            let Some(state) = self.codex_files.get(&path) else {
                continue;
            };
            let terminal = match session.turn_id.as_deref() {
                Some(turn_id) => state.turns.get(turn_id).cloned(),
                None => state
                    .latest_turn_id
                    .as_deref()
                    .and_then(|latest| state.turns.get(latest))
                    .cloned(),
            };
            let Some(terminal) = terminal else {
                continue;
            };

            let grace_ms = if terminal.immediate_error {
                CODEX_ERROR_GRACE_MS
            } else {
                CODEX_NORMAL_GRACE_MS
            };
            let seen_key = (sid.clone(), session.turn_id.clone());
            let file_mtime_ms = regular_file_mtime_ms(&path);
            let first_seen = *self.codex_first_seen.entry(seen_key).or_insert_with(|| {
                // 若文件最后修改时间已经早于当前时间（如历史卡死会话），可直接以 mtime 计入宽限期。
                file_mtime_ms
                    .filter(|&mtime| mtime <= now_ms)
                    .unwrap_or(now_ms)
            });
            if now_ms.saturating_sub(first_seen) < grace_ms {
                continue;
            }

            let event_id = format!(
                "reconcile:codex:{}:{}:turn_ended",
                sid,
                session.turn_id.as_deref().unwrap_or("none")
            );
            let summary = terminal.quota_reached.then(|| QUOTA_SUMMARY.to_owned());
            if let Some(envelope) = build_turn_ended(
                event_id,
                session,
                terminal.outcome,
                summary,
                now_ms,
            ) {
                events.push(envelope);
            }
        }
        events
    }

    fn resolve_codex_rollout(&mut self, sessions_dir: &Path, session_id: &str) -> Option<PathBuf> {
        if let Some(cached) = self.codex_paths.get(session_id)
            && is_regular_file(cached).is_some()
        {
            return Some(cached.clone());
        }
        let found = find_codex_rollout_file(sessions_dir, session_id)?;
        self.codex_paths.insert(session_id.to_owned(), found.clone());
        Some(found)
    }

    fn update_codex_file(&mut self, path: &Path) {
        let Some(len) = is_regular_file(path) else {
            return;
        };
        let state = self.codex_files.entry(path.to_path_buf()).or_default();
        if len < state.offset {
            *state = CodexFileState::default();
        }
        if len == state.offset {
            return;
        }
        let Ok(mut file) = File::open(path) else {
            return;
        };
        if state.offset > 0 && file.seek(SeekFrom::Start(state.offset)).is_err() {
            return;
        }
        let to_read = (len - state.offset).min(MAX_ROLLOUT_CHUNK_BYTES);
        let mut buf = Vec::with_capacity(to_read.min(64 * 1024) as usize);
        if file.take(to_read).read_to_end(&mut buf).is_err() {
            return;
        }
        // 只消费完整的换行结尾行，避免半截写入导致 JSON 解析丢失事件。
        let Some(last_nl) = buf.iter().rposition(|&b| b == b'\n') else {
            return;
        };
        let consumed = last_nl + 1;
        state.offset += consumed as u64;
        let text = String::from_utf8_lossy(&buf[..consumed]);
        for line in text.lines() {
            parse_codex_rollout_line(line, state);
        }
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
        running: &[&SessionProjection],
        now_ms: u64,
    ) -> Vec<EventEnvelope> {
        let earliest_start_ms = running
            .iter()
            .map(|s| s.last_event_at_ms)
            .min()
            .unwrap_or(now_ms);

        let product_dirs = self.antigravity_product_dirs.clone();
        for product_dir in product_dirs {
            self.poll_antigravity_log(&product_dir, earliest_start_ms, now_ms);
        }

        self.ag_pending_signals
            .retain(|signal| now_ms.saturating_sub(signal.observed_at_ms) <= SIGNAL_TTL_MS);

        let mut ready = Vec::new();
        let mut remaining = Vec::new();
        for signal in self.ag_pending_signals.drain(..) {
            if now_ms.saturating_sub(signal.observed_at_ms) >= ANTIGRAVITY_GRACE_MS {
                ready.push(signal);
            } else {
                remaining.push(signal);
            }
        }
        self.ag_pending_signals = remaining;

        let mut events = Vec::new();
        let mut reconciled_sids = HashSet::new();
        for signal in ready {
            let eligible: Vec<&SessionProjection> = running
                .iter()
                .copied()
                .filter(|session| {
                    !reconciled_sids.contains(session.key.session_id.as_str())
                        && session.last_event_at_ms <= signal.observed_at_ms.saturating_add(2_000)
                        && !antigravity_transcript_advanced_after(
                            &signal.product_dir,
                            &session.key.session_id,
                            signal.observed_at_ms.saturating_add(2_000),
                        )
                })
                .collect();
            if eligible.is_empty() {
                continue;
            }
            let targets: Vec<&SessionProjection> = if eligible.len() == 1 {
                eligible
            } else {
                let db_matched: Vec<&SessionProjection> = eligible
                    .iter()
                    .copied()
                    .filter(|session| {
                        antigravity_db_modified_near(
                            &signal.product_dir,
                            &session.key.session_id,
                            signal.observed_at_ms,
                        )
                    })
                    .collect();
                if !db_matched.is_empty() {
                    db_matched
                } else if signal.kind == AntigravitySignalKind::QuotaExceeded {
                    eligible
                } else {
                    Vec::new()
                }
            };

            let (outcome, summary) = match signal.kind {
                AntigravitySignalKind::QuotaExceeded => {
                    (TurnOutcome::Failed, Some(QUOTA_SUMMARY.to_owned()))
                }
                AntigravitySignalKind::ExecutorError => (TurnOutcome::Failed, None),
                AntigravitySignalKind::StopHookFailed => (TurnOutcome::Unknown, None),
            };
            for session in targets {
                let sid = &session.key.session_id;
                let event_id = format!(
                    "reconcile:antigravity:{}:{}:{}:turn_ended",
                    sid,
                    session.turn_id.as_deref().unwrap_or("none"),
                    signal.observed_at_ms
                );
                if let Some(envelope) =
                    build_turn_ended(event_id, session, outcome, summary.clone(), now_ms)
                {
                    reconciled_sids.insert(sid.clone());
                    events.push(envelope);
                }
            }
        }
        events
    }

    fn poll_antigravity_log(
        &mut self,
        product_dir: &Path,
        earliest_start_ms: u64,
        now_ms: u64,
    ) {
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
                    product_dir: product_dir.to_path_buf(),
                    kind,
                    observed_at_ms: now_ms,
                });
            }
        }
    }
}

fn build_turn_ended(
    event_id: String,
    session: &SessionProjection,
    outcome: TurnOutcome,
    summary: Option<String>,
    now_ms: u64,
) -> Option<EventEnvelope> {
    let envelope = EventEnvelope {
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
        summary,
        project: session.project.clone(),
        kind: EventKind::TurnEnded { outcome },
    };
    let encoded = serde_json::to_vec(&envelope).ok()?;
    decode_event(&encoded).ok()
}

fn parse_codex_rollout_line(line: &str, state: &mut CodexFileState) {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.contains("\"event_msg\"") {
        return;
    }
    if !trimmed.contains("\"task_complete\"")
        && !trimmed.contains("\"turn_aborted\"")
        && !trimmed.contains("\"task_started\"")
        && !trimmed.contains("\"error\"")
    {
        return;
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return;
    };
    if value.get("type").and_then(Value::as_str) != Some("event_msg") {
        return;
    }
    let Some(payload) = value.get("payload") else {
        return;
    };
    let Some(payload_type) = payload.get("type").and_then(Value::as_str) else {
        return;
    };
    match payload_type {
        "task_started" => {
            if let Some(turn_id) = payload
                .get("turn_id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                if let Some(previous) = state.latest_turn_id.as_deref()
                    && previous != turn_id
                    && !state.turns.contains_key(previous)
                {
                    state.turns.insert(
                        previous.to_owned(),
                        CodexTerminal {
                            outcome: TurnOutcome::Unknown,
                            quota_reached: false,
                            immediate_error: true,
                        },
                    );
                }
                if state.latest_turn_id.as_deref() != Some(turn_id) {
                    state.latest_turn_id = Some(turn_id.to_owned());
                    state.turn_order.push(turn_id.to_owned());
                }
            }
        }
        "task_complete" => {
            let turn_id = payload
                .get("turn_id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .or_else(|| state.latest_turn_id.clone());
            let Some(turn_id) = turn_id else {
                return;
            };
            let error_val = payload.get("error").filter(|v| !v.is_null());
            let terminal = if let Some(err) = error_val {
                CodexTerminal {
                    outcome: TurnOutcome::Failed,
                    quota_reached: is_codex_quota_error(err),
                    immediate_error: true,
                }
            } else {
                CodexTerminal {
                    outcome: TurnOutcome::Unknown,
                    quota_reached: false,
                    immediate_error: false,
                }
            };
            state.turns.insert(turn_id, terminal);
        }
        "turn_aborted" => {
            let turn_id = payload
                .get("turn_id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .or_else(|| state.latest_turn_id.clone());
            let Some(turn_id) = turn_id else {
                return;
            };
            state.turns.insert(
                turn_id,
                CodexTerminal {
                    outcome: TurnOutcome::Interrupted,
                    quota_reached: false,
                    immediate_error: false,
                },
            );
        }
        "error" => {
            if payload.get("will_retry").and_then(Value::as_bool) != Some(false) {
                return;
            }
            let turn_id = payload
                .get("turn_id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .or_else(|| state.latest_turn_id.clone());
            let Some(turn_id) = turn_id else {
                return;
            };
            state.turns.entry(turn_id).or_insert(CodexTerminal {
                outcome: TurnOutcome::Failed,
                quota_reached: is_codex_quota_error(payload),
                immediate_error: false,
            });
        }
        _ => {}
    }
}

fn is_codex_quota_error(value: &Value) -> bool {
    let check_str = |raw: &str| {
        let lower = raw.to_ascii_lowercase();
        lower.contains("usage_limit")
            || lower.contains("usage limit")
            || lower.contains("rate_limit")
            || lower.contains("quota_exceeded")
            || lower.contains("quota reached")
            || lower.contains("resource_exhausted")
    };
    if let Some(s) = value.as_str() {
        return check_str(s);
    }
    if let Some(info) = value.get("codex_error_info") {
        if let Some(s) = info.as_str()
            && check_str(s)
        {
            return true;
        }
        if let Some(obj) = info.as_object()
            && obj.keys().any(|k| check_str(k))
        {
            return true;
        }
    }
    if let Some(msg) = value.get("message").and_then(Value::as_str)
        && check_str(msg)
    {
        return true;
    }
    false
}

fn classify_antigravity_log_line(line: &str) -> Option<AntigravitySignalKind> {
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
    if line.contains("stophooks.go") && line.contains("codex-pet_Stop") {
        return Some(AntigravitySignalKind::StopHookFailed);
    }
    None
}

fn find_codex_rollout_file(sessions_dir: &Path, session_id: &str) -> Option<PathBuf> {
    let suffix = format!("-{session_id}.jsonl");
    let exact = format!("{session_id}.jsonl");
    // 先检查平铺目录（兼容测试或自定义结构）
    if let Ok(entries) = fs::read_dir(sessions_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            if name == exact || name.ends_with(&suffix) {
                let path = entry.path();
                if is_regular_file(&path).is_some() {
                    return Some(path);
                }
            }
        }
    }
    // 按年/月/日倒序扫描（最新日期最先命中）
    let mut years = sorted_subdirs_desc(sessions_dir);
    let mut visited_days = 0usize;
    for year in years.drain(..) {
        for month in sorted_subdirs_desc(&year) {
            for day in sorted_subdirs_desc(&month) {
                visited_days += 1;
                if visited_days > MAX_CODEX_DATE_DIRS {
                    return None;
                }
                let Ok(entries) = fs::read_dir(&day) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let name = entry.file_name();
                    let Some(name) = name.to_str() else {
                        continue;
                    };
                    if name == exact || name.ends_with(&suffix) {
                        let path = entry.path();
                        if is_regular_file(&path).is_some() {
                            return Some(path);
                        }
                    }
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
            if !is_regular_dir(&path) {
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

fn antigravity_transcript_advanced_after(
    product_dir: &Path,
    session_id: &str,
    threshold_ms: u64,
) -> bool {
    if !is_safe_path_segment(session_id) {
        return false;
    }
    let transcript = product_dir
        .join("brain")
        .join(session_id)
        .join(".system_generated")
        .join("logs")
        .join("transcript.jsonl");
    regular_file_mtime_ms(&transcript).is_some_and(|mtime| mtime > threshold_ms)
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

        let mut reconciler =
            SessionReconciler::with_roots(Some(dir.path().join("sessions")), Vec::new());
        let now = regular_file_mtime_ms(&rollout).unwrap();
        let snapshot = codex_running_snapshot(sid, turn_id, now);
        // 宽限期内先不触发，超过 1 秒后立即收敛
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

        let mut reconciler =
            SessionReconciler::with_roots(Some(dir.path().join("sessions")), Vec::new());
        let now = regular_file_mtime_ms(&rollout).unwrap();
        let snapshot = codex_running_snapshot(sid, turn_id, now);
        assert!(reconciler.reconcile(&snapshot, now + 2_000).is_empty());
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
}
