use pet_core::{
    EventEnvelope, EventKind, ProjectContext, SCHEMA_VERSION, Source, SourceIdentity, TurnOutcome,
    decode_event,
};
use serde_json::Value;
use std::{
    env,
    ffi::OsStr,
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

pub type AdapterError = String;

const MAX_MESSAGE_FILES: usize = 32;
const MAX_MESSAGE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_MESSAGE_PREFIX_BYTES: usize = 16 * 1024;
const MAX_TRANSCRIPT_LINES: usize = 8;
const MAX_TRANSCRIPT_READ_BYTES: u64 = 512 * 1024;
const ANCHOR_TAIL_BYTES: u64 = 64 * 1024;
const MAX_ANCHOR_SCAN_BYTES: u64 = 4 * 1024 * 1024;
const ANTIGRAVITY_PRODUCTS: [&str; 3] = ["antigravity", "antigravity-cli", "antigravity-ide"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookEvent {
    SessionStart,
    PreInvocation,
    Stop,
}

impl HookEvent {
    pub fn parse(value: &str) -> Result<Self, AdapterError> {
        match value {
            "session-start" | "SessionStart" => Ok(Self::SessionStart),
            "pre-invocation" | "PreInvocation" => Ok(Self::PreInvocation),
            "stop" | "Stop" => Ok(Self::Stop),
            _ => Err("不支持的 Antigravity Hook 事件".into()),
        }
    }

    pub fn cli_name(self) -> &'static str {
        match self {
            Self::SessionStart => "session-start",
            Self::PreInvocation => "pre-invocation",
            Self::Stop => "stop",
        }
    }

    /// 遵循 Antigravity Hook 输出契约：绝不阻断或强制继续宿主循环。
    pub fn stdout_response(self) -> &'static str {
        match self {
            Self::SessionStart | Self::PreInvocation => "{}",
            Self::Stop => "{\"decision\":\"allow\"}",
        }
    }
}

/// Antigravity 公共 Hook 输入以 camelCase `conversationId` 标识会话。
pub fn hook_session_id(input: &Value) -> Result<&str, AdapterError> {
    let session = required(input, "conversationId")?;
    if session.contains(['/', '\\']) || session.chars().any(char::is_control) {
        return Err("Hook 字段无效：conversationId".into());
    }
    Ok(session)
}

/// 仅提取有明确语义的生命周期状态，绝不保存提示词、错误原文、transcript 或完整本机路径。
pub fn normalize_antigravity(
    event: HookEvent,
    input: &Value,
    identity: &SourceIdentity,
    now_ms: u64,
) -> Result<Vec<EventEnvelope>, AdapterError> {
    if identity.source != Source::Antigravity
        || identity.installation_id.trim().is_empty()
        || identity.instance_id.trim().is_empty()
    {
        return Err("Antigravity 来源身份无效".into());
    }
    let session_id = hook_session_id(input)?;
    if event == HookEvent::PreInvocation
        && let Some(invocation) = optional_u64(input, "invocationNum")?
        && invocation > 1
    {
        return Ok(Vec::new());
    }
    let (system_dirs, transcript_paths) = collect_session_paths(input, session_id);
    let (is_subagent, parent_session_id) =
        detect_subagent_with_paths(input, session_id, &system_dirs, &transcript_paths);
    let turn_anchor = detect_turn_anchor(&transcript_paths);
    let started = || {
        (
            turn_anchor.map(|step| format!("step-{step}")),
            turn_anchor.map(|step| step.saturating_mul(16)),
            EventKind::TurnStarted,
            None,
        )
    };
    let (turn_id, sequence, kind, summary) = match event {
        HookEvent::SessionStart | HookEvent::PreInvocation => started(),
        HookEvent::Stop => {
            let execution_num = optional_u64(input, "executionNum")?;
            let fully_idle = optional_bool(input, "fullyIdle")?;
            let (outcome, summary) = stop_outcome_and_summary(input);
            if outcome == TurnOutcome::Completed
                && (fully_idle == Some(false)
                    || system_dirs.iter().any(|dir| has_undelivered_messages(dir)))
            {
                // 本次输出已停，但执行器还在等唤醒，不能确认回合结束。
                started()
            } else {
                let turn_id = turn_anchor
                    .map(|step| format!("step-{step}"))
                    .or_else(|| execution_num.map(|n| format!("execution-{n}")));
                let sequence = turn_anchor.map(|step| {
                    step.saturating_mul(16)
                        .saturating_add(1 + execution_num.unwrap_or(0).min(14))
                });
                (turn_id, sequence, EventKind::TurnEnded { outcome }, summary)
            }
        }
    };
    let envelope = EventEnvelope {
        schema_version: SCHEMA_VERSION,
        event_id: uuid::Uuid::new_v4().to_string(),
        identity: identity.clone(),
        session_id: session_id.into(),
        parent_session_id,
        is_subagent,
        turn_id,
        upstream_event_id: None,
        sequence,
        observation: None,
        question_birth: None,
        direct_question_owner: None,
        occurred_at_ms: now_ms,
        received_at_ms: None,
        summary,
        project: project_from_workspaces(input),
        kind,
    };
    let bytes = serde_json::to_vec(&envelope).map_err(|_| "统一事件序列化失败")?;
    decode_event(&bytes).map_err(|_| "统一事件不符合协议限制")?;
    Ok(vec![envelope])
}

