//! Codex CLI / 桌面端的 Hook 状态检测与安装、移除。

use super::{
    Action, InstallReport, IntegrationStatus, Level, Locations, caps, failure, read_optional,
};
use crate::commands::Result;
use pet_bridge::hook_install::{
    HookPatch, apply_hook_patch_with_backup, inspect_hook_entries, plan_hook_install,
    plan_hook_remove,
};
use pet_core::Source;
use std::{fs, path::Path};

pub(super) fn codex_evidence(loc: &Locations) -> Result<(Option<String>, usize, bool)> {
    read_optional(&loc.config).and_then(|bytes| {
        let bytes = bytes.unwrap_or_default();
        let (id, mut rows) = inspect_hook_entries(&bytes).map_err(failure)?;
        let complete = if id.is_some() {
            let mut expected = plan_hook_install(&bytes, &loc.bridge)
                .map_err(failure)?
                .owned_entry_ids;
            expected.sort();
            rows.sort();
            rows == expected
        } else {
            false
        };
        Ok((id, rows.len(), complete))
    })
}
pub(super) fn codex_status(
    loc: &Locations,
    [cli, desktop]: [Option<String>; 2],
) -> Vec<IntegrationStatus> {
    let evidence = codex_evidence(loc);
    let (id, count, complete, problem) = match evidence {
        Ok((id, count, complete)) => (id, count, complete, None),
        Err(e) => (None, 0, false, Some(e.message)),
    };
    [("Codex CLI", cli), ("Codex 桌面", desktop)]
        .into_iter()
        .map(|(host, version)| {
            let historical = host == "Codex CLI" && version.as_deref() == Some("0.145.0");
            let start = if cfg!(all(target_os = "macos", target_arch = "aarch64")) && historical {
                Level::Verified
            } else {
                Level::Unverified
            };
            let problem = problem.clone().or_else(|| {
                let mut notes = Vec::new();
                if !loc.config.parent().is_some_and(Path::is_dir) {
                    notes.push("未发现 Codex 配置目录。");
                }
                if version.is_none() {
                    notes.push("未识别宿主版本。");
                }
                if !loc.bridge.is_file() {
                    notes.push("缺少配套 pet-bridge。");
                }
                if count > 0 && !complete {
                    notes.push("配置中只有部分自有条目，请检查后重新安装。");
                }
                if historical && cfg!(all(target_os = "macos", target_arch = "aarch64")) {
                    notes.push("回合开始的验证来自 macOS 27.0.1 arm64 上的隔离 CLI 样本。");
                }
                notes.push("配置由 CLI 和桌面共用，信任须在 Codex 的 Hooks 页面确认。");
                Some(notes.join(""))
            });
            IntegrationStatus {
                source: Source::Codex,
                host,
                installation_id: id.clone(),
                installed: complete,
                target: loc.config.clone(),
                problem,
                capabilities: caps(&[
                    ("回合开始", start),
                    ("回合结束", Level::Unverified),
                    (
                        "根回合中断",
                        if historical {
                            Level::Unsupported
                        } else {
                            Level::Unverified
                        },
                    ),
                    ("子代理开始与结束", Level::Unverified),
                    ("精确审批、提问与解除", Level::Unsupported),
                    ("精确会话跳转", Level::Unverified),
                ]),
                version,
            }
        })
        .collect()
}
pub(super) fn codex_apply(loc: &Locations, action: Action) -> Result<InstallReport> {
    let bytes = read_optional(&loc.config)?.unwrap_or_default();
    let (_id, owned) = inspect_hook_entries(&bytes).map_err(failure)?;
    let patch = match action {
        Action::Install => {
            if !loc.bridge.is_file() {
                return Err(failure("缺少配套 pet-bridge，请修复桌宠安装"));
            }
            plan_hook_install(&bytes, &loc.bridge).map_err(failure)?
        }
        Action::Remove => {
            if owned.is_empty() {
                return Ok(InstallReport::default());
            }
            // 仅撤销安装清单和当前精确自有条目的交集，保护第三方修改。
            let parent = loc
                .config
                .parent()
                .ok_or_else(|| failure("配置路径无父目录"))?;
            let mut verified = Vec::new();
            for entry in fs::read_dir(parent).map_err(failure)? {
                let entry = entry.map_err(failure)?;
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if !name.starts_with(".hooks.json.pet-bridge.")
                    || !name.ends_with(".manifest.json")
                    || !entry.file_type().map_err(failure)?.is_file()
                {
                    continue;
                }
                let Some(data) = read_optional(&entry.path())? else {
                    continue;
                };
                if let Ok(receipt) = serde_json::from_slice::<HookPatch>(&data) {
                    for hash in receipt.owned_entry_ids {
                        if owned.contains(&hash) && !verified.contains(&hash) {
                            verified.push(hash);
                        }
                    }
                }
            }
            if verified.len() != owned.len() {
                return Err(failure("自有配置缺少对应安装清单，请检查备份与来源设置"));
            }
            let receipt = HookPatch {
                before_hash: String::new(),
                after_bytes: vec![],
                owned_entry_ids: verified,
            };
            plan_hook_remove(&bytes, &receipt).map_err(failure)?
        }
    };
    let backup = apply_hook_patch_with_backup(&loc.config, &patch).map_err(failure)?;
    Ok(InstallReport {
        changed: backup.is_some(),
        backup_path: backup,
        owned_entry_ids: patch.owned_entry_ids,
        warnings: if matches!(action, Action::Install) {
            vec!["请在 Codex 的 Hooks 页面审阅并信任自有条目。".into()]
        } else {
            Vec::new()
        },
        ..Default::default()
    })
}
