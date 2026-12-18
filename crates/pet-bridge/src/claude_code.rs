//! Claude Code 生命周期 Hook 归一化。
//!
//! 只转换有明确语义的事件：`UserPromptSubmit` 开始，`Stop` 完成，`StopFailure` 失败，
//! `Interrupt` 中断；`Notification` 的权限 / 提问提示转为待处理，并在随后的工具或
//! 提问结果事件中解除。绝不保存提示词、消息正文、错误原文、transcript 或完整本机路径。
use pet_core::{
    AttentionReason, EventEnvelope, EventKind, ProjectContext, RequestLifetime, SCHEMA_VERSION,
    Source, SourceIdentity, TurnOutcome, decode_event,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub type AdapterError = String;

/// 同一毫秒内的阶段偏移，保证开始 < 待处理 < 解除 < 结束。
const PHASE_START: u64 = 0;
const PHASE_ATTENTION: u64 = 1;
const PHASE_RESOLVED: u64 = 2;
const PHASE_END: u64 = 3;

/// 安装时订阅的事件；`None` 表示不设匹配器。
pub const HOOK_EVENTS: [(&str, Option<&str>); 9] = [
    ("UserPromptSubmit", None),
    ("Stop", None),
    ("StopFailure", None),
    ("Interrupt", None),
    (
        "Notification",
        Some("permission_prompt|elicitation_dialog|elicitation_url_dialog"),
    ),
    ("PostToolUse", None),
    ("PostToolUseFailure", None),
    ("PermissionDenied", None),
    ("ElicitationResult", None),
];

/// 记录当前会话尚未解除的待处理提示，供随后的工具事件精确解除。
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PendingAttention {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    turn_id: Option<String>,
    request_id: String,
}

pub fn hook_session_id(input: &Value) -> Result<&str, AdapterError> {
    let session = input
        .get("session_id")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or("Hook 缺少有效字段：session_id")?;
    if session.len() > 256 || session.contains(['/', '\\']) || session.chars().any(char::is_control)
    {
        return Err("Hook 字段无效：session_id".into());
    }
    Ok(session)
}

fn optional_id(input: &Value, field: &str) -> Result<Option<String>, AdapterError> {
    match input.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.trim().is_empty() => Ok(None),
        Some(Value::String(value))
            if value.len() <= 256 && !value.chars().any(char::is_control) =>
        {
            Ok(Some(value.clone()))
        }
        _ => Err(format!("Hook 字段无效：{field}")),
    }
}

