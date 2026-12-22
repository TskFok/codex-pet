//! Antigravity Hook 的状态检测与安装、移除。

use super::{
    Action, InstallReport, IntegrationStatus, Level, Locations, caps, failure, read_optional,
    verified_receipt,
};
use crate::commands::Result;
use pet_bridge::antigravity_install::{
    apply_antigravity_patch_with_backup, inspect_antigravity_hooks, plan_antigravity_install,
    plan_antigravity_remove,
};
use pet_core::Source;
use std::{fs, io, path::Path};

pub(super) fn antigravity_evidence(loc: &Locations) -> Result<(Option<String>, usize, bool)> {
    read_optional(&loc.antigravity_config).and_then(|bytes| {
        let bytes = bytes.unwrap_or_default();
        let (id, mut rows) = inspect_antigravity_hooks(&bytes).map_err(failure)?;
        let complete = if id.is_some() {
            let mut expected = plan_antigravity_install(&bytes, &loc.bridge)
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
pub(super) fn antigravity_status(loc: &Locations, version: Option<String>) -> IntegrationStatus {
    let (id, count, complete, problem) = match antigravity_evidence(loc) {
        Ok((id, count, complete)) => (id, count, complete, None),
        Err(e) => (None, 0, false, Some(e.message)),
    };
    let problem = problem.or_else(|| {
        let mut notes = Vec::new();
        if !loc.antigravity_config.parent().is_some_and(Path::is_dir) {
            notes.push("尚未发现 Antigravity 全局配置目录，安装时将自动创建。");
        }
        if version.is_none() {
            notes.push("未识别到 Antigravity / Gemini 宿主或 agy CLI 版本。");
        }
        if !loc.bridge.is_file() {
            notes.push("缺少配套 pet-bridge。");
        }
        if count > 0 && !complete {
            notes.push("配置中只有部分或旧路径自有条目，请检查后重新安装。");
        }
        notes.push("配置由 Gemini 桌面端 Antigravity、Antigravity 2.0、IDE 与 CLI 共用，仅订阅 PreInvocation 与 Stop。");
        Some(notes.join(""))
    });
    IntegrationStatus {
        source: Source::Antigravity,
        host: "Antigravity（桌面 / IDE / CLI）",
        installation_id: id,
        installed: complete,
        target: loc.antigravity_config.clone(),
        problem,
        capabilities: caps(&[
            ("回合开始", Level::Unverified),
            ("回合结束 / 中断 / 失败", Level::Unverified),
            ("项目工作区识别", Level::Unverified),
            ("精确审批、提问与解除", Level::Unsupported),
            ("精确会话跳转（支持打开应用与复制 ID）", Level::Unsupported),
        ]),
        version,
    }
}
pub(super) fn antigravity_apply(loc: &Locations, action: Action) -> Result<InstallReport> {
    let bytes = read_optional(&loc.antigravity_config)?.unwrap_or_default();
    let (_id, owned) = inspect_antigravity_hooks(&bytes).map_err(failure)?;
    let patch = match action {
        Action::Install => {
            if !loc.bridge.is_file() {
                return Err(failure("缺少配套 pet-bridge，请修复桌宠安装"));
            }
            if let Some(parent) = loc.antigravity_config.parent() {
                match fs::symlink_metadata(parent) {
                    Ok(meta) => {
                        if meta.file_type().is_symlink() || !meta.is_dir() {
                            return Err(failure("Antigravity 配置目录无效"));
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {
                        fs::create_dir_all(parent).map_err(failure)?;
                    }
                    Err(e) => return Err(failure(e)),
                }
            }
            plan_antigravity_install(&bytes, &loc.bridge).map_err(failure)?
        }
        Action::Remove => {
            if owned.is_empty() {
                return Ok(InstallReport::default());
            }
            let receipt = verified_receipt(&loc.antigravity_config, &owned)?;
            plan_antigravity_remove(&bytes, &receipt).map_err(failure)?
        }
    };
    let backup =
        apply_antigravity_patch_with_backup(&loc.antigravity_config, &patch).map_err(failure)?;
    Ok(InstallReport {
        changed: backup.is_some(),
        backup_path: backup,
        owned_entry_ids: patch.owned_entry_ids,
        warnings: if matches!(action, Action::Install) {
            vec!["已写入 Antigravity 全局 Hooks 配置，将在新会话中自动生效。".into()]
        } else {
            Vec::new()
        },
        ..Default::default()
    })
}
