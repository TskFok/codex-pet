//! 根据 Codex rollout 记录中的终态，校准缺失 Stop Hook 的会话。

use super::{
    QUOTA_SUMMARY, SessionReconciler, is_regular_dir, is_regular_file, regular_file_mtime_ms,
    session_event, user_home,
};
use pet_bridge::codex::rollout;
use pet_core::{
    EventEnvelope, EventKind, JournalStore, PetSnapshot, SessionProjection, SessionStatus, Source,
    TurnOutcome,
    codex::{self, TurnState},
    decode_event,
};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
};

const CODEX_ERROR_GRACE_MS: u64 = 250;
const CODEX_NORMAL_GRACE_MS: u64 = 400;
const CODEX_RECENT_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
const MAX_CODEX_DATE_DIRS: usize = 64;

impl SessionReconciler {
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

pub(super) fn default_codex_sessions_dir() -> Option<PathBuf> {
    if let Some(codex_home) = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Some(codex_home.join("sessions"));
    }
    user_home().map(|home| home.join(".codex").join("sessions"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pet_core::{SCHEMA_VERSION, SessionStore, SourceIdentity};
    use serde_json::{Value, json};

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
}
