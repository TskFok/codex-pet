use crate::{
    NotificationConnection, NotificationRuntime,
    autonomy::{self, AutonomyRuntime, DeepSeekActivityStatus, DeepSeekClient, DeepSeekTestResult},
    broker::{BrokerView, HistoryAction},
    navigation::{self, OpenIntent, OpenOutcome},
    notification_paths,
    placement::{EdgePeekState, PlacementState, WindowPlacement},
    platform,
    settings::{
        BUILTIN_PET_IDS, BUILTIN_PETS, DEFAULT_PET, Preferences, Settings, SettingsPatch,
        is_builtin_pet,
    },
};
use pet_core::{
    AppPaths, PetSnapshot, SessionKey, StorageError, paths,
    pet_package::{self, PetManifest},
};
use serde::Serialize;
use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};
use tauri::{Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;

#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: &'static str,
    pub message: String,
}
impl CommandError {
    pub fn new(code: &'static str, message: impl std::fmt::Display) -> Self {
        Self {
            code,
            message: message.to_string(),
        }
    }
}
impl From<StorageError> for CommandError {
    fn from(e: StorageError) -> Self {
        Self::new("storage", e)
    }
}
impl From<pet_package::PetError> for CommandError {
    fn from(e: pet_package::PetError) -> Self {
        Self::new("pet_package", e)
    }
}
pub type Result<T> = std::result::Result<T, CommandError>;

#[tauri::command]
pub fn get_edge_state(app: tauri::AppHandle) -> EdgePeekState {
    platform::edge_state(&app)
}

#[tauri::command]
pub fn undock_pet_edge(app: tauri::AppHandle) -> Result<bool> {
    platform::undock_pet_edge(&app).map_err(|e| CommandError::new("placement", e))
}

#[tauri::command]
pub async fn reposition_pet_edge(app: tauri::AppHandle, delta_y: f64) -> Result<bool> {
    platform::reposition_pet_edge(&app, delta_y)
        .await
        .map_err(|e| CommandError::new("placement", e))
}

#[derive(Default)]
pub struct SettingsLock(Mutex<()>);
fn broker(state: &NotificationRuntime) -> Result<BrokerView> {
    match &*state.connection.read().unwrap() {
        NotificationConnection::Ready(view) => Ok(view.clone()),
        _ => Err(CommandError::new(
            "broker_unavailable",
            "本机通知服务尚未就绪，请重试",
        )),
    }
}
#[tauri::command]
pub fn get_snapshot(state: State<'_, NotificationRuntime>) -> Result<PetSnapshot> {
    Ok(broker(&state)?.snapshot())
}
#[tauri::command]
pub async fn mark_read(
    state: State<'_, NotificationRuntime>,
    key: SessionKey,
) -> Result<PetSnapshot> {
    Ok(broker(&state)?
        .history(HistoryAction::MarkRead(key))
        .await?)
}
#[tauri::command]
pub async fn mark_read_many(
    state: State<'_, NotificationRuntime>,
    keys: Vec<SessionKey>,
) -> Result<PetSnapshot> {
    Ok(broker(&state)?
        .history(HistoryAction::MarkReadMany(keys))
        .await?)
}
#[tauri::command]
pub async fn clear_history(state: State<'_, NotificationRuntime>) -> Result<PetSnapshot> {
    Ok(broker(&state)?.history(HistoryAction::Clear).await?)
}
fn known_session(state: &NotificationRuntime, key: &SessionKey) -> Result<()> {
    let snapshot = broker(state)?.snapshot();
    if snapshot.sessions.iter().any(|session| &session.key == key)
        || snapshot
            .notifications
            .iter()
            .any(|notification| &notification.key == key)
    {
        return Ok(());
    }
    Err(CommandError::new("navigation", "未找到该会话的本机通知"))
}

