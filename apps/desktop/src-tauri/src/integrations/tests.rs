use super::{
    harness_profiles::{WEB_APP_BUNDLE, installation_id},
    *,
};
use pet_core::paths;
use serde_json::json;
use std::net::{Ipv4Addr, TcpListener};

fn locations(tmp: &tempfile::TempDir) -> Locations {
    let root = tmp.path().canonicalize().unwrap();
    let config = root.join("codex/hooks.json");
    fs::create_dir(config.parent().unwrap()).unwrap();
    let antigravity_config = root.join("gemini/config/hooks.json");
    let claude_config = root.join("claude/settings.json");
    let bridge = root.join("真实路径 pet-bridge");
    fs::write(&bridge, b"test").unwrap();
    let dsh_home = root.join("dsh");
    Locations {
        paths: AppPaths::under(&root.join("app")),
        config,
        antigravity_config,
        claude_config,
        bridge,
        profiles_dir: dsh_home.join("profiles"),
        dsh_home,
        template: root.join("template"),
    }
}
#[test]
fn codex_counts_distinct_current_entries_and_keeps_foreign_hooks_on_remove() {
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    let foreign = json!({"hooks":[{"command":"user command","type":"command"}]});
    fs::write(
        &loc.config,
        serde_json::to_vec(&json!({"hooks":{"Stop":[foreign]}})).unwrap(),
    )
    .unwrap();
    let report = codex_apply(&loc, Action::Install).unwrap();
    assert!(report.changed && report.backup_path.unwrap().is_file());
    assert_eq!(report.owned_entry_ids.len(), 5);
    assert!(!codex_apply(&loc, Action::Install).unwrap().changed);
    let original = fs::read(&loc.config).unwrap();
    let mut edited: Value = serde_json::from_slice(&original).unwrap();
    edited["hooks"]["Interrupt"] = json!([]);
    let duplicate = edited["hooks"]["Stop"][1].clone();
    edited["hooks"]["Stop"]
        .as_array_mut()
        .unwrap()
        .push(duplicate);
    fs::write(&loc.config, serde_json::to_vec(&edited).unwrap()).unwrap();
    assert!(
        !codex_status(&loc, [None, None])
            .iter()
            .any(|host| host.installed)
    );
    fs::write(&loc.config, original).unwrap();
    let r = codex_apply(&loc, Action::Remove).unwrap();
    assert!(r.changed);
    let config = read_json(&loc.config).unwrap().unwrap();
    assert_eq!(config["hooks"]["Stop"], json!([foreign]));
}
#[test]
fn plain_harness_has_no_verified_install_and_does_not_issue_new_identity() {
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    let desktop_profile = loc.profiles_dir.join("desktop");
    fs::create_dir_all(&desktop_profile).unwrap();
    let original = serde_json::to_vec(&json!({"dependencies":{PACKAGE:"file:plain-old"}})).unwrap();
    fs::write(desktop_profile.join("package.json"), &original).unwrap();
    fs::create_dir_all(loc.template.join("dist")).unwrap();
    fs::write(loc.template.join("dist/index.js"), "").unwrap();
    assert!(!harness_status(&loc).unwrap().installed);
    assert!(harness_apply(&loc, Action::Install).is_err());
    assert!(
        !loc.paths
            .root
            .join("integrations/harness/installation-id")
            .exists()
    );
    let saved = loc.paths.root.join("integrations/harness/installation-id");
    fs::write(&saved, "12345678-1234-4234-8234-123456789012").unwrap();
    let error = harness_apply(&loc, Action::Install)
        .err()
        .expect("旧 plain 依赖身份不可确认");
    assert!(
        error.message.contains("现有同名依赖的安装 ID 未确认"),
        "{}",
        error.message
    );
    assert_eq!(
        fs::read_to_string(saved).unwrap(),
        "12345678-1234-4234-8234-123456789012"
    );
    assert_eq!(
        fs::read(desktop_profile.join("package.json")).unwrap(),
        original
    );
}
fn harness_bundle_fixture_in(
    loc: &Locations,
    profile_name: &str,
    id: &str,
    layers: &[&str],
) -> Value {
    let profile = loc.profiles_dir.join(profile_name);
    let host_bundle = profile.join("node_modules").join(PACKAGE);
    fs::create_dir_all(&host_bundle).unwrap();
    let manifest = json!({"name":PACKAGE,"dsh":{"bundle":{"patch":"./cordis.patch.json"}}});
    let row = json!([{"insert":[{"name":PACKAGE,"id":"desktop-pet-notify","config":{"installationId":id,"bridgePath":loc.bridge}}]}]);
    fs::write(host_bundle.join("package.json"), manifest.to_string()).unwrap();
    fs::write(host_bundle.join("cordis.patch.json"), row.to_string()).unwrap();
    fs::write(
        profile.join("package.json"),
        json!({"dependencies":{PACKAGE:"file:bundle"},"dsh":{"profile":{"bundles":layers}}})
            .to_string(),
    )
    .unwrap();
    fs::create_dir_all(loc.template.join("dist")).unwrap();
    for name in ["README.md", "compatibility.json", "dist/index.js"] {
        fs::write(loc.template.join(name), "").unwrap();
    }
    fs::write(loc.template.join("package.json"), manifest.to_string()).unwrap();
    fs::write(loc.template.join("cordis.patch.json"), row.to_string()).unwrap();
    row
}

