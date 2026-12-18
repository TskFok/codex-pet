use pet_bridge::{
    claude_code::normalize_claude_code,
    claude_code_install::{
        apply_claude_code_patch, inspect_claude_code_hooks, plan_claude_code_install,
        plan_claude_code_remove,
    },
};
use pet_core::{
    AttentionReason, EventEnvelope, EventKind, SessionStatus, SessionStore, Source, SourceIdentity,
    TurnOutcome,
};
use serde_json::{Value, json};
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

const SESSION: &str = "0b3f6a52-7f4e-4a8e-9a39-3c1d2b4e5f60";

fn identity() -> SourceIdentity {
    SourceIdentity {
        source: Source::ClaudeCode,
        installation_id: "22222222-2222-4222-8222-222222222222".into(),
        instance_id: format!("hook-session:{SESSION}"),
    }
}

fn fixture(name: &str) -> Value {
    let raw: Value = serde_json::from_str(
        &std::fs::read_to_string(format!(
            "../../integrations/claude-code/fixtures/{name}.json"
        ))
        .unwrap(),
    )
    .unwrap();
    raw["input"].clone()
}

fn with_prompt(mut input: Value, prompt: &str) -> Value {
    input["prompt_id"] = json!(prompt);
    input
}

fn normalize(input: &Value, now: u64, state: &Path) -> Vec<EventEnvelope> {
    // 状态目录拒绝符号链接路径段（macOS 的 /var 指向 /private/var）。
    let state = state.canonicalize().unwrap().join("state");
    normalize_claude_code(input, &identity(), now, &state).unwrap()
}

fn one(input: &Value, now: u64, state: &Path) -> EventEnvelope {
    let mut events = normalize(input, now, state);
    assert_eq!(events.len(), 1);
    events.pop().unwrap()
}

#[test]
fn lifecycle_fixtures_map_to_turn_events_without_leaking_content() {
    let state = tempfile::tempdir().unwrap();
    for (name, kind, summary) in [
        ("user-prompt-submit", EventKind::TurnStarted, None),
        (
            "stop",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Completed,
            },
            None,
        ),
        ("stop-background-running", EventKind::TurnStarted, None),
        (
            "stop-failure-rate-limit",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed,
            },
            Some("额度已达上限"),
        ),
        (
            "stop-failure-server",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed,
            },
            None,
        ),
        (
            "interrupt",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Interrupted,
            },
            None,
        ),
    ] {
        let event = one(&fixture(name), 1_000, state.path());
        assert_eq!(event.kind, kind, "{name}");
        assert_eq!(event.summary.as_deref(), summary, "{name}");
        assert_eq!(event.session_id, SESSION);
        assert_eq!(event.turn_id.as_deref(), Some("prompt-1"));
        assert_eq!(event.project.as_ref().unwrap().name, "示例项目");
        assert!(event.project.as_ref().unwrap().directory.is_none());
        let encoded = serde_json::to_string(&event).unwrap();
        for secret in ["仅测试", "/测试/", "transcript", "rate_limit"] {
            assert!(!encoded.contains(secret), "{name} 泄露 {secret}");
        }
    }
}

#[test]
fn subagent_lifecycle_and_unrelated_notifications_are_ignored() {
    let state = tempfile::tempdir().unwrap();
    assert!(normalize(&fixture("subagent-stop"), 1, state.path()).is_empty());
    assert!(normalize(&fixture("notification-idle"), 1, state.path()).is_empty());
    // 没有待处理提示时，工具事件是空操作。
    assert!(normalize(&fixture("post-tool-use"), 1, state.path()).is_empty());
    assert!(
        normalize_claude_code(
            &json!({"hook_event_name": "Stop"}),
            &identity(),
            1,
            state.path()
        )
        .is_err()
    );
}

#[test]
fn permission_prompt_waits_until_the_next_tool_event_and_turn_end_notifies() {
    let state = tempfile::tempdir().unwrap();
    let mut store = SessionStore::default();
    let start = one(&fixture("user-prompt-submit"), 1_000, state.path());
    assert!(!store.apply(&start).should_notify);

    let ask = one(&fixture("notification-permission"), 2_000, state.path());
    assert!(matches!(
        ask.kind,
        EventKind::AttentionRequested {
            reason: AttentionReason::Approval,
            ..
        }
    ));
    assert!(!serde_json::to_string(&ask).unwrap().contains("仅测试"));
    // 重复提示复用同一请求 ID。
    let repeat = one(&fixture("notification-permission"), 2_500, state.path());
    assert_eq!(
        serde_json::to_value(&repeat.kind).unwrap()["requestId"],
        serde_json::to_value(&ask.kind).unwrap()["requestId"]
    );
    assert!(store.apply(&ask).should_notify);
    assert_eq!(
        store.snapshot().sessions[0].status,
        SessionStatus::NeedsAttention
    );

    let resolved = one(&fixture("post-tool-use"), 3_000, state.path());
    assert!(matches!(resolved.kind, EventKind::AttentionResolved { .. }));
    store.apply(&resolved);
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Running);
    assert!(normalize(&fixture("post-tool-use"), 3_100, state.path()).is_empty());

    let end = one(&fixture("stop"), 4_000, state.path());
    assert!(store.apply(&end).should_notify);
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Ended);
}

