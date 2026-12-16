//! Hook 和桌面共用的只读 rollout 索引。只保留有限个回合的身份与终态。
use pet_core::{
    TurnOutcome,
    codex::turn_uuid,
    paths::{is_link, open_regular},
};
use serde_json::Value;
use std::{
    collections::VecDeque,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Component, Path},
};

const MAX_LINE: usize = 2 * 1024 * 1024;
const MAX_TURNS: usize = 512;

pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// 逐段拒绝链接与重解析点，避免在发现 rollout 时遍历链接目录。
pub fn safe_directory(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    let mut prefix = std::path::PathBuf::new();
    for part in path.components() {
        prefix.push(part.as_os_str());
        match part {
            Component::Prefix(_) | Component::RootDir => continue,
            Component::Normal(_) => {}
            _ => return false,
        }
        match fs::symlink_metadata(&prefix) {
            Ok(meta) if meta.is_dir() && !is_link(&meta) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            _ => return false,
        }
    }
    true
}

/// 允许首轮尚未创建的路径。真正打开文件时仍以 NOFOLLOW 重新检查文件类型。
pub fn safe_path(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "jsonl")
        && path.parent().is_some_and(safe_directory)
        && match fs::symlink_metadata(path) {
            Ok(meta) => meta.is_file() && !is_link(&meta),
            Err(err) => err.kind() == std::io::ErrorKind::NotFound,
        }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Terminal {
    pub outcome: TurnOutcome,
    pub quota: bool,
    /// 只有单独的不可重试 error 暂定为失败，最终完成/中断记录仍可更正。
    pub provisional: bool,
}

pub struct Turn {
    pub id: String,
    pub ordinal: u64,
    pub started: bool,
    pub terminal: Option<Terminal>,
}

#[derive(Default)]
pub struct Rollout {
    offset: u64,
    count: u64,
    pub turns: VecDeque<Turn>,
    pub parent: Option<String>,
    has_meta: bool,
    fork: bool,
    foreign: bool,
    #[cfg(unix)]
    file_id: Option<(u64, u64)>,
}

impl Rollout {
    pub fn ordinal(&self, id: &str) -> Option<u64> {
        if self.foreign {
            return None;
        }
        Some(
            self.turns
                .iter()
                .find(|t| t.id == id)
                .map_or(self.count + 1, |t| t.ordinal),
        )
    }

    /// 只处理打开时已有的完整行。超长行不再积累内容，仍消费直到换行。
    pub fn update(&mut self, path: &Path, session: &str) -> Option<()> {
        if !safe_id(session) || !safe_path(path) {
            return None;
        }
        let mut file = open_regular(path, OpenOptions::new().read(true)).ok()?;
        let meta = file.metadata().ok()?;
        if meta.len() < self.offset {
            *self = Self::default();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let id = (meta.dev(), meta.ino());
            if self.file_id.is_some_and(|old| old != id) {
                *self = Self::default();
            }
            self.file_id = Some(id);
        }
        if meta.len() == self.offset {
            return (!self.foreign).then_some(());
        }
        file.seek(SeekFrom::Start(self.offset)).ok()?;
        let mut input = BufReader::with_capacity(64 * 1024, file.take(meta.len() - self.offset));
        let mut line = Vec::new();
        let mut consumed = 0;
        loop {
            let buf = input.fill_buf().ok()?;
            if buf.is_empty() {
                break;
            }
            let newline = buf.iter().position(|&b| b == b'\n');
            let size = newline.map_or(buf.len(), |i| i + 1);
            consumed += size;
            if consumed <= MAX_LINE {
                line.extend_from_slice(&buf[..size]);
            }
            input.consume(size);
            if newline.is_some() {
                if consumed <= MAX_LINE
                    && let Ok(text) = std::str::from_utf8(&line)
                {
                    self.parse(text, session);
                }
                self.offset += consumed as u64;
                consumed = 0;
                line.clear();
            }
        }
        (!self.foreign).then_some(())
    }

    fn parse(&mut self, text: &str, session: &str) {
        if self.foreign
            || !(text.contains("\"session_meta\"")
                || (text.contains("\"event_msg\"")
                    && [
                        "\"task_started\"",
                        "\"task_complete\"",
                        "\"turn_aborted\"",
                        "\"error\"",
                    ]
                    .iter()
                    .any(|k| text.contains(k))))
        {
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return;
        };
        let payload = &value["payload"];
        match value["type"].as_str() {
            Some("session_meta") if !self.has_meta => {
                // Fork 文件中随后还会复制祖先的 session_meta，绝不替换首条身份。
                self.has_meta = true;
                self.foreign = payload["id"].as_str().is_some_and(|id| id != session);
                self.fork = payload["forked_from_id"].is_string();
                self.parent = payload
                    .pointer("/source/subagent/thread_spawn/parent_thread_id")
                    .and_then(Value::as_str)
                    .filter(|id| safe_id(id) && *id != session)
                    .map(str::to_owned);
                return;
            }
            Some("event_msg") => {}
            _ => return,
        }
        let Some(kind) = payload["type"].as_str() else {
            return;
        };
        let id = match payload.get("turn_id") {
            None | Some(Value::Null) if kind != "task_started" => self
                .turns
                .iter()
                .rev()
                .find(|t| t.started)
                .map(|t| t.id.as_str()),
            Some(Value::String(id)) if safe_id(id) => Some(id.as_str()),
            _ => None,
        };
        let Some(id) = id else {
            return;
        };
        if self.fork
            && let (Some(turn), Some(owner)) = (turn_uuid(id), turn_uuid(session))
            && turn < owner
        {
            return;
        }
        let started = kind == "task_started";
        if !(started
            || matches!(kind, "task_complete" | "turn_aborted")
            || kind == "error" && payload["will_retry"] == false)
        {
            return;
        }
        let index = match self.turns.iter().rposition(|t| t.id == id) {
            Some(i) => i,
            None => {
                // task_started 可能缺失或被截断。保留带明确 ID 的终态供已知 Hook
                // 配对，但不据此猜测新回合，也不增加 task_started 的计数。
                let id = id.to_owned();
                if self.turns.len() == MAX_TURNS {
                    self.turns.pop_front();
                }
                self.turns.push_back(Turn {
                    id,
                    ordinal: self.count + 1,
                    started: false,
                    terminal: None,
                });
                self.turns.len() - 1
            }
        };
        let turn = &mut self.turns[index];
        if started {
            if !turn.started {
                self.count += 1;
                turn.ordinal = self.count;
                turn.started = true;
            }
            return;
        }
        let terminal = &mut turn.terminal;
        let prior_quota = terminal.is_some_and(|t| t.quota);
        let (outcome, quota, provisional) = match kind {
            "task_complete" => {
                let failed = match &payload["error"] {
                    Value::Null => false,
                    Value::String(s) => !s.trim().is_empty(),
                    Value::Object(o) => !o.is_empty(),
                    Value::Array(a) => !a.is_empty(),
                    _ => true,
                };
                if failed {
                    (
                        TurnOutcome::Failed,
                        prior_quota || super::is_quota_failure(payload),
                        false,
                    )
                } else {
                    (TurnOutcome::Completed, false, false)
                }
            }
            "turn_aborted" => (TurnOutcome::Interrupted, false, false),
            "error" if terminal.is_none_or(|t| t.provisional) => (
                TurnOutcome::Failed,
                prior_quota || super::is_quota_failure(payload),
                true,
            ),
            _ => return,
        };
        *terminal = Some(Terminal {
            outcome,
            quota,
            provisional,
        });
    }
}