fn harness_bundle_fixture(loc: &Locations, id: &str, layers: &[&str]) -> Value {
    harness_bundle_fixture_in(loc, "desktop", id, layers)
}

#[test]
fn unselected_replacement_bundle_cannot_supply_the_host_identity() {
    let bundle_id = "12345678-1234-4234-8234-123456789012";
    for cached in [None, Some("abcdef12-1234-4234-8234-123456789012")] {
        let temp = tempfile::tempdir().unwrap();
        let loc = locations(&temp);
        harness_bundle_fixture(&loc, bundle_id, &["base", "web"]);
        let root = loc.paths.root.join("integrations/harness");
        paths::prepare_directory(&root).unwrap();
        let identity = root.join("installation-id");
        if let Some(previous) = cached {
            fs::write(&identity, previous).unwrap();
        }
        let error = harness_apply(&loc, Action::Install)
            .err()
            .expect("未选择替换包的 profile 必须先核对原安装 ID");
        assert!(
            error.message.contains("现有同名依赖的安装 ID 未确认"),
            "{}",
            error.message
        );
        let status = harness_status(&loc).unwrap();
        assert!(!status.installed);
        assert!(status.installation_id.is_none());
        assert_eq!(
            read_optional(&identity).unwrap().as_deref(),
            cached.map(str::as_bytes)
        );
        assert_eq!(
            fs::read_dir(&root).unwrap().count(),
            usize::from(cached.is_some())
        );
    }
}

#[test]
fn matching_registered_bundle_retains_identity_on_upgrade() {
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    let id = "12345678-1234-4234-8234-123456789012";
    let row = harness_bundle_fixture(&loc, id, &[PACKAGE]);
    let host_bundle = loc.profiles_dir.join("desktop/node_modules").join(PACKAGE);
    let root = loc.paths.root.join("integrations/harness");
    paths::prepare_directory(&root).unwrap();
    fs::write(root.join("installation-id"), id).unwrap();
    assert!(harness_status(&loc).unwrap().installed);
    let generated = harness_apply(&loc, Action::Install)
        .unwrap()
        .bundle_path
        .unwrap();
    let patch = read_json(&generated.join("cordis.patch.json"))
        .unwrap()
        .unwrap();
    assert_eq!(installation_id(&patch).as_deref(), Some(id));
    assert_eq!(
        read_json(&host_bundle.join("cordis.patch.json"))
            .unwrap()
            .unwrap(),
        row
    );
}

#[test]
fn selected_bundle_with_missing_bridge_warns_in_status() {
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    let id = "12345678-1234-4234-8234-123456789012";
    harness_bundle_fixture(&loc, id, &[PACKAGE]);
    fs::remove_file(&loc.bridge).unwrap();
    let status = harness_status(&loc).unwrap();
    assert!(status.installed);
    assert_eq!(status.installation_id.as_deref(), Some(id));
    assert!(
        status
            .problem
            .as_deref()
            .is_some_and(|text| text.contains("bridgePath 在磁盘上不存在"))
    );
}

#[test]
fn web_profile_is_recognized_for_status_upgrade_and_navigation() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    let id = "fa6a6b01-aa37-4670-bfa7-7a6268e65289";
    harness_bundle_fixture_in(
        &loc,
        "web",
        id,
        &["@deepseek-ai/dsh-base", WEB_APP_BUNDLE, PACKAGE],
    );
    // 共享 profiles/node_modules 中的 SDK 版本和目录忽略逻辑
    let hoisted_sdk = loc
        .profiles_dir
        .join("node_modules/@deepseek-ai/dsh-session");
    fs::create_dir_all(&hoisted_sdk).unwrap();
    fs::write(
        hoisted_sdk.join("package.json"),
        json!({"name": "@deepseek-ai/dsh-session", "version": "0.2.3-alpha.2"}).to_string(),
    )
    .unwrap();
    fs::write(
        loc.profiles_dir.join("web/cordis.patch.yml"),
        format!("- id: webserver\n  config:\n    port: {port}\n"),
    )
    .unwrap();
    let client_js = loc
        .profiles_dir
        .join("web/node_modules")
        .join(PACKAGE)
        .join("dist/client.js");
    fs::create_dir_all(client_js.parent().unwrap()).unwrap();
    fs::write(&client_js, "const h = '#codex-pet-session=';").unwrap();

    let status = harness_status(&loc).unwrap();
    assert!(status.installed);
    assert_eq!(status.installation_id.as_deref(), Some(id));
    assert_eq!(status.version.as_deref(), Some("0.2.3-alpha.2"));
    assert_eq!(status.target, loc.profiles_dir.join("web"));

    let target = navigation_target_for_locations(&loc, Source::Deepseek, id)
        .unwrap()
        .expect("web profile 应通过安装身份校验");
    match target {
        navigation::Target::Web {
            source,
            installation_id,
            target,
        } => {
            assert_eq!(source, Source::Deepseek);
            assert_eq!(installation_id, id);
            let web = target.expect("监听中的本地 Web 入口应可用");
            assert_eq!(web.origin, format!("http://127.0.0.1:{port}"));
            assert!(web.supports_session);
        }
        navigation::Target::Desktop(_) => panic!("应优先返回运行中的本地 Web 入口"),
    }

    assert!(
        navigation_target_for_locations(
            &loc,
            Source::Deepseek,
            "11111111-1111-4111-8111-111111111111"
        )
        .unwrap()
        .is_none()
    );
    drop(listener);
}

