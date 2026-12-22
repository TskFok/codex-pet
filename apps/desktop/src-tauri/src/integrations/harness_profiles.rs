//! DeepSeek Harness（dsh）各 profile 的插件包注册、身份校验、状态与安装。

use super::{
    Action, InstallReport, IntegrationStatus, Level, Locations, PACKAGE, caps, failure, read_json,
    read_optional,
};
use crate::commands::Result;
use pet_core::{Source, paths};
use serde_json::Value;
use std::{
    fs, io,
    path::{Path, PathBuf},
};

fn installation_entry(row: &Value) -> Option<&Value> {
    row.get(0)?
        .get("insert")?
        .as_array()?
        .iter()
        .find(|r| r["id"] == "desktop-pet-notify" && r["name"] == PACKAGE)
}
pub(super) fn installation_id(row: &Value) -> Option<String> {
    installation_entry(row)?
        .get("config")?
        .get("installationId")?
        .as_str()
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
        .map(|id| id.to_string())
}
pub(super) const WEB_APP_BUNDLE: &str = "@deepseek-ai/dsh-web-app";

pub(super) struct HarnessProfile {
    pub(super) name: String,
    pub(super) dir: PathBuf,
    pub(super) installation_id: Option<String>,
    bridge_path: Option<PathBuf>,
    pub(super) package_dir: PathBuf,
    manifest: Value,
    pub(super) has_web_app: bool,
    has_package_dep: bool,
}

fn harness_profile_dirs(profiles_dir: &Path) -> Result<Vec<PathBuf>> {
    let mut dirs = Vec::new();
    for preferred in ["desktop", "web"] {
        let candidate = profiles_dir.join(preferred);
        if candidate.is_dir() {
            dirs.push(candidate);
        }
    }
    let entries = match fs::read_dir(profiles_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(dirs),
        Err(e) => return Err(failure(e)),
    };
    let mut extras = Vec::new();
    for entry in entries {
        let entry = entry.map_err(failure)?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if matches!(name.as_str(), "desktop" | "web" | "node_modules") || name.starts_with('.') {
            continue;
        }
        extras.push((name, path));
    }
    extras.sort_by(|a, b| a.0.cmp(&b.0));
    dirs.extend(extras.into_iter().map(|(_, path)| path));
    Ok(dirs)
}

fn inspect_harness_profile(dir: &Path) -> Result<HarnessProfile> {
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("desktop")
        .to_owned();
    let manifest = read_json(&dir.join("package.json"))?.unwrap_or(Value::Null);
    let bundles = manifest
        .pointer("/dsh/profile/bundles")
        .and_then(Value::as_array);
    let selected = bundles.is_some_and(|layers| layers.iter().any(|v| v == PACKAGE));
    let has_web_app = bundles.is_some_and(|layers| layers.iter().any(|v| v == WEB_APP_BUNDLE));
    let has_package_dep = !manifest.is_null() && manifest["dependencies"].get(PACKAGE).is_some();
    let package_dir = dir.join("node_modules").join(PACKAGE);
    let metadata = read_json(&package_dir.join("package.json"))?.unwrap_or(Value::Null);
    let (installation_id, bridge_path) = if selected
        && metadata["name"] == PACKAGE
        && metadata
            .pointer("/dsh/bundle/patch")
            .and_then(Value::as_str)
            == Some("./cordis.patch.json")
    {
        match read_json(&package_dir.join("cordis.patch.json"))? {
            Some(row) => {
                let id = installation_id(&row);
                let bridge = installation_entry(&row)
                    .and_then(|entry| entry["config"]["bridgePath"].as_str())
                    .map(PathBuf::from);
                (id, bridge)
            }
            None => (None, None),
        }
    } else {
        (None, None)
    };
    Ok(HarnessProfile {
        name,
        dir: dir.to_path_buf(),
        installation_id,
        bridge_path,
        package_dir,
        manifest,
        has_web_app,
        has_package_dep,
    })
}