#[tauri::command]
pub async fn open_session(
    app: tauri::AppHandle,
    state: State<'_, NotificationRuntime>,
    key: SessionKey,
    intent: OpenIntent,
) -> Result<OpenOutcome> {
    known_session(&state, &key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target =
            crate::integrations::navigation_registration(&app, key.source, &key.installation_id)?;
        match target {
            Some(navigation::Target::Desktop(registration)) => {
                navigation::open_session(&key, Some(&registration), intent, |path, url| {
                    navigation::system::dispatch(key.source, path, url)
                })
            }
            Some(navigation::Target::Web {
                source,
                installation_id,
                target,
            }) => navigation::open_web_session(
                &key,
                source,
                &installation_id,
                target.as_ref(),
                intent,
                navigation::system::dispatch_url,
            ),
            None => navigation::open_session(&key, None, intent, |path, url| {
                navigation::system::dispatch(key.source, path, url)
            }),
        }
        .map_err(|error| CommandError::new("navigation", error))
    })
    .await
    .map_err(|_| CommandError::new("navigation", "打开请求中断，请重试"))?
}

#[tauri::command]
pub fn copy_session_id(
    window: tauri::WebviewWindow,
    state: State<'_, NotificationRuntime>,
    key: SessionKey,
) -> Result<()> {
    known_session(&state, &key)?;
    if key.session_id.contains('\0') {
        return Err(CommandError::new("clipboard", "会话标识含无效字符"));
    }
    navigation::system::copy(&window, &key.session_id)
        .map_err(|_| CommandError::new("clipboard", "无法写入系统剪贴板，请重试"))
}

#[tauri::command]
pub fn get_playback(state: State<'_, platform::Playback>) -> platform::PlaybackSignal {
    state.snapshot()
}

trait SettingsHost {
    fn autostart(&self) -> Result<bool>;
    fn set_autostart(&self, value: bool) -> Result<()>;
    fn placement(&self) -> WindowPlacement;
    fn apply_placement(&self, value: WindowPlacement) -> Result<()>;
    fn publish(&self, settings: &Settings);
}
impl SettingsHost for tauri::AppHandle {
    fn autostart(&self) -> Result<bool> {
        self.autolaunch()
            .is_enabled()
            .map_err(|e| CommandError::new("autostart", e))
    }
    fn set_autostart(&self, value: bool) -> Result<()> {
        set_autostart(self, value)
    }
    fn placement(&self) -> WindowPlacement {
        platform::flush_placement(self);
        self.state::<PlacementState>().current()
    }
    fn apply_placement(&self, value: WindowPlacement) -> Result<()> {
        platform::apply_placement(self, value).map_err(|e| CommandError::new("placement", e))
    }
    fn publish(&self, settings: &Settings) {
        self.state::<NotificationRuntime>()
            .set_notify_subagents(settings.preferences.notify_subagents);
        let _ = self.emit("pet:settings", settings);
        autonomy::on_settings_updated(self);
    }
}

fn settings(host: &impl SettingsHost, mut prefs: Preferences) -> Result<Settings> {
    prefs.autostart = host.autostart()?;
    Ok(Settings {
        preferences: prefs,
        placement: host.placement(),
    })
}
#[tauri::command]
pub fn get_settings(app: tauri::AppHandle, gate: State<'_, SettingsLock>) -> Result<Settings> {
    let _guard = gate.0.lock().unwrap();
    let prefs = Preferences::load(&notification_paths()?)?;
    settings(&app, prefs)
}

fn set_autostart(app: &tauri::AppHandle, value: bool) -> Result<()> {
    let manager = app.autolaunch();
    if value {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|e| CommandError::new("autostart", e))?;
    if manager
        .is_enabled()
        .map_err(|e| CommandError::new("autostart", e))?
        != value
    {
        return Err(CommandError::new(
            "autostart",
            "系统未确认登录启动项，请检查系统设置",
        ));
    }
    Ok(())
}

#[tauri::command]
pub fn update_settings(
    app: tauri::AppHandle,
    gate: State<'_, SettingsLock>,
    patch: SettingsPatch,
) -> Result<Settings> {
    let _guard = gate.0.lock().unwrap();
    commit_settings(&app, &notification_paths()?, patch)
}

#[tauri::command]
pub fn get_deepseek_activity_status(
    gate: State<'_, SettingsLock>,
    runtime: State<'_, AutonomyRuntime>,
) -> Result<DeepSeekActivityStatus> {
    let _guard = gate.0.lock().unwrap();
    let prefs = Preferences::load(&notification_paths()?)?;
    let mut status = runtime.status();
    status.configured = !prefs.deepseek_api_key.trim().is_empty();
    status.enabled = prefs.deepseek_enabled;
    status.model = prefs.deepseek_model;
    if !status.configured || !status.enabled {
        status.running = false;
    }
    Ok(status)
}

