use pet_bridge::{
    antigravity::{HookEvent, normalize_antigravity},
    antigravity_install::{
        HOOK_NAME, apply_antigravity_patch, inspect_antigravity_hooks, plan_antigravity_install,
        plan_antigravity_remove, windows_command,
    },
};
use pet_core::{EventKind, NotificationKind, SessionStore, Source, SourceIdentity, TurnOutcome};
use serde_json::{Value, json};
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

fn identity() -> SourceIdentity {
    SourceIdentity {
        source: Source::Antigravity,
        installation_id: "11111111-1111-4111-8111-111111111111".into(),
        instance_id: "hook-session:ec33ebf9-0cba-4100-8142-c61503f6c587".into(),
    }
}

fn fixture(name: &str) -> (HookEvent, Value) {
    let raw: Value = serde_json::from_str(
        &std::fs::read_to_string(format!(
            "../../integrations/antigravity/fixtures/{name}.json"
        ))
        .unwrap(),
    )
    .unwrap();
    let event = HookEvent::parse(raw["event"].as_str().unwrap()).unwrap();
    (event, raw["input"].clone())
}

#[test]
fn lifecycle_fixtures_map_start_and_stop_outcomes_accurately() {
    for (name, expected_kind, expected_turn) in [
        ("session-start", EventKind::TurnStarted, None),
        ("pre-invocation", EventKind::TurnStarted, None),
        (
            "stop-completed",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Completed,
            },
            Some("execution-1"),
        ),
        (
            "stop-interrupted",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Interrupted,
            },
            Some("execution-2"),
        ),
        (
            "stop-failed",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed,
            },
            Some("execution-3"),
        ),
        (
            "stop-max-invocations",
            EventKind::TurnEnded {
                outcome: TurnOutcome::Unknown,
            },
            Some("execution-4"),
        ),
    ] {
        let (event, input) = fixture(name);
        let events = normalize_antigravity(event, &input, &identity(), 100).unwrap();
        assert_eq!(events.len(), 1, "{name}");
        assert_eq!(events[0].kind, expected_kind, "{name}");
        assert_eq!(events[0].turn_id.as_deref(), expected_turn, "{name}");
        assert_eq!(
            events[0].project.as_ref().map(|p| p.name.as_str()),
            Some("codex-pet"),
            "{name}"
        );
        assert_eq!(
            events[0]
                .project
                .as_ref()
                .and_then(|p| p.directory.as_deref()),
            None,
            "{name}"
        );
        assert_eq!(events[0].summary, None, "{name}");
        assert_eq!(events[0].sequence, None, "{name}");
    }
}