fn stop_outcome_and_summary(input: &Value) -> (TurnOutcome, Option<String>) {
    let raw_reason = input
        .get("terminationReason")
        .and_then(Value::as_str)
        .map(|value| {
            let trimmed = value.trim().to_ascii_uppercase();
            trimmed
                .strip_prefix("EXECUTOR_TERMINATION_REASON_")
                .unwrap_or(&trimmed)
                .to_owned()
        });
    let error = input.get("error").filter(|value| match value {
        Value::Null => false,
        Value::String(text) => !text.trim().is_empty(),
        Value::Object(fields) => !fields.is_empty(),
        Value::Array(items) => !items.is_empty(),
        _ => true,
    });
    let error_text =
        error.and_then(|value| value.as_str().or_else(|| value.get("message")?.as_str()));
    let is_quota = raw_reason
        .as_deref()
        .is_some_and(is_quota_termination_reason)
        || error_text.is_some_and(is_quota_error_text);
    let outcome = match raw_reason.as_deref() {
        _ if error.is_some() => TurnOutcome::Failed,
        Some("NO_TOOL_CALL" | "MODEL_STOP") => TurnOutcome::Completed,
        Some("USER_CANCELED") => TurnOutcome::Interrupted,
        Some(
            "ERROR"
            | "MAX_TOKEN_BUDGET_EXCEEDED"
            | "QUOTA_EXCEEDED"
            | "RESOURCE_EXHAUSTED"
            | "RATE_LIMIT_EXCEEDED",
        ) => TurnOutcome::Failed,
        _ => TurnOutcome::Unknown,
    };
    // 绝不落盘宿主原始错误文本，仅在命中额度上限特征时输出静态安全提示。
    let summary = is_quota.then(|| "额度已达上限".to_owned());
    (outcome, summary)
}

fn is_quota_termination_reason(reason: &str) -> bool {
    matches!(
        reason,
        "MAX_TOKEN_BUDGET_EXCEEDED"
            | "QUOTA_EXCEEDED"
            | "RESOURCE_EXHAUSTED"
            | "RATE_LIMIT_EXCEEDED"
    )
}

fn is_quota_error_text(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    lower.contains("resource_exhausted")
        || lower.contains("quota_exhausted")
        || lower.contains("quota_exceeded")
        || lower.contains("individual quota")
        || lower.contains("quota reached")
        || lower.contains("quota exceeded")
        || lower.contains("quota exhausted")
        || lower.contains("rate_limit_exceeded")
        || lower.contains("usage limit")
        || lower.contains("usage_limit")
}