/// `state_dir` 保存每个会话最多一条待处理提示（仅含不透明 ID）。
pub fn normalize_claude_code(
    input: &Value,
    identity: &SourceIdentity,
    now_ms: u64,
    state_dir: &Path,
) -> Result<Vec<EventEnvelope>, AdapterError> {
    if identity.source != Source::ClaudeCode
        || identity.installation_id.trim().is_empty()
        || identity.instance_id.trim().is_empty()
    {
        return Err("Claude Code 来源身份无效".into());
    }
    let name = input
        .get("hook_event_name")
        .and_then(Value::as_str)
        .ok_or("Hook 缺少有效字段：hook_event_name")?;
    let session_id = hook_session_id(input)?;
    let turn_id = optional_id(input, "prompt_id")?;
    let in_subagent = optional_id(input, "agent_id")?.is_some();
    let marker = marker_path(state_dir, &identity.installation_id, session_id);
    let base = now_ms.saturating_mul(4);

    let (kind, turn_id, phase, summary) = match name {
        // 子代理的生命周期属于父回合，不单独上报开始/结束。
        "UserPromptSubmit" | "Stop" | "StopFailure" | "Interrupt" if in_subagent => {
            return Ok(Vec::new());
        }
        "UserPromptSubmit" => {
            clear_marker(&marker);
            (EventKind::TurnStarted, turn_id, PHASE_START, None)
        }
        "Stop" => {
            clear_marker(&marker);
            if has_running_background_tasks(input) {
                // 后台任务完成后宿主会唤醒同一回合继续，不能提前确认结束。
                (EventKind::TurnStarted, turn_id, PHASE_START, None)
            } else {
                (
                    EventKind::TurnEnded {
                        outcome: TurnOutcome::Completed,
                    },
                    turn_id,
                    PHASE_END,
                    None,
                )
            }
        }
        "StopFailure" => {
            clear_marker(&marker);
            let summary = is_quota_failure(input).then(|| "额度已达上限".to_owned());
            (
                EventKind::TurnEnded {
                    outcome: TurnOutcome::Failed,
                },
                turn_id,
                PHASE_END,
                summary,
            )
        }
        "Interrupt" => {
            clear_marker(&marker);
            (
                EventKind::TurnEnded {
                    outcome: TurnOutcome::Interrupted,
                },
                turn_id,
                PHASE_END,
                None,
            )
        }
        "Notification" => {
            let (reason, summary) = match input.get("notification_type").and_then(Value::as_str) {
                Some("permission_prompt") => (AttentionReason::Approval, "等待确认权限"),
                Some("elicitation_dialog" | "elicitation_url_dialog") => {
                    (AttentionReason::Answer, "等待回答提问")
                }
                _ => return Ok(Vec::new()),
            };
            // 同一回合尚未解除的提示复用原 ID，避免重复提醒。
            let request_id = match read_marker(&marker) {
                Some(pending) if pending.turn_id == turn_id => pending.request_id,
                _ => format!("notice-{now_ms}"),
            };
            write_marker(
                state_dir,
                &marker,
                &PendingAttention {
                    turn_id: turn_id.clone(),
                    request_id: request_id.clone(),
                },
            )?;
            (
                EventKind::AttentionRequested {
                    request_id,
                    reason,
                    lifetime: RequestLifetime::Turn,
                },
                turn_id,
                PHASE_ATTENTION,
                Some(summary.to_owned()),
            )
        }
        "PostToolUse" | "PostToolUseFailure" | "PermissionDenied" | "ElicitationResult" => {
            // 没有待处理提示时这是每次工具调用的快速空操作。
            let Some(pending) = read_marker(&marker) else {
                return Ok(Vec::new());
            };
            clear_marker(&marker);
            (
                EventKind::AttentionResolved {
                    request_id: pending.request_id,
                },
                pending.turn_id,
                PHASE_RESOLVED,
                None,
            )
        }
        _ => return Ok(Vec::new()),
    };

    let event = EventEnvelope {
        schema_version: SCHEMA_VERSION,
        event_id: uuid::Uuid::new_v4().to_string(),
        identity: identity.clone(),
        session_id: session_id.into(),
        parent_session_id: None,
        is_subagent: false,
        turn_id,
        upstream_event_id: None,
        sequence: Some(base.saturating_add(phase)),
        observation: None,
        question_birth: None,
        direct_question_owner: None,
        occurred_at_ms: now_ms,
        received_at_ms: None,
        summary,
        project: project_from_cwd(input),
        kind,
    };
    let bytes = serde_json::to_vec(&event).map_err(|_| "统一事件序列化失败")?;
    decode_event(&bytes).map_err(|_| "统一事件不符合协议限制")?;
    Ok(vec![event])
}

fn has_running_background_tasks(input: &Value) -> bool {
    input
        .get("background_tasks")
        .and_then(Value::as_array)
        .is_some_and(|tasks| {
            tasks.iter().any(|task| {
                // 带状态字段时只计运行中的任务；缺少状态视为仍在运行。
                match task.get("status").and_then(Value::as_str) {
                    Some(status) => matches!(status, "running" | "pending" | "in_progress"),
                    None => true,
                }
            })
        })
}

fn is_quota_failure(input: &Value) -> bool {
    matches!(
        input.get("error").and_then(Value::as_str),
        Some("rate_limit" | "billing_error")
    )
}

fn project_from_cwd(input: &Value) -> Option<ProjectContext> {
    let cwd = input.get("cwd").and_then(Value::as_str)?.trim();
    let name = cwd
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|segment| {
            !segment.is_empty()
                && !segment.ends_with(':')
                && !segment.chars().any(char::is_control)
                && segment.chars().count() <= 128
        })?;
    Some(ProjectContext {
        name: name.into(),
        directory: None,
    })
}

fn marker_path(state_dir: &Path, installation_id: &str, session_id: &str) -> PathBuf {
    let digest = Sha256::digest(format!("{installation_id}\n{session_id}").as_bytes());
    state_dir.join(format!("{digest:x}.json"))
}

fn read_marker(path: &Path) -> Option<PendingAttention> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 4096 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn clear_marker(path: &Path) {
    let _ = fs::remove_file(path);
}

fn write_marker(
    state_dir: &Path,
    path: &Path,
    pending: &PendingAttention,
) -> Result<(), AdapterError> {
    pet_core::paths::prepare_directory(state_dir).map_err(|_| "无法创建 Claude Code 状态目录")?;
    let bytes = serde_json::to_vec(pending).map_err(|_| "待处理记录序列化失败")?;
    let staging = state_dir.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = options
        .open(&staging)
        .and_then(|mut file| file.write_all(&bytes))
        .and_then(|_| fs::rename(&staging, path));
    if result.is_err() {
        let _ = fs::remove_file(&staging);
        return Err("无法保存待处理记录".into());
    }
    Ok(())
}
