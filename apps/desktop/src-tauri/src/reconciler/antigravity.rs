//! 只在收到明确的 Stop 后等待其他 Hook 和父会话唤醒。静默本身没有终态语义。
use super::{SessionReconciler, is_safe_path_segment, session_event};
use pet_bridge::antigravity::{TranscriptProgress, has_undelivered_messages, transcript_progress};
use pet_core::{
    EventEnvelope, EventKind, JournalStore, PetSnapshot, SessionKey, SessionProjection,
    SessionStatus, Source, StorageError, decode_event, paths::is_link,
};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const STOP_GRACE_MS: u64 = 600;
const PARENT_WAKE_MS: u64 = 1_500;
const RECENT_MS: u64 = 7 * 24 * 60 * 60 * 1_000;

pub(super) fn recent(session: &SessionProjection, now: u64) -> bool {
    session.key.source == Source::Antigravity
        && (session.status == SessionStatus::Running
            || now.saturating_sub(session.last_event_at_ms) <= RECENT_MS)
}

pub(super) fn step_id(turn: Option<&str>) -> Option<u64> {
    turn?.strip_prefix("step-")?.parse().ok()
}

fn system_dir(product: &Path, sid: &str) -> Option<PathBuf> {
    if !is_safe_path_segment(sid) || !real_dir(product) {
        return None;
    }
    let mut path = product.to_owned();
    for name in ["brain", sid, ".system_generated"] {
        path.push(name);
        if !real_dir(&path) {
            return None;
        }
    }
    Some(path)
}

fn real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !is_link(&m))
}

pub(super) fn undelivered(products: &[PathBuf], sid: &str) -> bool {
    products
        .iter()
        .filter_map(|p| system_dir(p, sid))
        .any(|dir| has_undelivered_messages(&dir))
}

#[derive(Default)]
pub(super) struct Transcripts {
    files: HashMap<PathBuf, (SystemTime, u64, TranscriptProgress)>,
}

impl Transcripts {
    pub(super) fn read(&mut self, products: &[PathBuf], sid: &str) -> (TranscriptProgress, u64) {
        let latest = products
            .iter()
            .filter_map(|product| {
                let logs = system_dir(product, sid)?.join("logs");
                if !real_dir(&logs) {
                    return None;
                }
                let path = logs.join("transcript.jsonl");
                let meta = pet_core::paths::regular_metadata(&path).ok()?;
                Some((meta.modified().ok()?, meta.len(), path))
            })
            .max_by_key(|(mtime, _, _)| *mtime);
        let Some((mtime, len, path)) = latest else {
            return Default::default();
        };
        if self.files.len() > 1024 {
            self.files.clear();
        }
        let cached = self.files.entry(path.clone()).or_insert((
            UNIX_EPOCH,
            0,
            TranscriptProgress::default(),
        ));
        if (cached.0, cached.1) != (mtime, len) {
            *cached = (mtime, len, transcript_progress(&path));
        }
        (
            cached.2,
            mtime
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        )
    }
}

/// 只沿同一安装的显式父链查找，允许中间代理先于孙代理结束。
pub(super) fn active_descendant(snapshot: &PetSnapshot, key: &SessionKey) -> bool {
    let sessions: HashMap<_, _> = snapshot
        .sessions
        .iter()
        .filter(|s| {
            s.key.source == Source::Antigravity && s.key.installation_id == key.installation_id
        })
        .map(|s| (s.key.session_id.as_str(), s))
        .collect();
    sessions.values().any(|s| {
        if s.key == *key
            || !matches!(
                s.status,
                SessionStatus::Running | SessionStatus::NeedsAttention
            )
        {
            return false;
        }
        let mut visited = HashSet::new();
        let mut parent = s.parent_session_id.as_deref();
        while let Some(id) = parent {
            if id == key.session_id {
                return true;
            }
            if !visited.insert(id) {
                break;
            }
            parent = sessions
                .get(id)
                .and_then(|p| p.parent_session_id.as_deref());
        }
        false
    })
}

#[derive(Clone, Copy, Default)]
pub(super) enum ChildWait {
    #[default]
    None,
    Active,
    WakingUntil(u64),
}