#[test]
fn next_prompt_reopens_session_and_background_stop_keeps_turn_running() {
    let state = tempfile::tempdir().unwrap();
    let mut store = SessionStore::default();
    store.apply(&one(&fixture("user-prompt-submit"), 1_000, state.path()));
    assert!(
        store
            .apply(&one(&fixture("stop"), 2_000, state.path()))
            .should_notify
    );

    let second = |name: &str| with_prompt(fixture(name), "prompt-2");
    store.apply(&one(&second("user-prompt-submit"), 3_000, state.path()));
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Running);
    assert!(
        !store
            .apply(&one(
                &second("stop-background-running"),
                4_000,
                state.path()
            ))
            .should_notify
    );
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Running);
    // 后台任务唤醒后同一回合再次停止才确认结束。
    assert!(
        store
            .apply(&one(&second("stop"), 5_000, state.path()))
            .should_notify
    );
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Ended);
    // 迟到的旧回合开始不会重开会话。
    store.apply(&one(&fixture("user-prompt-submit"), 1_500, state.path()));
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Ended);
}

#[test]
fn install_preserves_settings_is_idempotent_and_removes_only_owned_groups() {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("settings.json");
    let bridge = dir.path().join("带 空格's").join("pet-bridge");
    let foreign =
        json!({"matcher": "Bash", "hooks": [{"type": "command", "command": "echo 第三方"}]});
    let original = json!({
        "model": "opus",
        "env": {"FOO": "1"},
        "hooks": {"PostToolUse": [foreign.clone()]}
    });
    std::fs::write(&config, serde_json::to_vec_pretty(&original).unwrap()).unwrap();

    let existing = std::fs::read(&config).unwrap();
    let plan = plan_claude_code_install(&existing, &bridge).unwrap();
    apply_claude_code_patch(&config, &plan).unwrap();
    let installed: Value = serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(installed["model"], "opus");
    assert_eq!(installed["env"]["FOO"], "1");
    assert_eq!(installed["hooks"]["PostToolUse"][0], foreign);
    assert_eq!(
        installed["hooks"]["Notification"][0]["matcher"],
        "permission_prompt|elicitation_dialog|elicitation_url_dialog"
    );
    let (id, rows) = inspect_claude_code_hooks(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(rows.len(), plan.owned_entry_ids.len());
    let id = id.unwrap();

    // 重复安装不重复添加，路径升级保留安装 ID。
    let again = plan_claude_code_install(&std::fs::read(&config).unwrap(), &bridge).unwrap();
    assert_eq!(again.after_bytes, std::fs::read(&config).unwrap());
    let moved = dir.path().join("新路径").join("pet-bridge");
    let upgraded = plan_claude_code_install(&std::fs::read(&config).unwrap(), &moved).unwrap();
    let (upgraded_id, _) = inspect_claude_code_hooks(&upgraded.after_bytes).unwrap();
    assert_eq!(upgraded_id.unwrap(), id);

    let remove = plan_claude_code_remove(&std::fs::read(&config).unwrap(), &plan).unwrap();
    apply_claude_code_patch(&config, &remove).unwrap();
    let removed: Value = serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(removed, original);
}

#[test]
fn modified_owned_group_is_reported_instead_of_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let bridge = dir.path().join("pet-bridge");
    let plan = plan_claude_code_install(b"", &bridge).unwrap();
    let mut root: Value = serde_json::from_slice(&plan.after_bytes).unwrap();
    root["hooks"]["Stop"][0]["hooks"][0]["timeout"] = json!(30);
    let edited = serde_json::to_vec(&root).unwrap();
    assert!(inspect_claude_code_hooks(&edited).is_err());
    assert!(plan_claude_code_install(&edited, &bridge).is_err());
}

#[test]
fn cli_probe_writes_events_and_prints_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let probe = dir.path().join("events");
    let mut child = Command::new(env!("CARGO_BIN_EXE_pet-bridge"))
        .args(["claude-code", "--probe-dir"])
        .arg(&probe)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&fixture("user-prompt-submit")).unwrap())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert!(
        output.stdout.is_empty(),
        "UserPromptSubmit 的 stdout 会注入上下文"
    );
    let events: Vec<_> = std::fs::read_dir(&probe)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .collect();
    assert_eq!(events.len(), 1);
    let event: EventEnvelope =
        serde_json::from_slice(&std::fs::read(events[0].path()).unwrap()).unwrap();
    assert_eq!(event.identity.source, Source::ClaudeCode);
    assert_eq!(event.kind, EventKind::TurnStarted);
}