#[test]
fn conflicting_installation_ids_across_profiles_are_rejected_on_apply() {
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    harness_bundle_fixture_in(
        &loc,
        "desktop",
        "11111111-1111-4111-8111-111111111111",
        &[PACKAGE],
    );
    harness_bundle_fixture_in(
        &loc,
        "web",
        "22222222-2222-4222-8222-222222222222",
        &[WEB_APP_BUNDLE, PACKAGE],
    );
    let err = harness_apply(&loc, Action::Install)
        .err()
        .expect("不同 profile 的冲突安装 ID 不能静默覆写");
    assert!(err.message.contains("安装 ID 冲突"), "{}", err.message);
}

#[test]
fn antigravity_install_preserves_foreign_hooks_registers_identity_and_removes_cleanly() {
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    fs::create_dir_all(loc.antigravity_config.parent().unwrap()).unwrap();
    let foreign = json!({
        "lint-checker": {
            "PostToolUse": [{"matcher": "run_command", "hooks": [{"type": "command", "command": "./lint.sh"}]}]
        }
    });
    fs::write(
        &loc.antigravity_config,
        serde_json::to_vec(&foreign).unwrap(),
    )
    .unwrap();

    let status_before = antigravity_status(&loc, Some("0.5.0".into()));
    assert!(!status_before.installed);
    assert_eq!(status_before.version.as_deref(), Some("0.5.0"));

    let report = antigravity_apply(&loc, Action::Install).unwrap();
    assert!(report.changed && report.backup_path.unwrap().is_file());
    assert_eq!(report.owned_entry_ids.len(), 1);
    assert!(!antigravity_apply(&loc, Action::Install).unwrap().changed);

    let status_after = antigravity_status(&loc, None);
    assert!(status_after.installed);
    let id = status_after.installation_id.expect("应生成安装 ID");
    assert!(
        navigation_target_for_locations(&loc, Source::Antigravity, &id)
            .unwrap()
            .is_some()
    );
    assert!(
        navigation_target_for_locations(
            &loc,
            Source::Antigravity,
            "11111111-1111-4111-8111-111111111111"
        )
        .unwrap()
        .is_none()
    );

    let removed = antigravity_apply(&loc, Action::Remove).unwrap();
    assert!(removed.changed);
    let final_config = read_json(&loc.antigravity_config).unwrap().unwrap();
    assert_eq!(final_config, foreign);
    assert!(!antigravity_status(&loc, None).installed);
}
#[test]
fn claude_code_install_keeps_other_settings_registers_identity_and_removes_cleanly() {
    let temp = tempfile::tempdir().unwrap();
    let loc = locations(&temp);
    fs::create_dir_all(loc.claude_config.parent().unwrap()).unwrap();
    let foreign = json!({"type": "command", "command": "echo 第三方"});
    fs::write(
        &loc.claude_config,
        serde_json::to_vec(&json!({
            "model": "opus",
            "permissions": {"allow": ["Bash(ls)"]},
            "hooks": {"Stop": [{"hooks": [foreign.clone()]}]}
        }))
        .unwrap(),
    )
    .unwrap();
    assert!(!claude_code_status(&loc, Some("2.1.0".into())).installed);
    let report = claude_code_apply(&loc, Action::Install).unwrap();
    assert!(report.changed);
    assert!(!claude_code_apply(&loc, Action::Install).unwrap().changed);
    let status = claude_code_status(&loc, None);
    assert!(status.installed);
    let id = status.installation_id.clone().unwrap();
    assert!(matches!(
        navigation_target_for_locations(&loc, Source::ClaudeCode, &id).unwrap(),
        Some(navigation::Target::Desktop(Registration {
            source: Source::ClaudeCode,
            ..
        }))
    ));
    let installed = read_json(&loc.claude_config).unwrap().unwrap();
    assert_eq!(installed["model"], "opus");
    assert_eq!(installed["hooks"]["Stop"].as_array().unwrap().len(), 2);
    assert!(claude_code_apply(&loc, Action::Remove).unwrap().changed);
    let removed = read_json(&loc.claude_config).unwrap().unwrap();
    assert_eq!(
        removed,
        json!({
            "model": "opus",
            "permissions": {"allow": ["Bash(ls)"]},
            "hooks": {"Stop": [{"hooks": [foreign]}]}
        })
    );
    assert!(!claude_code_status(&loc, None).installed);
}