#[derive(Debug, PartialEq, Eq)]
enum TranscriptCheck {
    Subagent(Option<String>),
    Root,
    Unknown,
}

fn collect_session_paths(input: &Value, session_id: &str) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut system_dirs = Vec::new();
    let mut transcript_paths = Vec::new();

    if let Some(artifact_dir) = absolute_path_field(input, "artifactDirectoryPath") {
        push_unique(&mut system_dirs, artifact_dir.join(".system_generated"));
    }
    if let Some(transcript_path) = absolute_path_field(input, "transcriptPath") {
        if let Some(system_dir) = find_system_generated_ancestor(&transcript_path) {
            push_unique(&mut system_dirs, system_dir);
        }
        push_unique(&mut transcript_paths, transcript_path);
    }

    let has_existing_input_path = system_dirs.iter().any(|dir| is_regular_dir(dir))
        || transcript_paths
            .iter()
            .any(|path| is_regular_file(path).is_some());
    if !has_existing_input_path && is_safe_path_segment(session_id) {
        for gemini_root in antigravity_gemini_roots() {
            for product in ANTIGRAVITY_PRODUCTS {
                let candidate = gemini_root
                    .join(product)
                    .join("brain")
                    .join(session_id)
                    .join(".system_generated");
                if is_regular_dir(&candidate) {
                    push_unique(&mut system_dirs, candidate);
                }
            }
        }
    }

    for system_dir in &system_dirs {
        let logs = system_dir.join("logs");
        push_unique(&mut transcript_paths, logs.join("transcript.jsonl"));
        push_unique(&mut transcript_paths, logs.join("transcript_full.jsonl"));
    }

    (system_dirs, transcript_paths)
}

/// Antigravity 真实运行时 `Stop` 的 `executionNum` 在每个用户回合都会重置为 `0`，
/// 而 `PreInvocation` 不携带 `executionNum`。若会话 `transcript.jsonl` 在磁盘可读，
/// 取最近一次回合发起步（`USER_INPUT` / `SYSTEM_MESSAGE`）的 `step_index` 作为共享回合锚点，
/// 使同回合的 `PreInvocation` 与 `Stop` 精确配对，并支持多回合及额度失败后的干净退出。
fn detect_turn_anchor(transcript_paths: &[PathBuf]) -> Option<u64> {
    for path in transcript_paths {
        if let Some(step_index) = latest_turn_anchor(path) {
            return Some(step_index);
        }
    }
    None
}

fn latest_turn_anchor(path: &Path) -> Option<u64> {
    transcript_progress(path).anchor
}

/// 只暴露数字水位，供桌面端判断 Stop 之后是否出现了新步骤。
#[derive(Clone, Copy, Default)]
pub struct TranscriptProgress {
    pub step: Option<u64>,
    pub anchor: Option<u64>,
}

pub fn transcript_progress(path: &Path) -> TranscriptProgress {
    read_progress(path).unwrap_or_default()
}