#[test]
fn mid_turn_pre_invocation_is_ignored_to_avoid_noise() {
    let (event, input) = fixture("pre-invocation-mid-turn");
    assert!(
        normalize_antigravity(event, &input, &identity(), 100)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn sensitive_prompt_paths_and_error_text_never_enter_normalized_event() {
    let (event, mut input) = fixture("stop-failed");
    input["lastUserInput"] = json!("绝密用户提示".repeat(20000));
    input["transcriptPath"] = json!("/Users/secret/transcript.jsonl");
    input["artifactDirectoryPath"] = json!("/Users/secret/artifacts");
    input["workspacePaths"] = json!(["/Users/secret/projects/codex-pet"]);
    input["error"] = json!("Bearer sk-secret-token");
    let events = normalize_antigravity(event, &input, &identity(), 100).unwrap();
    let bytes = serde_json::to_vec(&events).unwrap();
    assert!(bytes.len() < 64 * 1024);
    let text = String::from_utf8(bytes).unwrap();
    for forbidden in [
        "绝密",
        "/Users/secret",
        "transcript.jsonl",
        "artifacts",
        "sk-secret-token",
    ] {
        assert!(!text.contains(forbidden), "unexpected leak: {forbidden}");
    }
    assert!(text.contains("codex-pet"));
}

#[test]
fn invalid_identity_missing_conversation_id_or_bad_numbers_are_rejected() {
    let (event, mut input) = fixture("pre-invocation");
    input["conversationId"] = json!(" ");
    assert!(normalize_antigravity(event, &input, &identity(), 1).is_err());

    let (stop_event, mut stop_input) = fixture("stop-completed");
    stop_input["executionNum"] = json!(-1);
    assert!(normalize_antigravity(stop_event, &stop_input, &identity(), 1).is_err());

    let mut wrong = identity();
    wrong.source = Source::Codex;
    let (event, input) = fixture("pre-invocation");
    assert!(normalize_antigravity(event, &input, &wrong, 1).is_err());
}

#[test]
fn multi_turn_antigravity_stops_notify_once_per_execution_and_dedupe_retries() {
    let mut store = SessionStore::default();
    let (pre_event, pre_input) = fixture("pre-invocation");
    let start = normalize_antigravity(pre_event, &pre_input, &identity(), 1)
        .unwrap()
        .remove(0);
    assert!(!store.apply(&start).should_notify);

    for (name, expected_outcome) in [
        ("stop-completed", TurnOutcome::Completed),
        ("stop-failed", TurnOutcome::Failed),
    ] {
        let (event, input) = fixture(name);
        let end = normalize_antigravity(event, &input, &identity(), 2)
            .unwrap()
            .remove(0);
        assert!(store.apply(&end).should_notify, "{name}");
        // 同 executionNum 重复投递不会重复提醒
        let retry = normalize_antigravity(event, &input, &identity(), 3)
            .unwrap()
            .remove(0);
        assert!(!store.apply(&retry).should_notify, "{name}");
        assert!(store.snapshot().notifications.iter().any(|note| matches!(
            note.kind,
            NotificationKind::TurnEnded { outcome } if outcome == expected_outcome
        )));
    }
    assert_eq!(store.snapshot().notifications.len(), 2);
}

#[test]
fn antigravity_subagent_markers_set_is_subagent_flag() {
    let (event, mut input) = fixture("stop-completed");
    let plain = &normalize_antigravity(event, &input, &identity(), 100).unwrap()[0];
    assert!(!plain.is_subagent);
    assert_eq!(plain.parent_session_id, None);

    input["isSubagent"] = json!(true);
    let flagged = &normalize_antigravity(event, &input, &identity(), 101).unwrap()[0];
    assert!(flagged.is_subagent);
    assert_eq!(flagged.parent_session_id, None);

    let (event2, mut input2) = fixture("stop-completed");
    input2["parentConversationId"] = json!("parent-conversation-id");
    let with_parent = &normalize_antigravity(event2, &input2, &identity(), 102).unwrap()[0];
    assert!(with_parent.is_subagent);
    assert_eq!(
        with_parent.parent_session_id.as_deref(),
        Some("parent-conversation-id")
    );
}

#[test]
fn antigravity_detects_subagent_from_messages_metadata_and_keeps_privacy() {
    let dir = tempfile::tempdir().unwrap();
    let child_id = "445e4336-8671-48c4-815b-f9fa00cfb26e";
    let parent_id = "57099cf3-e790-447b-aa36-0e4cdb4979f1";
    let artifact_dir = dir.path().join(child_id);
    let messages_dir = artifact_dir.join(".system_generated/messages");
    std::fs::create_dir_all(&messages_dir).unwrap();
    std::fs::write(
        messages_dir.join("msg-1.json"),
        serde_json::to_vec(&json!({
            "id": "msg-1",
            "recipient": child_id,
            "sender": parent_id,
            "renderDetails": {
                "messageTitle": "Message from Parent Agent"
            },
            "content": "绝密子代理任务提示词",
            "sourceMetadata": {
                "tool": {
                    "conversationId": parent_id,
                    "toolCall": {
                        "name": "invoke_subagent",
                        "argumentsJson": "{\"Prompt\":\"绝密参数\"}"
                    }
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    for (fixture_name, event_kind) in [
        ("pre-invocation", HookEvent::PreInvocation),
        ("stop-completed", HookEvent::Stop),
    ] {
        let (_, mut input) = fixture(fixture_name);
        input["conversationId"] = json!(child_id);
        input["artifactDirectoryPath"] = json!(artifact_dir.to_str().unwrap());
        input["transcriptPath"] = json!(
            artifact_dir
                .join(".system_generated/logs/transcript.jsonl")
                .to_str()
                .unwrap()
        );
        let events = normalize_antigravity(event_kind, &input, &identity(), 200).unwrap();
        assert_eq!(events.len(), 1);
        assert!(events[0].is_subagent);
        assert_eq!(events[0].parent_session_id.as_deref(), Some(parent_id));
        let encoded = serde_json::to_string(&events[0]).unwrap();
        assert!(!encoded.contains("绝密"));
        assert!(!encoded.contains(".system_generated"));
    }

    // 未投递队列 messages/undelivered 中的 invoke_subagent 同样可识别
    let undelivered_id = "091a41f9-29ff-4374-b013-07831347522a";
    let undelivered_dir = dir
        .path()
        .join(undelivered_id)
        .join(".system_generated/messages/undelivered");
    std::fs::create_dir_all(&undelivered_dir).unwrap();
    std::fs::write(
        undelivered_dir.join("pending.json"),
        serde_json::to_vec(&json!({
            "recipient": undelivered_id,
            "sender": parent_id,
            "sourceMetadata": {
                "tool": {
                    "conversationId": parent_id,
                    "toolCall": { "name": "invoke_subagent" }
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    let (_, mut pending_input) = fixture("pre-invocation");
    pending_input["conversationId"] = json!(undelivered_id);
    pending_input["artifactDirectoryPath"] =
        json!(dir.path().join(undelivered_id).to_str().unwrap());
    let pending_event =
        &normalize_antigravity(HookEvent::PreInvocation, &pending_input, &identity(), 201).unwrap()
            [0];
    assert!(pending_event.is_subagent);
    assert_eq!(pending_event.parent_session_id.as_deref(), Some(parent_id));
}

#[test]
fn antigravity_detects_subagent_from_transcript_and_never_misclassifies_parent_or_tasks() {
    let dir = tempfile::tempdir().unwrap();
    let child_id = "39ae1525-b785-4d37-849d-dad354323fa5";
    let parent_id = "57099cf3-e790-447b-aa36-0e4cdb4979f1";

    // 1. 仅存在 transcriptPath（无 messages 目录），且第 0 步为 SessionStart 注入，第 1 步为父会话消息
    let child_transcript = dir.path().join("child-transcript.jsonl");
    std::fs::write(
        &child_transcript,
        format!(
            "{}\n{}\n",
            json!({
                "step_index": 0,
                "source": "SYSTEM",
                "type": "SYSTEM_MESSAGE",
                "content": "Welcome from SessionStart hook"
            }),
            json!({
                "step_index": 1,
                "source": "SYSTEM",
                "type": "SYSTEM_MESSAGE",
                "content": format!(
                    "The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-01T07:25:43Z sender={parent_id} priority=MESSAGE_PRIORITY_HIGH content=Do work"
                )
            })
        ),
    )
    .unwrap();
    let (_, mut child_input) = fixture("stop-completed");
    child_input["conversationId"] = json!(child_id);
    child_input["transcriptPath"] = json!(child_transcript.to_str().unwrap());
    let child_event =
        &normalize_antigravity(HookEvent::Stop, &child_input, &identity(), 300).unwrap()[0];
    assert!(child_event.is_subagent);
    assert_eq!(child_event.parent_session_id.as_deref(), Some(parent_id));

    // 2. 父会话：第 0 步为 USER_INPUT，后续收到子代理 send_message 和后台任务完成消息，绝不误判为子代理
    let parent_dir = dir.path().join(parent_id);
    let parent_messages = parent_dir.join(".system_generated/messages");
    let parent_logs = parent_dir.join(".system_generated/logs");
    std::fs::create_dir_all(&parent_messages).unwrap();
    std::fs::create_dir_all(&parent_logs).unwrap();
    std::fs::write(
        parent_messages.join("reply.json"),
        serde_json::to_vec(&json!({
            "recipient": parent_id,
            "sender": child_id,
            "renderDetails": {
                "messageTitle": "Message from Codebase Researcher (research)"
            },
            "sourceMetadata": {
                "tool": {
                    "conversationId": child_id,
                    "toolCall": { "name": "send_message" }
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    std::fs::write(
        parent_messages.join("task.json"),
        serde_json::to_vec(&json!({
            "recipient": parent_id,
            "sender": format!("{parent_id}/task-242"),
            "renderDetails": { "messageTitle": "Unit tests finished" },
            "sourceMetadata": {
                "tool": {
                    "conversationId": parent_id,
                    "toolCall": { "name": "run_command" }
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    let parent_transcript = parent_logs.join("transcript.jsonl");
    std::fs::write(
        &parent_transcript,
        format!(
            "{}\n{}\n",
            json!({
                "step_index": 0,
                "source": "USER_EXPLICIT",
                "type": "USER_INPUT",
                "content": "请帮我排查 bug"
            }),
            json!({
                "step_index": 2,
                "source": "SYSTEM",
                "type": "SYSTEM_MESSAGE",
                "content": format!(
                    "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-01T07:26:16Z sender={child_id} priority=MESSAGE_PRIORITY_HIGH content=Done"
                )
            })
        ),
    )
    .unwrap();
    let (_, mut parent_input) = fixture("stop-completed");
    parent_input["conversationId"] = json!(parent_id);
    parent_input["artifactDirectoryPath"] = json!(parent_dir.to_str().unwrap());
    parent_input["transcriptPath"] = json!(parent_transcript.to_str().unwrap());
    let parent_event =
        &normalize_antigravity(HookEvent::Stop, &parent_input, &identity(), 301).unwrap()[0];
    assert!(!parent_event.is_subagent);
    assert_eq!(parent_event.parent_session_id, None);

    // 3. 后台任务消息 sender=<id>/task-1 即使出现在首步也不应误判为子代理
    let task_transcript = dir.path().join("task-transcript.jsonl");
    std::fs::write(
        &task_transcript,
        format!(
            "{}\n",
            json!({
                "step_index": 0,
                "source": "SYSTEM",
                "type": "SYSTEM_MESSAGE",
                "content": format!(
                    "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-01T07:26:16Z sender={parent_id}/task-1 priority=MESSAGE_PRIORITY_HIGH content=Timer"
                )
            })
        ),
    )
    .unwrap();
    let (_, mut task_input) = fixture("stop-completed");
    task_input["conversationId"] = json!("88888888-8888-4888-8888-888888888888");
    task_input["transcriptPath"] = json!(task_transcript.to_str().unwrap());
    let task_event =
        &normalize_antigravity(HookEvent::Stop, &task_input, &identity(), 302).unwrap()[0];
    assert!(!task_event.is_subagent);
    assert_eq!(task_event.parent_session_id, None);
}

#[test]
fn antigravity_stop_subagent_flag_upgrades_existing_session_in_store() {
    let mut store = SessionStore::default();
    let (_, pre_input) = fixture("pre-invocation");
    let start = normalize_antigravity(HookEvent::PreInvocation, &pre_input, &identity(), 1)
        .unwrap()
        .remove(0);
    assert!(!start.is_subagent);
    store.apply(&start);

    let (_, mut stop_input) = fixture("stop-completed");
    stop_input["parentConversationId"] = json!("parent-session-from-stop");
    let stop = normalize_antigravity(HookEvent::Stop, &stop_input, &identity(), 2)
        .unwrap()
        .remove(0);
    assert!(stop.is_subagent);
    assert!(store.apply(&stop).should_notify);

    let snapshot = store.snapshot();
    assert_eq!(snapshot.sessions.len(), 1);
    assert!(snapshot.sessions[0].is_subagent);
    assert!(snapshot.sessions[0].is_subagent_session());
    assert_eq!(
        snapshot.sessions[0].parent_session_id.as_deref(),
        Some("parent-session-from-stop")
    );
}

#[test]
fn installer_merges_upgrades_preserves_foreign_hooks_and_blocks_modified_owned_entry() {
    let original = json!({
        "lint-checker": {
            "PostToolUse": [{
                "matcher": "run_command",
                "hooks": [{"type": "command", "command": "./scripts/lint.sh"}]
            }]
        }
    });
    let old_bridge = std::env::temp_dir().join("旧目录/中文 空格/pet-bridge");
    let first =
        plan_antigravity_install(&serde_json::to_vec(&original).unwrap(), &old_bridge).unwrap();
    let second = plan_antigravity_install(&first.after_bytes, &old_bridge).unwrap();
    assert_eq!(first.after_bytes, second.after_bytes);

    let (first_id, ids) = inspect_antigravity_hooks(&first.after_bytes).unwrap();
    let first_id = first_id.expect("应生成安装 ID");
    assert_eq!(ids, first.owned_entry_ids);

    // 路径升级时保留原安装 UUID
    let new_bridge = std::env::temp_dir().join("新目录/pet-bridge");
    let upgraded = plan_antigravity_install(&first.after_bytes, &new_bridge).unwrap();
    let (upgraded_id, _) = inspect_antigravity_hooks(&upgraded.after_bytes).unwrap();
    assert_eq!(upgraded_id.as_deref(), Some(first_id.as_str()));

    // 手动修改自有条目时拒绝覆盖，且撤销时保留改动内容
    let mut edited: Value = serde_json::from_slice(&upgraded.after_bytes).unwrap();
    edited[HOOK_NAME]["Stop"][0]["timeout"] = json!(5);
    let edited_bytes = serde_json::to_vec(&edited).unwrap();
    assert!(inspect_antigravity_hooks(&edited_bytes).is_err());
    assert!(plan_antigravity_install(&edited_bytes, &new_bridge).is_err());
    let keep_edited = plan_antigravity_remove(&edited_bytes, &upgraded).unwrap();
    let after_keep: Value = serde_json::from_slice(&keep_edited.after_bytes).unwrap();
    assert_eq!(after_keep[HOOK_NAME]["Stop"][0]["timeout"], 5);

    // 未改动时按清单精确删除自有键，保留第三方 Hook
    let removed = plan_antigravity_remove(&upgraded.after_bytes, &upgraded).unwrap();
    let after: Value = serde_json::from_slice(&removed.after_bytes).unwrap();
    assert!(after.get(HOOK_NAME).is_none());
    assert_eq!(after["lint-checker"], original["lint-checker"]);
}

#[test]
fn windows_encoded_command_round_trips_through_inspector() {
    let id = "11111111-1111-4111-8111-111111111111";
    let bridge = r"C:\Users\中文 空格\O'Reilly\pet-bridge.exe";
    let config = json!({
        HOOK_NAME: {
            "PreInvocation": [{
                "type": "command",
                "command": windows_command(bridge, "pre-invocation", id).unwrap(),
                "timeout": 1
            }],
            "Stop": [{
                "type": "command",
                "command": windows_command(bridge, "stop", id).unwrap(),
                "timeout": 1
            }]
        }
    });
    let (found_id, entries) =
        inspect_antigravity_hooks(&serde_json::to_vec(&config).unwrap()).unwrap();
    assert_eq!(found_id.as_deref(), Some(id));
    assert_eq!(entries.len(), 1);
}

#[cfg(unix)]
#[test]
fn unix_hook_command_quotes_spaces_and_shell_metacharacters_as_single_argv0() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let binary = dir.path().join("中文 空格 '$` bridge");
    let output = dir.path().join("args");
    std::fs::write(
        &binary,
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$PET_TEST_ARGS\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
    let patch = plan_antigravity_install(b"{}", &binary).unwrap();
    let value: Value = serde_json::from_slice(&patch.after_bytes).unwrap();
    let command = value[HOOK_NAME]["Stop"][0]["command"].as_str().unwrap();
    assert!(
        Command::new("/bin/sh")
            .arg("-c")
            .arg(command)
            .env("PET_TEST_ARGS", &output)
            .status()
            .unwrap()
            .success()
    );
    let args = std::fs::read_to_string(output).unwrap();
    let args: Vec<_> = args.lines().collect();
    assert_eq!(args[0], "antigravity");
    assert_eq!(args[1], "--event");
    assert_eq!(args[2], "stop");
    assert_eq!(args[3], "--installation-id");
    assert_eq!(args.len(), 5);
}

#[test]
fn cli_binary_handles_antigravity_hooks_probe_and_non_blocking_fallback() {
    let dir = tempfile::tempdir().unwrap();
    let probe = dir.path().join("probe");
    let (_, stop_input) = fixture("stop-completed");

    // 正常 Stop 探测：写入脱敏事件并返回 {"decision":"allow"}
    let mut child = Command::new(env!("CARGO_BIN_EXE_pet-bridge"))
        .args([
            "antigravity",
            "--event",
            "stop",
            "--probe-dir",
            probe.to_str().unwrap(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&stop_input).unwrap())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim(),
        "{\"decision\":\"allow\"}"
    );
    assert!(output.stderr.is_empty());
    let files: Vec<_> = std::fs::read_dir(&probe)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
        .collect();
    assert_eq!(files.len(), 1);

    // 异常输入仍保持退出成功与非阻断 stdout，stderr 不泄露原始输入
    let mut bad = Command::new(env!("CARGO_BIN_EXE_pet-bridge"))
        .args([
            "antigravity",
            "--event",
            "stop",
            "--installation-id",
            "11111111-1111-4111-8111-111111111111",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    bad.stdin
        .take()
        .unwrap()
        .write_all(b"not-valid-json-secret-payload")
        .unwrap();
    let bad_out = bad.wait_with_output().unwrap();
    assert!(bad_out.status.success());
    assert_eq!(
        String::from_utf8_lossy(&bad_out.stdout).trim(),
        "{\"decision\":\"allow\"}"
    );
    assert!(
        !String::from_utf8_lossy(&bad_out.stderr).contains("secret-payload"),
        "stderr 不得泄露原始载荷"
    );

    // CLI antigravity-hooks plan-install / apply / plan-remove 完整链路
    let config = dir.path().join("hooks.json");
    let install_plan = dir.path().join("install-plan.json");
    let remove_plan = dir.path().join("remove-plan.json");
    let bridge = Path::new(env!("CARGO_BIN_EXE_pet-bridge"));

    assert!(
        Command::new(bridge)
            .args([
                "antigravity-hooks",
                "plan-install",
                "--config",
                config.to_str().unwrap(),
                "--bridge",
                bridge.to_str().unwrap(),
                "--plan",
                install_plan.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new(bridge)
            .args([
                "antigravity-hooks",
                "apply",
                "--config",
                config.to_str().unwrap(),
                "--plan",
                install_plan.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .success()
    );
    assert!(
        inspect_antigravity_hooks(&std::fs::read(&config).unwrap())
            .unwrap()
            .0
            .is_some()
    );
    assert!(
        Command::new(bridge)
            .args([
                "antigravity-hooks",
                "plan-remove",
                "--config",
                config.to_str().unwrap(),
                "--manifest",
                install_plan.to_str().unwrap(),
                "--plan",
                remove_plan.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .success()
    );
    apply_antigravity_patch(
        &config,
        &serde_json::from_slice(&std::fs::read(&remove_plan).unwrap()).unwrap(),
    )
    .unwrap();
    assert!(
        inspect_antigravity_hooks(&std::fs::read(&config).unwrap())
            .unwrap()
            .0
            .is_none()
    );
}

#[test]
fn antigravity_multi_turn_with_repeated_execution_zero_exits_running_on_quota_limit() {
    use pet_core::SessionStatus;
    let dir = tempfile::tempdir().unwrap();
    let sid = "418e2b3c-f1b9-4f24-b0b3-6be54c50b00a";
    let artifact_dir = dir.path().join(sid);
    let logs_dir = artifact_dir.join(".system_generated/logs");
    std::fs::create_dir_all(&logs_dir).unwrap();
    let transcript = logs_dir.join("transcript.jsonl");

    // 回合 1：USER_INPUT 在 step_index=0，executionNum=0 正常结束
    std::fs::write(
        &transcript,
        format!(
            "{}\n",
            json!({
                "step_index": 0,
                "source": "USER_EXPLICIT",
                "type": "USER_INPUT",
                "status": "DONE",
                "content": "第一轮任务"
            })
        ),
    )
    .unwrap();

    let mut store = SessionStore::default();
    let mut pre1 = fixture("pre-invocation").1;
    pre1["conversationId"] = json!(sid);
    pre1["invocationNum"] = json!(0);
    pre1["artifactDirectoryPath"] = json!(artifact_dir.to_str().unwrap());
    pre1["transcriptPath"] = json!(transcript.to_str().unwrap());
    let start1 = normalize_antigravity(HookEvent::PreInvocation, &pre1, &identity(), 100)
        .unwrap()
        .remove(0);
    assert_eq!(start1.turn_id.as_deref(), Some("step-0"));
    assert_eq!(start1.sequence, Some(0));
    store.apply(&start1);
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Running);

    let mut stop1 = fixture("stop-completed").1;
    stop1["conversationId"] = json!(sid);
    stop1["executionNum"] = json!(0);
    stop1["terminationReason"] = json!("NO_TOOL_CALL");
    stop1["artifactDirectoryPath"] = json!(artifact_dir.to_str().unwrap());
    stop1["transcriptPath"] = json!(transcript.to_str().unwrap());
    let end1 = normalize_antigravity(HookEvent::Stop, &stop1, &identity(), 200)
        .unwrap()
        .remove(0);
    assert_eq!(end1.turn_id.as_deref(), Some("step-0"));
    assert_eq!(end1.sequence, Some(1));
    assert!(store.apply(&end1).should_notify);
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Ended);

    // 回合 2：新 USER_INPUT 在 step_index=52，额度耗尽后 Stop 仍返回 executionNum=0
    std::fs::write(
        &transcript,
        format!(
            "{}\n{}\n",
            json!({"step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE"}),
            json!({"step_index": 52, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE"})
        ),
    )
    .unwrap();

    let start2 = normalize_antigravity(HookEvent::PreInvocation, &pre1, &identity(), 300)
        .unwrap()
        .remove(0);
    assert_eq!(start2.turn_id.as_deref(), Some("step-52"));
    assert_eq!(start2.sequence, Some(52 * 16));
    store.apply(&start2);
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Running);

    let mut stop2 = fixture("stop-failed").1;
    stop2["conversationId"] = json!(sid);
    stop2["executionNum"] = json!(0);
    stop2["terminationReason"] = json!("ERROR");
    stop2["error"] =
        json!("RESOURCE_EXHAUSTED (code 429): Individual quota reached. Secret token sk-12345.");
    stop2["artifactDirectoryPath"] = json!(artifact_dir.to_str().unwrap());
    stop2["transcriptPath"] = json!(transcript.to_str().unwrap());
    let end2 = normalize_antigravity(HookEvent::Stop, &stop2, &identity(), 400)
        .unwrap()
        .remove(0);
    assert_eq!(end2.turn_id.as_deref(), Some("step-52"));
    assert_eq!(
        end2.kind,
        EventKind::TurnEnded {
            outcome: TurnOutcome::Failed
        }
    );
    assert_eq!(end2.summary.as_deref(), Some("额度已达上限"));
    let encoded = serde_json::to_string(&end2).unwrap();
    assert!(!encoded.contains("sk-12345"));
    assert!(store.apply(&end2).should_notify);
    assert_eq!(store.snapshot().sessions[0].status, SessionStatus::Failed);
    assert_eq!(store.snapshot().notifications.len(), 2);
}

#[test]
fn antigravity_quota_termination_reasons_map_to_failed_with_safe_summary() {
    for reason in [
        "MAX_TOKEN_BUDGET_EXCEEDED",
        "EXECUTOR_TERMINATION_REASON_MAX_TOKEN_BUDGET_EXCEEDED",
        "QUOTA_EXCEEDED",
        "RESOURCE_EXHAUSTED",
    ] {
        let (_, mut input) = fixture("stop-failed");
        input["terminationReason"] = json!(reason);
        input.as_object_mut().unwrap().remove("error");
        let events = normalize_antigravity(HookEvent::Stop, &input, &identity(), 100).unwrap();
        assert_eq!(
            events[0].kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed
            },
            "{reason}"
        );
        assert_eq!(
            events[0].summary.as_deref(),
            Some("额度已达上限"),
            "{reason}"
        );
    }
}

#[test]
fn background_stop_and_undelivered_wakeups_keep_the_same_turn_open() {
    let (hook, mut input) = fixture("stop-background-running");
    let normalize = |input: &Value| {
        normalize_antigravity(hook, input, &identity(), 100)
            .unwrap()
            .remove(0)
    };
    let start = normalize(&input);
    assert_eq!(start.kind, EventKind::TurnStarted);
    assert_eq!((start.turn_id, start.sequence), (None, None));

    let dir = tempfile::tempdir().unwrap();
    let system = dir.path().join(".system_generated");
    let queue = system.join("messages/undelivered");
    std::fs::create_dir_all(&queue).unwrap();
    std::fs::create_dir_all(system.join("logs")).unwrap();
    let transcript = system.join("logs/transcript.jsonl");
    std::fs::write(
        &transcript,
        format!(
            "{}\n{}\n",
            json!({"step_index":7,"type":"USER_INPUT","content":"private prompt"}),
            json!({"step_index":8,"type":"PLANNER_RESPONSE","content":"x".repeat(70_000)})
        ),
    )
    .unwrap();
    input["transcriptPath"] = json!(transcript);
    input["terminationReason"] = json!("MODEL_STOP");
    let mut store = SessionStore::default();
    let running = normalize(&input);
    assert_eq!(running.kind, EventKind::TurnStarted);
    assert_eq!(running.turn_id.as_deref(), Some("step-7"));
    assert_eq!(running.sequence, Some(112));
    assert!(!store.apply(&running).should_notify);
    input["fullyIdle"] = json!(true);
    std::fs::write(queue.join("wake.json"), "private message").unwrap();
    let wake = normalize(&input);
    assert_eq!(wake.kind, EventKind::TurnStarted);
    assert!(!serde_json::to_string(&wake).unwrap().contains("private"));
    assert!(!store.apply(&wake).should_notify);
    assert_eq!(
        store.snapshot().sessions[0].status,
        pet_core::SessionStatus::Running
    );
    std::fs::rename(queue.join("wake.json"), queue.join("read.json")).unwrap();
    std::fs::create_dir(queue.join("folder.json")).unwrap();
    std::fs::write(queue.join("partial.tmp"), "").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(queue.join("read.json"), queue.join("link.json")).unwrap();
    assert!(store.apply(&normalize(&input)).should_notify);
    assert_eq!(store.snapshot().notifications.len(), 1);
}

#[test]
fn stop_validates_idle_flag_and_prioritizes_errors_over_normal_reasons() {
    let (hook, mut input) = fixture("stop-background-running");
    input["fullyIdle"] = json!("false");
    assert!(normalize_antigravity(hook, &input, &identity(), 1).is_err());
    input["fullyIdle"] = Value::Null;
    let normalize = |input: &Value| {
        normalize_antigravity(hook, input, &identity(), 100)
            .unwrap()
            .remove(0)
    };
    assert_eq!(
        normalize(&input).kind,
        EventKind::TurnEnded {
            outcome: TurnOutcome::Completed
        }
    );
    input["fullyIdle"] = json!(false);
    for (reason, outcome) in [
        ("USER_CANCELED", TurnOutcome::Interrupted),
        ("MAX_FORCED_INVOCATIONS", TurnOutcome::Unknown),
        ("ERROR", TurnOutcome::Failed),
    ] {
        input["terminationReason"] = json!(reason);
        assert_eq!(normalize(&input).kind, EventKind::TurnEnded { outcome });
    }
    input["error"] = json!("private quota exceeded");
    for reason in ["MODEL_STOP", "NO_TOOL_CALL", "NEW_REASON"] {
        input["terminationReason"] = json!(reason);
        let end = normalize(&input);
        assert_eq!(
            end.kind,
            EventKind::TurnEnded {
                outcome: TurnOutcome::Failed
            }
        );
        assert_eq!(end.summary.as_deref(), Some("额度已达上限"));
        assert!(!serde_json::to_string(&end).unwrap().contains("private"));
    }
    input["terminationReason"] = json!("NO_TOOL_CALL");
    input["error"] = json!({"message":"private error"});
    let end = normalize(&input);
    assert_eq!(
        end.kind,
        EventKind::TurnEnded {
            outcome: TurnOutcome::Failed
        }
    );
    assert!(!serde_json::to_string(&end).unwrap().contains("private"));
}

#[test]
fn antigravity_rejects_path_like_session_ids_and_redacts_cli_errors() {
    let (hook, mut input) = fixture("stop-completed");
    input["conversationId"] = json!("/private/example/session");
    assert!(normalize_antigravity(hook, &input, &identity(), 1).is_err());
    let output = Command::new(env!("CARGO_BIN_EXE_pet-bridge"))
        .args(["antigravity", "--event", "/private/example/invalid-hook"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(!String::from_utf8_lossy(&output.stderr).contains("/private/example"));
}
