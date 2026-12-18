//! Claude Code 用户设置（`settings.json`）中的桌宠 Hook 安装计划。
//!
//! 只增删本适配器自有的匹配组，完整保留设置文件中的其他键与第三方 Hook。
use crate::{
    claude_code::HOOK_EVENTS,
    hook_install::{HookPatch, InstallError, apply_patch_with_validator},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const SUBCOMMAND: &str = " claude-code --installation-id ";

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn entry_id(event: &str, value: &Value) -> String {
    hash(&serde_json::to_vec(&("claude-code", event, value)).expect("JSON 值可序列化"))
}

fn parse(existing: &[u8]) -> Result<Value, InstallError> {
    let mut root: Value = if existing.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(existing).map_err(|_| "Claude Code 设置不是有效 JSON")?
    };
    let object = root.as_object_mut().ok_or("Claude Code 设置必须为对象")?;
    let hooks = object
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object()
        .ok_or("hooks 必须为对象")?;
    for groups in hooks.values() {
        if !groups.is_array() {
            return Err("Hook 事件必须为数组".into());
        }
    }
    Ok(root)
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

/// Claude Code 在 macOS 上用 sh、在 Windows 上用 Git Bash 执行命令，单引号路径两端通用。
pub fn command(bridge: &str, installation_id: &str) -> Result<String, InstallError> {
    uuid::Uuid::parse_str(installation_id).map_err(|_| "安装 ID 必须为 UUID")?;
    if bridge.contains(['\0', '\r', '\n']) {
        return Err("桥接路径包含控制字符".into());
    }
    Ok(format!(
        "{}{SUBCOMMAND}{installation_id}",
        shell_quote(bridge)
    ))
}

fn group(event: &str, bridge: &str, installation_id: &str) -> Result<Value, InstallError> {
    let matcher = HOOK_EVENTS
        .iter()
        .find(|(name, _)| *name == event)
        .and_then(|(_, matcher)| *matcher);
    let handler = json!({
        "type": "command",
        "command": command(bridge, installation_id)?,
        "timeout": 1
    });
    Ok(match matcher {
        Some(matcher) => json!({ "matcher": matcher, "hooks": [handler] }),
        None => json!({ "hooks": [handler] }),
    })
}

fn parse_command(command: &str) -> Option<(String, String)> {
    let (quoted, id) = command.rsplit_once(SUBCOMMAND)?;
    uuid::Uuid::parse_str(id).ok()?;
    let bridge = quoted
        .strip_prefix('\'')
        .and_then(|value| value.strip_suffix('\''))?
        .replace("'\"'\"'", "'");
    if quoted != shell_quote(&bridge) {
        return None;
    }
    Some((bridge, id.to_owned()))
}

fn owns(group: &Value) -> bool {
    group["hooks"].as_array().is_some_and(|handlers| {
        handlers.iter().any(|handler| {
            handler["command"]
                .as_str()
                .is_some_and(|command| command.contains(SUBCOMMAND))
        })
    })
}

fn recognized_entries(
    hooks: &serde_json::Map<String, Value>,
) -> Result<(Option<String>, Vec<String>), InstallError> {
    let mut installation_id: Option<String> = None;
    let mut entries = Vec::new();
    for (event, groups) in hooks {
        for old in groups.as_array().expect("已验证数组") {
            if !owns(old) {
                continue;
            }
            let modified = || "自有 Claude Code Hook 内容已修改，请先检查配置".to_owned();
            if !HOOK_EVENTS.iter().any(|(name, _)| name == event) {
                return Err(modified());
            }
            let command = old["hooks"][0]["command"].as_str().ok_or_else(modified)?;
            let (bridge, id) = parse_command(command).ok_or_else(modified)?;
            if !Path::new(&bridge).is_absolute()
                || *old != group(event, &bridge, &id)?
                || installation_id
                    .as_ref()
                    .is_some_and(|previous| *previous != id)
            {
                return Err(modified());
            }
            entries.push(entry_id(event, old));
            installation_id = Some(id);
        }
    }
    Ok((installation_id, entries))
}

/// 识别完整匹配的自有条目，返回安装 ID 与条目哈希。
pub fn inspect_claude_code_hooks(
    existing: &[u8],
) -> Result<(Option<String>, Vec<String>), InstallError> {
    let root = parse(existing)?;
    recognized_entries(root["hooks"].as_object().expect("已验证对象"))
}

pub fn plan_claude_code_install(existing: &[u8], bridge: &Path) -> Result<HookPatch, InstallError> {
    if !bridge.is_absolute() {
        return Err("桥接程序必须使用绝对路径".into());
    }
    let bridge = bridge.to_str().ok_or("桥接路径不是有效 Unicode")?;
    if bridge.contains(['\0', '\r', '\n']) {
        return Err("桥接路径包含控制字符".into());
    }
    let mut root = parse(existing)?;
    let hooks = root["hooks"].as_object_mut().expect("已验证对象");
    let (installation_id, previous) = recognized_entries(hooks)?;
    let id = installation_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    for (event, groups) in hooks.iter_mut() {
        groups
            .as_array_mut()
            .expect("已验证数组")
            .retain(|old| !previous.contains(&entry_id(event, old)));
    }
    let mut owned_entry_ids = Vec::new();
    for (event, _) in HOOK_EVENTS {
        let owned = group(event, bridge, &id)?;
        owned_entry_ids.push(entry_id(event, &owned));
        hooks
            .entry(event)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .expect("已验证数组")
            .push(owned);
    }
    Ok(HookPatch {
        before_hash: hash(existing),
        after_bytes: serde_json::to_vec_pretty(&root).map_err(|_| "配置序列化失败")?,
        owned_entry_ids,
    })
}

pub fn plan_claude_code_remove(
    existing: &[u8],
    installed: &HookPatch,
) -> Result<HookPatch, InstallError> {
    let mut root = parse(existing)?;
    let hooks = root["hooks"].as_object_mut().expect("已验证对象");
    // 仅删除内容哈希仍与安装清单一致的自有条目；清空后的事件数组一并移除。
    hooks.retain(|event, groups| {
        let list = groups.as_array_mut().expect("已验证数组");
        let before = list.len();
        list.retain(|value| !installed.owned_entry_ids.contains(&entry_id(event, value)));
        !(list.is_empty() && before > 0)
    });
    if hooks.is_empty() {
        root.as_object_mut().expect("已验证对象").remove("hooks");
    }
    Ok(HookPatch {
        before_hash: hash(existing),
        after_bytes: serde_json::to_vec_pretty(&root).map_err(|_| "配置序列化失败")?,
        owned_entry_ids: Vec::new(),
    })
}

pub fn apply_claude_code_patch(path: &Path, patch: &HookPatch) -> Result<(), InstallError> {
    apply_claude_code_patch_with_backup(path, patch).map(|_| ())
}

pub fn apply_claude_code_patch_with_backup(
    path: &Path,
    patch: &HookPatch,
) -> Result<Option<PathBuf>, InstallError> {
    apply_patch_with_validator(path, patch, |bytes| parse(bytes).map(|_| ()))
}
