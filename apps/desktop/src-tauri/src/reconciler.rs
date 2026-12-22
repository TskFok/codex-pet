//! 针对 Codex 与 Antigravity 在额度耗尽或 Hook 缺失时未触发 Stop 的会话状态校准器。
//! 仅读取宿主本机公开日志/会话记录中的终态信号，绝不保存提示词、错误原文或本机路径。

mod antigravity;
mod antigravity_log;
mod codex_rollout;

use antigravity::ChildWait;
use antigravity_log::{AntigravitySignal, LogCursor, default_antigravity_product_dirs};
use codex_rollout::default_codex_sessions_dir;
use pet_bridge::codex::rollout;
use pet_core::{
    EventEnvelope, EventKind, JournalStore, PetSnapshot, SCHEMA_VERSION, SessionKey,
    SessionProjection, SessionStatus, SourceIdentity, TurnOutcome, decode_event,
};
use std::{
    collections::HashMap,
    env, fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const QUOTA_SUMMARY: &str = "额度已达上限";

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