impl ChildWait {
    pub(super) fn blocks(&mut self, active: bool, now: u64) -> bool {
        if active {
            *self = Self::Active;
        } else if matches!(self, Self::Active) {
            *self = Self::WakingUntil(now.saturating_add(PARENT_WAKE_MS));
        }
        match *self {
            Self::None => false,
            Self::Active => true,
            Self::WakingUntil(until) => now < until,
        }
    }
}

pub(super) fn start_event(
    session: &SessionProjection,
    anchor: u64,
    now: u64,
) -> Option<EventEnvelope> {
    anchored_start(
        session_event(String::new(), session, EventKind::TurnStarted, now),
        anchor,
        now,
    )
}

fn anchored_start(mut event: EventEnvelope, anchor: u64, now: u64) -> Option<EventEnvelope> {
    event.event_id = format!(
        "reconcile:antigravity:start:{}:{}:{anchor}",
        event.identity.installation_id, event.session_id
    );
    event.kind = EventKind::TurnStarted;
    event.occurred_at_ms = now;
    event.received_at_ms = None;
    event.summary = None;
    event.upstream_event_id = None;
    event.turn_id = Some(format!("step-{anchor}"));
    event.sequence = Some(anchor.saturating_mul(16));
    decode_event(&serde_json::to_vec(&event).ok()?).ok()
}

impl SessionReconciler {
    pub(crate) fn stop_watermark(
        &mut self,
        event: &EventEnvelope,
        snapshot: &PetSnapshot,
        now: u64,
    ) -> (Option<u64>, bool) {
        let (progress, modified) = self
            .ag_transcripts
            .read(&self.antigravity_product_dirs, &event.session_id);
        // 同回合的最后几步可能稍晚刷盘。离线补发时只排除宽限期之后写入的进度。
        let stale = now.saturating_sub(event.occurred_at_ms) >= STOP_GRACE_MS
            && modified > event.occurred_at_ms.saturating_add(STOP_GRACE_MS);
        (
            // 即使桌面一时读不到文件，Hook 锚点也证明这一行在 Stop 前就已存在。
            step_id(event.turn_id.as_deref()).max(if stale { None } else { progress.step }),
            active_descendant(snapshot, &event.session_key()),
        )
    }

    pub(crate) fn poll_stops(
        &mut self,
        journal: &mut JournalStore,
        now: u64,
    ) -> Result<bool, StorageError> {
        let mut changed = false;
        let pending = journal.antigravity_stops().to_vec();
        self.ag_child_wait
            .retain(|id, _| pending.iter().any(|s| s.envelope.event_id == *id));
        let snapshot = journal.snapshot();
        for stop in pending {
            let event = stop.envelope;
            let key = event.session_key();
            let current = snapshot.sessions.iter().find(|s| s.key == key);
            let anchor = step_id(event.turn_id.as_deref());
            let known = current.and_then(|s| step_id(s.turn_id.as_deref()));
            let (progress, _) = self
                .ag_transcripts
                .read(&self.antigravity_product_dirs, &key.session_id);
            let superseded = anchor.is_some() && progress.anchor.max(known) > anchor;
            if progress.step > stop.step || superseded {
                changed = true;
                // PreInvocation 也可能丢失。只有 Stop 时仍可沿用其已验证的会话身份。
                if let Some(next) = progress.anchor
                    && Some(next) > known
                    && let Some(start) = anchored_start(event.clone(), next, now)
                    && !journal.ingest(start)?.duplicate
                {
                    // 开始事件和待确认结束的撤销由同一条日志记录完成。
                    continue;
                }
                journal.resolve_antigravity_stop(event.event_id, false)?;
                continue;
            }
            let wait = self.ag_child_wait.entry(event.event_id.clone()).or_insert(
                if stop.waiting_for_child {
                    ChildWait::Active
                } else {
                    ChildWait::None
                },
            );
            if wait.blocks(active_descendant(&snapshot, &key), now)
                || now.saturating_sub(
                    event
                        .occurred_at_ms
                        .min(event.received_at_ms.unwrap_or(now)),
                ) < STOP_GRACE_MS
                || undelivered(&self.antigravity_product_dirs, &key.session_id)
            {
                continue;
            }
            journal.resolve_antigravity_stop(event.event_id, true)?;
            changed = true;
        }
        Ok(changed)
    }
}