fn read_progress(path: &Path) -> Option<TranscriptProgress> {
    #[derive(serde::Deserialize)]
    struct Step {
        step_index: u64,
        source: Option<String>,
        #[serde(rename = "type")]
        kind: Option<String>,
    }

    let mut file = pet_core::paths::open_regular(path, fs::OpenOptions::new().read(true)).ok()?;
    let len = file.metadata().ok()?.len();
    let mut progress = TranscriptProgress::default();
    let mut bytes = Vec::new();
    let mut end = len;
    // 先读末尾 64 KiB。未命中时保留跨边界的半行，再向前补读至多 4 MiB。
    for limit in [ANCHOR_TAIL_BYTES, MAX_ANCHOR_SCAN_BYTES] {
        let start = len.saturating_sub(limit);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut chunk = vec![0; (end - start) as usize];
        file.read_exact(&mut chunk).ok()?;
        chunk.append(&mut bytes);
        bytes = chunk;
        let offset = if start == 0 {
            0
        } else {
            bytes
                .iter()
                .position(|&b| b == b'\n')
                .map_or(bytes.len(), |i| i + 1)
        };
        for line in bytes[offset..].rsplit(|&b| b == b'\n') {
            let Ok(step) = serde_json::from_slice::<Step>(line) else {
                continue;
            };
            progress.step.get_or_insert(step.step_index);
            if step.source.as_deref() == Some("USER_EXPLICIT")
                || step.kind.as_deref() == Some("USER_INPUT")
                || (step.source.as_deref() == Some("SYSTEM")
                    && step.kind.as_deref() == Some("SYSTEM_MESSAGE"))
            {
                progress.anchor = Some(step.step_index);
                return Some(progress);
            }
        }
        if start == 0 {
            break;
        }
        bytes.truncate(offset);
        end = start;
    }
    Some(progress)
}

/// Antigravity 当前公共 Hook stdin 仅携带通用元数据，不含 `isSubagent` / `parentConversationId`。
/// 因此按以下优先级识别子代理（绝不把任何提示词、transcript 或本机路径写入事件）：
/// 1. 显式载荷字段（`isSubagent` / `parentConversationId` 等，兼容未来宿主）；
/// 2. 会话 `.system_generated/messages/`（含 `undelivered/`）中由父会话 `invoke_subagent` 派发的消息元数据；
/// 3. 会话 `transcriptPath` 首段在 `USER_INPUT` / `PLANNER_RESPONSE` 之前出现的父会话 `[Message]` 系统消息。
fn detect_subagent_with_paths(
    input: &Value,
    session_id: &str,
    system_dirs: &[PathBuf],
    transcript_paths: &[PathBuf],
) -> (bool, Option<String>) {
    let explicit_parent = input
        .get("parentConversationId")
        .or_else(|| input.get("parent_conversation_id"))
        .and_then(Value::as_str)
        .and_then(|value| sanitize_parent_id(value, session_id));
    let explicit_flag = input
        .get("isSubagent")
        .or_else(|| input.get("is_subagent"))
        .and_then(Value::as_bool)
        == Some(true);
    if explicit_flag || explicit_parent.is_some() {
        return (true, explicit_parent);
    }

    for system_dir in system_dirs {
        if let Some(parent) = inspect_messages_dir(&system_dir.join("messages"), session_id)
            .or_else(|| {
                inspect_messages_dir(&system_dir.join("messages").join("undelivered"), session_id)
            })
        {
            return (true, parent);
        }
    }

    for transcript_path in transcript_paths {
        match inspect_transcript(transcript_path, session_id) {
            TranscriptCheck::Subagent(parent) => return (true, parent),
            TranscriptCheck::Root => return (false, None),
            TranscriptCheck::Unknown => {}
        }
    }

    (false, None)
}

fn sanitize_parent_id(raw: &str, session_id: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == session_id
        || trimmed.eq_ignore_ascii_case("system")
        || trimmed.contains(['/', '\\'])
        || trimmed.chars().any(char::is_control)
        || trimmed.chars().count() > 256
    {
        return None;
    }
    Some(trimmed.to_owned())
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

fn absolute_path_field(input: &Value, field: &str) -> Option<PathBuf> {
    let raw = input.get(field).and_then(Value::as_str)?.trim();
    if raw.is_empty() || raw.contains('\0') {
        return None;
    }
    let path = PathBuf::from(raw);
    path.is_absolute().then_some(path)
}

fn find_system_generated_ancestor(path: &Path) -> Option<PathBuf> {
    let mut current = path.parent();
    for _ in 0..3 {
        let dir = current?;
        if dir.file_name() == Some(OsStr::new(".system_generated")) {
            return Some(dir.to_path_buf());
        }
        current = dir.parent();
    }
    None
}

fn antigravity_gemini_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(config_home) = env::var_os("ANTIGRAVITY_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        && let Some(parent) = config_home.parent()
    {
        push_unique(&mut roots, parent.to_path_buf());
    }
    if let Some(home) = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
    {
        push_unique(&mut roots, home.join(".gemini"));
    }
    roots
}

fn push_unique(list: &mut Vec<PathBuf>, item: PathBuf) {
    if !list.iter().any(|existing| existing == &item) {
        list.push(item);
    }
}

fn is_regular_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.is_dir() && !pet_core::paths::is_link(&meta))
        .unwrap_or(false)
}