#[tauri::command]
pub async fn test_deepseek_connection(
    gate: State<'_, SettingsLock>,
    api_key: Option<String>,
    model: Option<String>,
) -> Result<DeepSeekTestResult> {
    let (resolved_key, resolved_model) = {
        let _guard = gate.0.lock().unwrap();
        let prefs = Preferences::load(&notification_paths()?)?;
        let key = api_key
            .map(|k| k.trim().to_owned())
            .filter(|k| !k.is_empty())
            .unwrap_or(prefs.deepseek_api_key);
        let model = model
            .map(|m| m.trim().to_owned())
            .filter(|m| !m.is_empty())
            .unwrap_or(prefs.deepseek_model);
        (key, model)
    };
    let client = DeepSeekClient::new().map_err(|e| CommandError::new("deepseek", e.message))?;
    client
        .test_connection(&resolved_key, &resolved_model)
        .await
        .map_err(|e| CommandError::new("deepseek", e.message))
}

#[tauri::command]
pub fn trigger_pet_activity(
    gate: State<'_, SettingsLock>,
    runtime: State<'_, AutonomyRuntime>,
) -> Result<()> {
    let _guard = gate.0.lock().unwrap();
    let prefs = Preferences::load(&notification_paths()?)?;
    if prefs.deepseek_api_key.trim().is_empty() {
        return Err(CommandError::new(
            "deepseek",
            "请先配置 DeepSeek API Key 后再触发自由活动",
        ));
    }
    if !prefs.deepseek_enabled {
        return Err(CommandError::new("deepseek", "请先启用桌宠自由活动开关"));
    }
    runtime.request_manual_trigger();
    Ok(())
}

#[tauri::command]
pub fn interrupt_pet_activity(runtime: State<'_, AutonomyRuntime>) {
    runtime.notify_user_interaction();
}

pub(crate) fn apply_settings_patch(
    app: &tauri::AppHandle,
    patch: SettingsPatch,
) -> Result<Settings> {
    let gate = app.state::<SettingsLock>();
    let _guard = gate.0.lock().unwrap();
    commit_settings(app, &notification_paths()?, patch)
}

fn commit_settings(
    host: &impl SettingsHost,
    paths: &AppPaths,
    patch: SettingsPatch,
) -> Result<Settings> {
    let current = Preferences::load(paths)?;
    let next = current.patched(&patch)?;
    if patch.pet_id.is_some() && !is_builtin_pet(&next.pet_id) {
        verified_pet(paths, &next.pet_id)?;
    }
    let previous_placement = host.placement();
    let target_placement = patch
        .placement
        .as_ref()
        .map(|p| p.resolve(&previous_placement));
    let placement_changed = target_placement
        .as_ref()
        .is_some_and(|p| p != &previous_placement);
    // 在产生副作用之前获取本次响应需要的系统状态。显式设置时，平台实现负责验证写入结果。
    let original_autostart = host.autostart()?;
    let requested_autostart = patch.autostart.unwrap_or(original_autostart);
    let change_autostart = requested_autostart != original_autostart;
    let result = (|| {
        if change_autostart {
            host.set_autostart(requested_autostart)?;
        }
        if let Some(target) = target_placement
            && placement_changed
        {
            host.apply_placement(target)?;
            if crate::placement::load(paths)? != host.placement() {
                return Err(CommandError::new("placement", "未能保存桌宠位置，请重试"));
            }
        }
        if next != current {
            next.save(paths)?;
        }
        Ok(())
    })();
    if let Err(mut error) = result {
        let mut rollback = Vec::new();
        if placement_changed && let Err(e) = host.apply_placement(previous_placement) {
            rollback.push(e.message);
        }
        if change_autostart && let Err(e) = host.set_autostart(original_autostart) {
            rollback.push(e.message);
        }
        if !rollback.is_empty() {
            error
                .message
                .push_str(&format!("；还原系统设置时出错：{}", rollback.join("，")));
        }
        return Err(error);
    }
    let result = Settings {
        preferences: Preferences {
            autostart: requested_autostart,
            ..next
        },
        placement: host.placement(),
    };
    host.publish(&result);
    Ok(result)
}