pub(super) fn harness_registrations(loc: &Locations) -> Result<Vec<HarnessProfile>> {
    harness_profile_dirs(&loc.profiles_dir)?
        .into_iter()
        .map(|dir| inspect_harness_profile(&dir))
        .collect()
}

fn harness_primary_profile(loc: &Locations) -> Result<HarnessProfile> {
    let profiles = harness_registrations(loc)?;
    let chosen = profiles
        .iter()
        .position(|p| p.installation_id.is_some())
        .or_else(|| profiles.iter().position(|p| p.has_package_dep))
        .or_else(|| profiles.iter().position(|p| !p.manifest.is_null()));
    if let Some(index) = chosen {
        return Ok(profiles.into_iter().nth(index).unwrap());
    }
    let dir = loc.profiles_dir.join("desktop");
    Ok(HarnessProfile {
        name: "desktop".into(),
        package_dir: dir.join("node_modules").join(PACKAGE),
        dir,
        installation_id: None,
        bridge_path: None,
        manifest: Value::Null,
        has_web_app: false,
        has_package_dep: false,
    })
}

fn harness_sdk_version(loc: &Locations, profile_dir: &Path) -> Result<Option<String>> {
    for root in [profile_dir, &loc.profiles_dir] {
        for pkg in [
            "node_modules/@deepseek-ai/dsh-session/package.json",
            "node_modules/@deepseek-ai/dsh-session-store/package.json",
            "node_modules/@deepseek-ai/dsh-app-boot/package.json",
        ] {
            let version =
                read_json(&root.join(pkg))?.and_then(|v| v["version"].as_str().map(str::to_owned));
            if version.is_some() {
                return Ok(version);
            }
        }
    }
    Ok(None)
}

