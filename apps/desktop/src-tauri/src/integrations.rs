use crate::{
    commands::{CommandError, Result},
    navigation::{self, Registration, harness, system},
    notification_paths,
};
use parking_lot::Mutex;
use pet_bridge::hook_install::HookPatch;
use pet_core::{AppPaths, Source};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
};
use tauri::Manager;

mod antigravity;
mod claude_code;
mod codex;
mod harness_profiles;
mod versions;

use antigravity::{antigravity_apply, antigravity_evidence, antigravity_status};
use claude_code::{claude_code_apply, claude_code_evidence, claude_code_status};
use codex::{codex_apply, codex_evidence, codex_status};
use harness_profiles::{harness_apply, harness_registrations, harness_status};
use versions::{antigravity_version, claude_code_version, codex_versions};

const PACKAGE: &str = "@codex-pet/deepseek-integration";
#[derive(Default)]
pub struct IntegrationLock(Mutex<()>);
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Install,
    Remove,
}
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Level {
    Verified,
    Unsupported,
    Unverified,
}
#[derive(Serialize)]
struct Capability {
    name: &'static str,
    status: Level,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationStatus {
    source: Source,
    host: &'static str,
    installation_id: Option<String>,
    version: Option<String>,
    installed: bool,
    capabilities: Vec<Capability>,
    problem: Option<String>,
    target: PathBuf,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallReport {
    changed: bool,
    backup_path: Option<PathBuf>,
    owned_entry_ids: Vec<String>,
    warnings: Vec<String>,
    bundle_path: Option<PathBuf>,
}
fn failure(e: impl std::fmt::Display) -> CommandError {
    CommandError::new("integration", e)
}
struct Locations {
    paths: AppPaths,
    config: PathBuf,
    antigravity_config: PathBuf,
    claude_config: PathBuf,
    dsh_home: PathBuf,
    profiles_dir: PathBuf,
    bridge: PathBuf,
    template: PathBuf,
}

fn user_home() -> Result<PathBuf> {
    env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| failure("无法确定用户目录"))
}
impl Locations {
    fn new(app: &tauri::AppHandle) -> Result<Self> {
        let home = user_home()?;
        let profile_home = |name: &str, default: &str| {
            env::var_os(name)
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(default))
        };
        let config = profile_home("CODEX_HOME", ".codex").join("hooks.json");
        let antigravity_config = env::var_os("ANTIGRAVITY_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".gemini").join("config"))
            .join("hooks.json");
        let claude_config = profile_home("CLAUDE_CONFIG_DIR", ".claude").join("settings.json");
        let dsh_home = profile_home("DSH_HOME", ".dsh");
        let profiles_dir = dsh_home.join("profiles");
        if !config.is_absolute()
            || !antigravity_config.is_absolute()
            || !claude_config.is_absolute()
            || !dsh_home.is_absolute()
        {
            return Err(failure("来源配置根目录必须是绝对路径"));
        }
        let exe = env::current_exe().map_err(failure)?;
        let bridge = exe.with_file_name(if cfg!(windows) {
            "pet-bridge.exe"
        } else {
            "pet-bridge"
        });
        let template = app
            .path()
            .resource_dir()
            .map(|p| p.join("harness-bundle"))
            .unwrap_or_else(|_| exe.with_file_name("harness-bundle"));
        #[cfg(debug_assertions)]
        let template = if template.is_dir() {
            template
        } else {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../integrations/deepseek-harness/prepared/harness-bundle")
        };
        Ok(Self {
            paths: notification_paths()?,
            config,
            antigravity_config,
            claude_config,
            dsh_home,
            profiles_dir,
            bridge,
            template,
        })
    }
}
fn read_optional(path: &Path) -> Result<Option<Vec<u8>>> {
    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(failure(e)),
    };
    let mut bytes = Vec::new();
    file.take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(failure)?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err(failure("配置文件过大，请到来源应用检查"));
    }
    Ok(Some(bytes))
}
fn read_json(path: &Path) -> Result<Option<Value>> {
    read_optional(path)?
        .map(|b| serde_json::from_slice(&b).map_err(failure))
        .transpose()
}
fn caps(items: &[(&'static str, Level)]) -> Vec<Capability> {
    items
        .iter()
        .map(|&(name, status)| Capability { name, status })
        .collect()
}
/// 从同目录的安装清单中核对自有条目，缺少清单时拒绝撤销。
fn verified_receipt(config: &Path, owned: &[String]) -> Result<HookPatch> {
    let parent = config.parent().ok_or_else(|| failure("配置路径无父目录"))?;
    let prefix = format!(
        ".{}.pet-bridge.",
        config
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| failure("配置文件名无效"))?
    );
    let mut verified = Vec::new();
    for entry in fs::read_dir(parent).map_err(failure)? {
        let entry = entry.map_err(failure)?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with(&prefix)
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
    Ok(HookPatch {
        before_hash: String::new(),
        after_bytes: vec![],
        owned_entry_ids: verified,
    })
}
fn navigation_target_for_locations(
    loc: &Locations,
    source: Source,
    expected_id: &str,
) -> Result<Option<navigation::Target>> {
    match source {
        Source::Codex => {
            let (id, _, complete) = codex_evidence(loc)?;
            Ok(id
                .filter(|id| complete && id == expected_id)
                .map(|installation_id| {
                    navigation::Target::Desktop(Registration {
                        desktop: system::desktop(source),
                        installation_id,
                        source,
                    })
                }))
        }
        Source::Deepseek => {
            let Some(profile) = harness_registrations(loc)?
                .into_iter()
                .find(|p| p.installation_id.as_deref() == Some(expected_id))
            else {
                return Ok(None);
            };
            let installation_id = profile.installation_id.unwrap();
            if profile.name != "desktop" && profile.has_web_app {
                if let Some(web) =
                    harness::web_target(&profile.dir, Some(&loc.dsh_home), &profile.package_dir)
                {
                    return Ok(Some(navigation::Target::Web {
                        source,
                        installation_id,
                        target: Some(web),
                    }));
                }
                if let Some(desktop) = system::desktop(source) {
                    return Ok(Some(navigation::Target::Desktop(Registration {
                        desktop: Some(desktop),
                        installation_id,
                        source,
                    })));
                }
                return Ok(Some(navigation::Target::Web {
                    source,
                    installation_id,
                    target: None,
                }));
            }
            Ok(Some(navigation::Target::Desktop(Registration {
                desktop: system::desktop(source),
                installation_id,
                source,
            })))
        }
        Source::ClaudeCode => {
            let (id, _, complete) = claude_code_evidence(loc)?;
            Ok(id
                .filter(|id| complete && id == expected_id)
                .map(|installation_id| {
                    navigation::Target::Desktop(Registration {
                        desktop: system::desktop(source),
                        installation_id,
                        source,
                    })
                }))
        }
        Source::Antigravity => {
            let (id, _, complete) = antigravity_evidence(loc)?;
            Ok(id
                .filter(|id| complete && id == expected_id)
                .map(|installation_id| {
                    navigation::Target::Desktop(Registration {
                        desktop: system::desktop(source),
                        installation_id,
                        source,
                    })
                }))
        }
    }
}

/// 已登记的 Hooks 或已由 Harness profile 选择的配置包才提供安装身份。
pub(crate) fn navigation_registration(
    app: &tauri::AppHandle,
    source: Source,
    expected_id: &str,
) -> Result<Option<navigation::Target>> {
    let lock = app.state::<IntegrationLock>();
    let _guard = lock.0.lock();
    let loc = Locations::new(app)?;
    navigation_target_for_locations(&loc, source, expected_id)
}
#[tauri::command]
pub async fn integration_status(app: tauri::AppHandle) -> Result<Vec<IntegrationStatus>> {
    tauri::async_runtime::spawn_blocking(move || {
        let loc = Locations::new(&app)?;
        let mut statuses = codex_status(&loc, codex_versions());
        statuses.push(
            harness_status(&loc).unwrap_or_else(|err| IntegrationStatus {
                source: Source::Deepseek,
                host: "DeepSeek Harness",
                target: loc.profiles_dir.join("desktop"),
                installation_id: None,
                version: None,
                installed: false,
                capabilities: vec![],
                problem: Some(err.message),
            }),
        );
        statuses.push(antigravity_status(&loc, antigravity_version()));
        statuses.push(claude_code_status(&loc, claude_code_version()));
        Ok(statuses)
    })
    .await
    .map_err(failure)?
}
#[tauri::command]
pub async fn apply_integration(
    app: tauri::AppHandle,
    source: Source,
    action: Action,
) -> Result<InstallReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<IntegrationLock>();
        let _guard = gate.0.lock();
        let loc = Locations::new(&app)?;
        match source {
            Source::Codex => codex_apply(&loc, action),
            Source::Deepseek => harness_apply(&loc, action),
            Source::Antigravity => antigravity_apply(&loc, action),
            Source::ClaudeCode => claude_code_apply(&loc, action),
        }
    })
    .await
    .map_err(failure)?
}

#[cfg(test)]
mod tests;