#[derive(Serialize)]
pub struct PetChoice {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) builtin: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletePetResult {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) settings: Option<Settings>,
}
#[tauri::command]
pub async fn choose_pet_directory() -> Result<Option<PathBuf>> {
    Ok(rfd::AsyncFileDialog::new()
        .set_title("选择 VRM 3D 模型（.vrm）")
        .add_filter("VRM 3D 模型", &["vrm"])
        .pick_file()
        .await
        .map(|f| f.path().into()))
}
#[tauri::command]
pub async fn import_pet_package(path: PathBuf) -> Result<PetManifest> {
    if !path.is_absolute() {
        return Err(CommandError::new(
            "pet_package",
            "请选择绝对路径的 VRM 模型或宠物包目录",
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let paths = notification_paths()?;
        paths.prepare_root()?;
        Ok(pet_package::import_pet_to_library_with_reserved(
            &path,
            &paths.pets,
            BUILTIN_PET_IDS,
        )?)
    })
    .await
    .map_err(|e| CommandError::new("pet_package", e))?
}
fn delete_pet_in_library(
    host: &impl SettingsHost,
    paths: &AppPaths,
    id: &str,
) -> Result<DeletePetResult> {
    paths.prepare_root()?;
    let manifest = pet_package::inspect_deletable_pet(&paths.pets, id, BUILTIN_PET_IDS)?;
    let current = Preferences::load(paths)?;
    let updated_settings = if current.pet_id == manifest.id {
        Some(commit_settings(
            host,
            paths,
            SettingsPatch {
                pet_id: Some(DEFAULT_PET.into()),
                ..Default::default()
            },
        )?)
    } else {
        None
    };
    pet_package::delete_pet_from_library(&paths.pets, &manifest.id, BUILTIN_PET_IDS)?;
    Ok(DeletePetResult {
        id: manifest.id,
        name: manifest.name,
        settings: updated_settings,
    })
}
#[tauri::command]
pub async fn delete_pet_package(app: tauri::AppHandle, id: String) -> Result<DeletePetResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<SettingsLock>();
        let _guard = gate.0.lock().unwrap();
        delete_pet_in_library(&app, &notification_paths()?, &id)
    })
    .await
    .map_err(|e| CommandError::new("pet_package", e))?
}
fn library_path(paths: &AppPaths, id: &str) -> Result<PathBuf> {
    if !pet_package::valid_pet_id(id) {
        return Err(CommandError::new("pet_package", "无效的宠物标识"));
    }
    Ok(paths.pets.join(id))
}
fn verified_pet(paths: &AppPaths, id: &str) -> Result<PetManifest> {
    let manifest = pet_package::load_pet(&library_path(paths, id)?)?;
    if manifest.id != id {
        return Err(CommandError::new(
            "pet_package",
            "宠物包目录和注册标识不匹配",
        ));
    }
    Ok(manifest)
}
pub(crate) fn pet_asset_url(pet_id: &str, relative_path: &str) -> String {
    #[cfg(target_os = "windows")]
    let origin = "http://pet-asset.localhost";
    #[cfg(not(target_os = "windows"))]
    let origin = "pet-asset://localhost";
    format!("{origin}/{pet_id}/{relative_path}")
}
pub(crate) fn builtin_pet_choices() -> Vec<PetChoice> {
    BUILTIN_PETS
        .iter()
        .map(|&(id, name)| PetChoice {
            id: id.into(),
            name: name.into(),
            builtin: true,
        })
        .collect()
}

pub(crate) fn list_pet_choices(paths: &AppPaths) -> Result<Vec<PetChoice>> {
    let mut choices = builtin_pet_choices();
    paths.prepare_root()?;
    paths::prepare_directory(&paths.pets)?;
    for dir in std::fs::read_dir(&paths.pets).map_err(StorageError::from)? {
        let dir = dir.map_err(StorageError::from)?;
        if !dir.file_type().map_err(StorageError::from)?.is_dir() {
            continue;
        }
        if let Ok(manifest) = pet_package::describe_pet(&dir.path())
            && !is_builtin_pet(&manifest.id)
            && dir.file_name() == manifest.id.as_str()
        {
            choices.push(PetChoice {
                id: manifest.id,
                name: manifest.name,
                builtin: false,
            });
        }
    }
    choices[BUILTIN_PETS.len()..].sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    Ok(choices)
}

