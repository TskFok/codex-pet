//! DeepSeek API 驱动的桌宠桌面自由活动模块。
//!
//! 本模块严格限定仅用于桌宠的自主活动决策（移动、原地动作和短句自言自语），
//! 不接触也不向外部发送任何会话内容、代码、项目名或系统通知详情。

use crate::settings::DEEPSEEK_DEFAULT_MODEL;
use parking_lot::{Mutex, RwLock};
use pet_core::paths::wall_clock_ms;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tauri::{Emitter, Manager};
use tokio::sync::watch;

mod actions;
mod client;
mod events;
mod motion;
mod plan;
mod runner;

pub use actions::ActivityAction;
pub(crate) use actions::{PetIdleAction, exclusive_idle_actions, find_exclusive_idle_action};
pub use client::{
    ActivityPromptInput, DEEPSEEK_CHAT_COMPLETIONS_URL, DeepSeekClient, DeepSeekError,
    DeepSeekTestResult, build_system_prompt, build_user_prompt,
};
pub use events::{ActivityEffectPayload, PetActivityEvent};
pub(crate) use events::{emit_menu_expression, emit_menu_idle_action};
pub use motion::{
    WALK_SPEED_PX_PER_SEC, compute_hop_duration_ms, compute_walk_duration_ms, range_bounds_px,
    resolve_hop_target, resolve_walk_target,
};
pub use plan::{
    PetActivityPlan, enrich_plan_thoughts, parse_activity_plan, pause_thought_delays_ms,
};
use runner::run_loop;

pub(crate) const DEEPSEEK_PET_ID: &str = "deep-3d";
pub(crate) const MIO_PET_ID: &str = "mio-3d";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepSeekActivityStatus {
    pub configured: bool,
    pub enabled: bool,
    pub running: bool,
    pub model: String,
    pub last_action: Option<String>,
    pub last_thought: Option<String>,
    pub last_updated_at_ms: Option<u64>,
    pub last_error: Option<String>,
}

impl Default for DeepSeekActivityStatus {
    fn default() -> Self {
        Self {
            configured: false,
            enabled: true,
            running: false,
            model: DEEPSEEK_DEFAULT_MODEL.into(),
            last_action: None,
            last_thought: None,
            last_updated_at_ms: None,
            last_error: None,
        }
    }
}

pub struct AutonomyRuntime {
    status: RwLock<DeepSeekActivityStatus>,
    interrupt_gen: AtomicU64,
    last_interaction_ms: AtomicU64,
    manual_trigger: AtomicBool,
    wake: watch::Sender<u64>,
    exit: watch::Sender<bool>,
    worker: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl Default for AutonomyRuntime {
    fn default() -> Self {
        let (wake, _) = watch::channel(0u64);
        let (exit, _) = watch::channel(false);
        Self {
            status: RwLock::new(DeepSeekActivityStatus::default()),
            interrupt_gen: AtomicU64::new(0),
            last_interaction_ms: AtomicU64::new(0),
            manual_trigger: AtomicBool::new(false),
            wake,
            exit,
            worker: Mutex::new(None),
        }
    }
}

impl AutonomyRuntime {
    pub fn status(&self) -> DeepSeekActivityStatus {
        self.status.read().clone()
    }

    fn set_status(&self, app: &tauri::AppHandle, next: DeepSeekActivityStatus) {
        let changed = {
            let mut current = self.status.write();
            if *current == next {
                false
            } else {
                *current = next.clone();
                true
            }
        };
        if changed {
            let _ = app.emit("pet:activity-status", next);
        }
    }

    pub fn notify_wake(&self) {
        let next = self.wake.borrow().wrapping_add(1);
        let _ = self.wake.send(next);
    }

    pub fn notify_user_interaction(&self) {
        self.interrupt_gen.fetch_add(1, Ordering::SeqCst);
        self.last_interaction_ms
            .store(wall_clock_ms(), Ordering::SeqCst);
    }

    pub fn request_manual_trigger(&self) {
        self.manual_trigger.store(true, Ordering::SeqCst);
        self.notify_wake();
    }

    pub fn stop(&self) {
        self.interrupt_gen.fetch_add(1, Ordering::SeqCst);
        self.exit.send_replace(true);
        self.notify_wake();
    }
}

pub(crate) fn wake(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.notify_wake();
    }
}

pub(crate) fn on_settings_updated(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.notify_wake();
    }
}

pub(crate) fn interrupt_user_activity(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.notify_user_interaction();
    }
}

pub(crate) fn is_current_activity(app: &tauri::AppHandle, generation: u64) -> bool {
    app.state::<AutonomyRuntime>()
        .interrupt_gen
        .load(Ordering::SeqCst)
        == generation
}

pub(crate) fn shutdown(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AutonomyRuntime>() {
        state.stop();
        let worker = state.worker.lock().take();
        if let Some(worker) = worker {
            let _ = tauri::async_runtime::block_on(worker);
        }
    }
}

pub(crate) fn start(app: tauri::AppHandle) {
    if std::env::var_os("PET_VALIDATION_STATE").is_some()
        || std::env::var("PET_VALIDATION_PHASE").is_ok_and(|p| p == "idle" || p == "hidden")
    {
        return;
    }
    let target = app.clone();
    let worker = tauri::async_runtime::spawn(async move {
        run_loop(app).await;
    });
    *target.state::<AutonomyRuntime>().worker.lock() = Some(worker);
}