fn is_regular_file(path: &Path) -> Option<u64> {
    let meta = fs::symlink_metadata(path).ok()?;
    (meta.is_file() && !pet_core::paths::is_link(&meta)).then_some(meta.len())
}

/// 唤醒只依赖队列文件是否存在，不解析消息正文。
pub fn has_undelivered_messages(system_dir: &Path) -> bool {
    let messages = system_dir.join("messages");
    let queue = messages.join("undelivered");
    is_regular_dir(system_dir)
        && is_regular_dir(&messages)
        && is_regular_dir(&queue)
        && fs::read_dir(queue).is_ok_and(|entries| {
            entries.flatten().any(|entry| {
                let name = entry.file_name();
                name != "read.json"
                    && name.to_string_lossy().ends_with(".json")
                    && is_regular_file(&entry.path()).is_some()
            })
        })
}

fn inspect_messages_dir(dir: &Path, session_id: &str) -> Option<Option<String>> {
    if !is_regular_dir(dir) {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    let mut scanned = 0usize;
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if name == "read.json" || !name.ends_with(".json") {
            continue;
        }
        let path = entry.path();
        let Some(len) = is_regular_file(&path) else {
            continue;
        };
        scanned += 1;
        if scanned > MAX_MESSAGE_FILES {
            break;
        }
        if let Some(parent) = inspect_message_file(&path, len, session_id) {
            return Some(parent);
        }
    }
    None
}

fn inspect_message_file(path: &Path, len: u64, session_id: &str) -> Option<Option<String>> {
    let file = File::open(path).ok()?;
    if len <= MAX_MESSAGE_BYTES {
        let mut bytes = Vec::with_capacity(len.min(64 * 1024) as usize);
        file.take(MAX_MESSAGE_BYTES + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 > MAX_MESSAGE_BYTES {
            return inspect_message_prefix(
                &bytes[..bytes.len().min(MAX_MESSAGE_PREFIX_BYTES)],
                session_id,
            );
        }
        let value: Value = serde_json::from_slice(&bytes).ok()?;
        if value
            .get("recipient")
            .and_then(Value::as_str)
            .is_some_and(|recipient| recipient != session_id)
        {
            return None;
        }
        let invoked = value
            .pointer("/sourceMetadata/tool/toolCall/name")
            .and_then(Value::as_str)
            == Some("invoke_subagent");
        let from_parent = value
            .pointer("/renderDetails/messageTitle")
            .and_then(Value::as_str)
            == Some("Message from Parent Agent");
        if invoked || from_parent {
            let parent = value
                .pointer("/sourceMetadata/tool/conversationId")
                .and_then(Value::as_str)
                .and_then(|raw| sanitize_parent_id(raw, session_id))
                .or_else(|| {
                    value
                        .get("sender")
                        .and_then(Value::as_str)
                        .and_then(|raw| sanitize_parent_id(raw, session_id))
                });
            return Some(parent);
        }
        return None;
    }

    let mut prefix = Vec::with_capacity(MAX_MESSAGE_PREFIX_BYTES);
    file.take(MAX_MESSAGE_PREFIX_BYTES as u64)
        .read_to_end(&mut prefix)
        .ok()?;
    inspect_message_prefix(&prefix, session_id)
}

fn inspect_message_prefix(bytes: &[u8], session_id: &str) -> Option<Option<String>> {
    let text = String::from_utf8_lossy(bytes);
    if let Some(recipient) = extract_json_string_field(&text, "recipient")
        && recipient != session_id
    {
        return None;
    }
    if extract_json_string_field(&text, "messageTitle").as_deref()
        == Some("Message from Parent Agent")
    {
        let parent = extract_json_string_field(&text, "sender")
            .and_then(|raw| sanitize_parent_id(&raw, session_id));
        return Some(parent);
    }
    None
}

fn extract_json_string_field(text: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\"");
    let start = text.find(&needle)? + needle.len();
    let rest = text[start..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let rest = rest.strip_prefix('"')?;
    let mut out = String::new();
    let mut escaped = false;
    for ch in rest.chars() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        match ch {
            '\\' => escaped = true,
            '"' => return Some(out),
            _ => out.push(ch),
        }
        if out.len() > 256 {
            return None;
        }
    }
    None
}