#[tauri::command]
pub async fn list_pets() -> Result<Vec<PetChoice>> {
    tauri::async_runtime::spawn_blocking(|| list_pet_choices(&notification_paths()?))
        .await
        .map_err(|e| CommandError::new("pet_package", e))?
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetAsset {
    manifest: PetManifest,
    model_url: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    animation_override_urls: BTreeMap<String, String>,
}
#[tauri::command]
pub async fn get_pet_asset(id: String) -> Result<PetAsset> {
    tauri::async_runtime::spawn_blocking(move || {
        let manifest = verified_pet(&notification_paths()?, &id)?;
        let model_url = pet_asset_url(&manifest.id, &manifest.model.path);
        let animation_override_urls = manifest
            .animation_overrides
            .iter()
            .map(|(state, rel)| (state.clone(), pet_asset_url(&manifest.id, rel)))
            .collect();
        Ok(PetAsset {
            manifest,
            model_url,
            animation_override_urls,
        })
    })
    .await
    .map_err(|e| CommandError::new("pet_package", e))?
}

#[tauri::command]
pub fn play_alert(
    app: tauri::AppHandle,
    audio: State<'_, crate::audio::AudioRuntime>,
    playback: State<'_, platform::Playback>,
    source: pet_core::Source,
    cue: Option<crate::audio::PetSoundCue>,
) -> Result<()> {
    if playback.snapshot().suspended {
        return Ok(());
    }
    let prefs = Preferences::load(&notification_paths()?)?;
    if !prefs.sound || prefs.muted_sources.contains(&source) {
        return Ok(());
    }
    let resolved_cue = cue
        .filter(|c| c.category() == crate::audio::SoundCategory::Alert)
        .unwrap_or(crate::audio::PetSoundCue::AlertApproval);
    audio
        .play(
            &app,
            resolved_cue,
            prefs.sound_pack,
            prefs.sound_volume,
            &prefs.pet_id,
        )
        .map_err(|e| CommandError::new("sound", e))
}

#[tauri::command]
pub fn play_pet_sound(
    app: tauri::AppHandle,
    audio: State<'_, crate::audio::AudioRuntime>,
    playback: State<'_, platform::Playback>,
    cue: crate::audio::PetSoundCue,
) -> Result<()> {
    let snap = playback.snapshot();
    if !snap.visible || snap.suspended {
        return Ok(());
    }
    let prefs = Preferences::load(&notification_paths()?)?;
    let enabled = match cue.category() {
        crate::audio::SoundCategory::Interaction => prefs.interaction_sound,
        crate::audio::SoundCategory::Ambient => prefs.ambient_sound,
        crate::audio::SoundCategory::Performance => prefs.interaction_sound || prefs.ambient_sound,
        crate::audio::SoundCategory::Alert => prefs.sound,
    };
    if !enabled {
        return Ok(());
    }
    audio
        .play(
            &app,
            cue,
            prefs.sound_pack,
            prefs.sound_volume,
            &prefs.pet_id,
        )
        .map_err(|e| CommandError::new("sound", e))
}

#[tauri::command]
pub fn preview_pet_sound(
    app: tauri::AppHandle,
    audio: State<'_, crate::audio::AudioRuntime>,
    playback: State<'_, platform::Playback>,
    cue: crate::audio::PetSoundCue,
    sound_pack: Option<crate::settings::SoundPack>,
    sound_volume: Option<f64>,
    pet_id: Option<String>,
) -> Result<()> {
    if playback.snapshot().suspended {
        return Ok(());
    }
    let prefs = Preferences::load(&notification_paths()?)?;
    let pack = sound_pack.unwrap_or(prefs.sound_pack);
    let requested_volume = sound_volume
        .filter(|v| v.is_finite())
        .unwrap_or(prefs.sound_volume)
        .clamp(0.0, 1.0);
    let effective_volume = if requested_volume <= 0.005 {
        0.30
    } else {
        requested_volume
    };
    let target_pet = pet_id
        .filter(|id| pet_core::pet_package::valid_pet_id(id))
        .unwrap_or(prefs.pet_id);
    audio
        .play_preview(&app, cue, pack, effective_volume, &target_pet)
        .map_err(|e| CommandError::new("sound", e))
}

#[cfg(test)]
mod settings_commit_tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    #[derive(Default)]
    struct Host {
        reads: Cell<u32>,
        fail_at: Cell<u32>,
        enabled: Cell<bool>,
        writes: Cell<u32>,
        events: RefCell<Vec<Settings>>,
    }
    impl SettingsHost for Host {
        fn autostart(&self) -> Result<bool> {
            self.reads.set(self.reads.get() + 1);
            if self.reads.get() == self.fail_at.get() {
                Err(CommandError::new("autostart", "读取失败"))
            } else {
                Ok(self.enabled.get())
            }
        }
        fn set_autostart(&self, value: bool) -> Result<()> {
            self.enabled.set(value);
            self.writes.set(self.writes.get() + 1);
            Ok(())
        }
        fn placement(&self) -> WindowPlacement {
            WindowPlacement::default()
        }
        fn apply_placement(&self, _: WindowPlacement) -> Result<()> {
            panic!("未请求位置修改")
        }
        fn publish(&self, value: &Settings) {
            self.events.borrow_mut().push(value.clone());
        }
    }
    #[test]
    fn empty_library_lists_builtin_vrm_pet_in_default_order() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&dir.path().canonicalize().unwrap().join("app"));
        let choices = list_pet_choices(&paths).unwrap();
        assert_eq!(
            choices
                .iter()
                .map(|pet| (pet.id.as_str(), pet.name.as_str()))
                .collect::<Vec<_>>(),
            [
                ("chatgpt-dragon-3d", "ChatGPT娘"),
                ("nero-padoru-3d", "圣诞尼禄"),
                ("dark-angel-3d", "暗黑天使"),
                ("deep-3d", "deepseek"),
                ("mio-3d", "Mio"),
            ]
        );
    }

    #[test]
    fn commits_builtin_pet_without_a_library_and_rejects_unknown_pet() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&dir.path().canonicalize().unwrap().join("app"));
        let host = Host::default();
        let select = |id: &str| {
            commit_settings(
                &host,
                &paths,
                SettingsPatch {
                    pet_id: Some(id.into()),
                    ..Default::default()
                },
            )
        };
        assert_eq!(
            Preferences::load(&paths).unwrap().pet_id,
            "chatgpt-dragon-3d"
        );
        let selected = select("chatgpt-dragon-3d").unwrap();
        assert_eq!(selected.preferences.pet_id, "chatgpt-dragon-3d");
        let selected = select("nero-padoru-3d").unwrap();
        assert_eq!(selected.preferences.pet_id, "nero-padoru-3d");
        let selected = select("dark-angel-3d").unwrap();
        assert_eq!(selected.preferences.pet_id, "dark-angel-3d");
        let selected = select("deep-3d").unwrap();
        assert_eq!(selected.preferences.pet_id, "deep-3d");
        let selected = select("mio-3d").unwrap();
        assert_eq!(selected.preferences.pet_id, "mio-3d");
        assert!(!paths.pets.exists());
        assert!(matches!(
            select("deepseek-whale-maid-3d"),
            Err(CommandError {
                code: "pet_package",
                ..
            })
        ));
        assert!(matches!(
            select("chibi-starter-vrm"),
            Err(CommandError {
                code: "pet_package",
                ..
            })
        ));
        assert!(matches!(
            select("unknown-pet"),
            Err(CommandError {
                code: "pet_package",
                ..
            })
        ));
        assert_eq!(Preferences::load(&paths).unwrap(), selected.preferences);
        assert_eq!(host.events.borrow().len(), 5);
    }

    #[test]
    fn preference_read_failure_precedes_all_side_effects() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&dir.path().canonicalize().unwrap().join("app"));
        let host = Host::default();
        host.fail_at.set(1);
        let result = commit_settings(
            &host,
            &paths,
            SettingsPatch {
                fps: Some(60),
                ..Default::default()
            },
        );
        assert!(result.is_err());
        assert!(!paths.settings.exists());
        assert_eq!(host.writes.get(), 0);
        assert!(host.events.borrow().is_empty());
    }
    #[test]
    fn confirmed_login_change_publishes_and_does_not_requery_after_save() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&dir.path().canonicalize().unwrap().join("app"));
        let host = Host::default();
        host.fail_at.set(2);
        let result = commit_settings(
            &host,
            &paths,
            SettingsPatch {
                fps: Some(60),
                autostart: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(host.reads.get(), 1);
        assert_eq!(host.writes.get(), 1);
        assert!(host.enabled.get());
        assert_eq!(host.events.borrow().len(), 1);
        assert_eq!(result.preferences, Preferences::load(&paths).unwrap());
        assert_eq!(host.events.borrow()[0].preferences, result.preferences);
        assert_eq!(result.preferences.fps, 60);
        assert!(result.preferences.autostart);
    }

    fn minimal_vrm_bytes(name: &str) -> Vec<u8> {
        let mut json_bytes = serde_json::to_vec(&serde_json::json!({
            "asset": { "version": "2.0" },
            "extensionsUsed": ["VRMC_vrm"],
            "extensions": {
                "VRMC_vrm": {
                    "specVersion": "1.0",
                    "meta": { "name": name }
                }
            }
        }))
        .unwrap();
        while !json_bytes.len().is_multiple_of(4) {
            json_bytes.push(b' ');
        }
        let total_len = 12 + 8 + json_bytes.len();
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
        out.extend_from_slice(&json_bytes);
        out
    }

    #[test]
    fn delete_imported_pet_removes_package_and_falls_back_to_default_when_active() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let paths = AppPaths::under(&root.join("app"));
        let host = Host::default();

        let vrm_a = root.join("alpha.vrm");
        let vrm_b = root.join("beta.vrm");
        std::fs::write(&vrm_a, minimal_vrm_bytes("阿尔法")).unwrap();
        std::fs::write(&vrm_b, minimal_vrm_bytes("贝塔")).unwrap();

        let imported_a =
            pet_package::import_pet_to_library_with_reserved(&vrm_a, &paths.pets, BUILTIN_PET_IDS)
                .unwrap();
        let imported_b =
            pet_package::import_pet_to_library_with_reserved(&vrm_b, &paths.pets, BUILTIN_PET_IDS)
                .unwrap();

        let choices = list_pet_choices(&paths).unwrap();
        assert!(choices.iter().take(BUILTIN_PETS.len()).all(|c| c.builtin));
        let imported_choices: Vec<_> = choices
            .iter()
            .filter(|c| !c.builtin)
            .map(|c| (c.id.as_str(), c.name.as_str()))
            .collect();
        assert_eq!(
            imported_choices,
            vec![("beta", "贝塔"), ("alpha", "阿尔法")]
        );

        // 选中 alpha，删除未选中的 beta：不应修改当前设置，也不触发设置广播
        commit_settings(
            &host,
            &paths,
            SettingsPatch {
                pet_id: Some(imported_a.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(host.events.borrow().len(), 1);

        let deleted_b = delete_pet_in_library(&host, &paths, &imported_b.id).unwrap();
        assert_eq!(deleted_b.id, "beta");
        assert_eq!(deleted_b.name, "贝塔");
        assert!(deleted_b.settings.is_none());
        assert!(!paths.pets.join("beta").exists());
        assert_eq!(Preferences::load(&paths).unwrap().pet_id, "alpha");
        assert_eq!(host.events.borrow().len(), 1);

        // 删除当前正在使用的 alpha：自动切回默认内置宠物并广播设置更新
        let deleted_a = delete_pet_in_library(&host, &paths, &imported_a.id).unwrap();
        assert_eq!(deleted_a.id, "alpha");
        assert_eq!(deleted_a.name, "阿尔法");
        let updated = deleted_a.settings.expect("删除当前宠物应返回回退后的设置");
        assert_eq!(updated.preferences.pet_id, DEFAULT_PET);
        assert_eq!(Preferences::load(&paths).unwrap().pet_id, DEFAULT_PET);
        assert!(!paths.pets.join("alpha").exists());
        assert_eq!(host.events.borrow().len(), 2);
        assert_eq!(
            host.events.borrow().last().unwrap().preferences.pet_id,
            DEFAULT_PET
        );

        // 内置宠物与不存在的宠物均应拒绝删除
        assert!(matches!(
            delete_pet_in_library(&host, &paths, DEFAULT_PET),
            Err(CommandError {
                code: "pet_package",
                ..
            })
        ));
        assert!(matches!(
            delete_pet_in_library(&host, &paths, "alpha"),
            Err(CommandError {
                code: "pet_package",
                ..
            })
        ));
        assert!(
            list_pet_choices(&paths)
                .unwrap()
                .iter()
                .all(|choice| choice.builtin)
        );
    }
}