pub(super) fn harness_status(loc: &Locations) -> Result<IntegrationStatus> {
    let profile = harness_primary_profile(loc)?;
    // 这里能证实 profile 中选中的真实配置包；运行期启用和 Fiber 状态须在宿主检查。
    let installed = profile.installation_id.is_some();
    let bridge_missing = installed
        && !profile
            .bridge_path
            .as_deref()
            .is_some_and(|path| path.is_absolute() && path.is_file());
    let label = if profile.name == "desktop" {
        "桌面 profile".to_owned()
    } else {
        format!("{} profile", profile.name)
    };
    let hint = if installed && bridge_missing {
        format!(
            "已在 {label} 选择配置包，但其中配置的 bridgePath 在磁盘上不存在，请重新生成并在宿主更新。"
        )
    } else if installed {
        format!("已在 {label} 选择配置包。运行状态请在宿主插件页核对。")
    } else if profile.has_package_dep {
        "同名依赖已存在但未确认有效配置层。迁移旧 plain 库前，请在宿主插件页保留安装 ID 并移除自有旧层。"
            .into()
    } else if profile.manifest.is_null() {
        "未发现 Harness profile。".into()
    } else {
        "请在宿主插件页安装并启用配置包。".into()
    };
    let sdk_version = harness_sdk_version(loc, &profile.dir)?;
    let sdk_verified = matches!(sdk_version.as_deref(), Some("0.2.2-rc.1" | "0.3.0-rc.2"))
        && cfg!(all(target_os = "macos", target_arch = "aarch64"));
    let sdk = if sdk_verified {
        Level::Verified
    } else {
        Level::Unverified
    };
    Ok(IntegrationStatus {
        source: Source::Deepseek,
        host: "DeepSeek Harness · 会话 SDK",
        installation_id: profile.installation_id,
        version: sdk_version,
        installed,
        target: profile.dir,
        capabilities: caps(&[
            ("SDK 连续观察审批与精确解除", sdk),
            ("SDK 连续观察提问与精确解除", sdk),
            ("SDK 定时提问跨回合解除", sdk),
            ("当前宿主重载恢复（需配套补丁）", Level::Unverified),
            ("原生精确跳转（需配套补丁）", Level::Unverified),
        ]),
        problem: Some(format!(
            "{hint} 对照版本 0.2.2-rc.1 与 0.3.0-rc.2 在 macOS 有 SDK 至桥接器的待处理与解除实测。"
        )),
    })
}
pub(super) fn harness_apply(loc: &Locations, action: Action) -> Result<InstallReport> {
    if matches!(action, Action::Remove) {
        return Ok(InstallReport {
            warnings: vec![
                "在 Harness 插件页停用并移除 @codex-pet/deepseek-integration，然后刷新接入状态。"
                    .into(),
            ],
            ..Default::default()
        });
    }
    if !loc.bridge.is_file() || !loc.template.join("dist/index.js").is_file() {
        return Err(failure(
            "缺少配套的 pet-bridge 或 Harness 配置包资源，请修复桌宠安装",
        ));
    }
    let profiles = harness_registrations(loc)?;
    let mut distinct_ids: Vec<String> = Vec::new();
    for id in profiles
        .iter()
        .filter_map(|profile| profile.installation_id.as_ref())
    {
        if !distinct_ids.contains(id) {
            distinct_ids.push(id.clone());
        }
    }
    if distinct_ids.len() > 1 {
        return Err(failure(
            "多个 Harness profile 中的安装 ID 冲突，请先在宿主核对",
        ));
    }
    let actual_id = distinct_ids.into_iter().next();
    let root = loc.paths.root.join("integrations/harness");
    paths::prepare_directory(&root)?;
    let id_file = root.join("installation-id");
    let saved = read_optional(&id_file)?
        .map(|bytes| String::from_utf8(bytes).map_err(failure))
        .transpose()?;
    if actual_id.is_none() && profiles.iter().any(|profile| profile.has_package_dep) {
        return Err(failure(
            "现有同名依赖的安装 ID 未确认，请在宿主核对原 ID 并用正式生成器的 --installation-id 选项迁移",
        ));
    }
    let id = match (actual_id, saved) {
        (Some(actual), Some(previous)) if actual != previous => {
            return Err(failure(
                "Harness profile 与本机保存的安装 ID 冲突，请先在宿主核对",
            ));
        }
        (Some(actual), _) | (_, Some(actual)) => uuid::Uuid::parse_str(&actual).map_err(failure)?,
        _ => uuid::Uuid::new_v4(),
    }
    .to_string();
    if !id_file.exists() {
        paths::atomic_write(&id_file, ".identity-", id.as_bytes())?;
        paths::sync_directory(&root)?;
    }
    let dir = root.join(format!("bundle-{}", uuid::Uuid::new_v4()));
    paths::prepare_directory(&dir)?;
    let result = (|| {
        for file in ["package.json", "README.md", "compatibility.json"] {
            fs::copy(loc.template.join(file), dir.join(file)).map_err(failure)?;
        }
        let dist = dir.join("dist");
        paths::prepare_directory(&dist)?;
        for entry in fs::read_dir(loc.template.join("dist")).map_err(failure)? {
            let entry = entry.map_err(failure)?;
            if !entry.file_type().map_err(failure)?.is_file() {
                return Err(failure("配置包资源结构无效"));
            }
            fs::copy(entry.path(), dist.join(entry.file_name())).map_err(failure)?;
        }
        let mut patch = read_json(&loc.template.join("cordis.patch.json"))?
            .ok_or_else(|| failure("配置包缺少 patch"))?;
        if installation_id(&patch).is_none() {
            return Err(failure("配置包缺少已知的正式自有条目"));
        }
        patch[0]["insert"][0]["config"] =
            serde_json::json!({"installationId":id,"bridgePath":loc.bridge});
        paths::atomic_write(
            &dir.join("cordis.patch.json"),
            ".patch-",
            &serde_json::to_vec_pretty(&patch).map_err(failure)?,
        )?;
        paths::sync_directory(&dir)?;
        Ok(InstallReport{bundle_path:Some(dir.clone()),warnings:vec!["配置包已生成。请在 Harness 插件页添加下面的本地目录，核对 bridgePath 和 installationId 后启用。已有 bundle 请核对原启用状态。".into()],..Default::default()})
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&dir);
    }
    result
}