fn inspect_transcript(path: &Path, session_id: &str) -> TranscriptCheck {
    if is_regular_file(path).is_none() {
        return TranscriptCheck::Unknown;
    }
    let Ok(file) = File::open(path) else {
        return TranscriptCheck::Unknown;
    };
    let mut reader = BufReader::new(file.take(MAX_TRANSCRIPT_READ_BYTES));
    let mut line = String::new();
    for _ in 0..MAX_TRANSCRIPT_LINES {
        line.clear();
        let Ok(read) = reader.read_line(&mut line) else {
            return TranscriptCheck::Unknown;
        };
        if read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            return TranscriptCheck::Unknown;
        };
        let source = value.get("source").and_then(Value::as_str);
        let step_type = value.get("type").and_then(Value::as_str);
        if source == Some("USER_EXPLICIT")
            || matches!(step_type, Some("USER_INPUT" | "PLANNER_RESPONSE"))
        {
            return TranscriptCheck::Root;
        }
        if source == Some("SYSTEM")
            && step_type == Some("SYSTEM_MESSAGE")
            && let Some(content) = value.get("content").and_then(Value::as_str)
            && let Some(parent) = extract_parent_from_system_message(content, session_id)
        {
            return TranscriptCheck::Subagent(Some(parent));
        }
    }
    TranscriptCheck::Unknown
}

fn extract_parent_from_system_message(content: &str, session_id: &str) -> Option<String> {
    for line in content.lines().take(16) {
        let Some(rest) = line.trim_start().strip_prefix("[Message]") else {
            continue;
        };
        if !rest.contains("timestamp=") {
            continue;
        }
        for token in rest.split_whitespace() {
            if let Some(sender) = token.strip_prefix("sender=") {
                return sanitize_parent_id(sender, session_id);
            }
        }
    }
    None
}

fn required<'a>(input: &'a Value, field: &str) -> Result<&'a str, AdapterError> {
    input
        .get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("Hook 缺少有效字段：{field}"))
}

fn optional_bool(input: &Value, field: &str) -> Result<Option<bool>, AdapterError> {
    match input.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        _ => Err(format!("Hook 字段无效：{field}")),
    }
}

fn optional_u64(input: &Value, field: &str) -> Result<Option<u64>, AdapterError> {
    match input.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(value)) => value
            .as_u64()
            .map(Some)
            .ok_or_else(|| format!("Hook 字段无效：{field}")),
        _ => Err(format!("Hook 字段无效：{field}")),
    }
}

fn project_from_workspaces(input: &Value) -> Option<ProjectContext> {
    let first = input
        .get("workspacePaths")
        .and_then(Value::as_array)?
        .iter()
        .find_map(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())?;
    let trimmed = first.trim_end_matches(['/', '\\']);
    let name = trimmed
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|segment| {
            !segment.is_empty()
                && !segment.chars().any(char::is_control)
                && segment.chars().count() <= 128
        })?;
    Some(ProjectContext {
        name: name.into(),
        directory: None,
    })
}
