#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod macos_power;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
mod windows_power;

mod playback;
pub(crate) use playback::{Playback, PlaybackSignal};

use crate::placement::{EdgePeekState, EdgeSide, PlacementState, WindowPlacement};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::placement::{Glide, WorkArea};
use std::fmt;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::Emitter;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(any(test, target_os = "macos", target_os = "windows"))]
const DRAG_MOVE_INTERVAL: std::time::Duration = std::time::Duration::from_millis(24);
#[cfg(any(test, target_os = "macos", target_os = "windows"))]
const DRAG_MOVE_THRESHOLD: f64 = 1.0;

#[cfg(any(test, target_os = "macos", target_os = "windows"))]
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub(crate) struct DragMoveEvent {
    pub(crate) dx: f64,
    pub(crate) dy: f64,
}

#[cfg(any(test, target_os = "macos", target_os = "windows"))]
#[derive(Default)]
struct DragMotionTracker {
    monitor_id: Option<String>,
    anchor: Option<(f64, f64)>,
    last_emit: Option<std::time::Instant>,
}

#[cfg(any(test, target_os = "macos", target_os = "windows"))]
impl DragMotionTracker {
    fn record(
        &mut self,
        placement: &WindowPlacement,
        now: std::time::Instant,
    ) -> Option<DragMoveEvent> {
        if !placement.x.is_finite() || !placement.y.is_finite() {
            return None;
        }
        if self.anchor.is_none() || self.monitor_id != placement.monitor_id {
            self.monitor_id = placement.monitor_id.clone();
            self.anchor = Some((placement.x, placement.y));
            self.last_emit = Some(now);
            return None;
        }
        let (ax, ay) = self.anchor?;
        let dx = placement.x - ax;
        let dy = placement.y - ay;
        if dx.hypot(dy) < DRAG_MOVE_THRESHOLD {
            return None;
        }
        if self
            .last_emit
            .is_some_and(|last| now.saturating_duration_since(last) < DRAG_MOVE_INTERVAL)
        {
            return None;
        }
        self.anchor = Some((placement.x, placement.y));
        self.last_emit = Some(now);
        Some(DragMoveEvent { dx, dy })
    }

    fn reset(&mut self) {
        self.monitor_id = None;
        self.anchor = None;
        self.last_emit = None;
    }
}

/// 按住多久即视为提起。短于此时长的是单击，移动窗口则立即提起。
#[cfg(any(test, target_os = "macos"))]
const HOLD_TO_LIFT: std::time::Duration = std::time::Duration::from_millis(150);
/// 小于此位移（逻辑像素）的手抖不算移动。
#[cfg(any(test, target_os = "macos"))]
const PRESS_MOVE_THRESHOLD: f64 = 3.0;

#[cfg(any(test, target_os = "macos"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PressStep {
    Wait,
    Lift,
    Settle,
}

/// 一次左键按压：从按下起跟踪到真正松手，期间只要提起过就保持提起。
#[cfg(any(test, target_os = "macos"))]
#[derive(Clone, Copy, Debug)]
struct Press {
    started: std::time::Instant,
    origin: (f64, f64),
    lifted: bool,
    moved: bool,
    released: bool,
}

#[cfg(any(test, target_os = "macos"))]
impl Press {
    fn new(origin: (f64, f64), started: std::time::Instant) -> Self {
        Self {
            started,
            origin,
            lifted: false,
            moved: false,
            released: false,
        }
    }

    /// 窗口移动到新位置；返回是否已算作拖动。
    fn move_to(&mut self, (x, y): (f64, f64)) -> bool {
        if (x - self.origin.0).hypot(y - self.origin.1) >= PRESS_MOVE_THRESHOLD {
            self.moved = true;
            self.lifted = true;
        }
        self.moved
    }

    /// 窗口已被挡在工作区顶端，鼠标仍在继续向上；拉开足够距离同样算作拖动。
    fn overshoot(&mut self, distance: f64) {
        if distance >= PRESS_MOVE_THRESHOLD {
            self.moved = true;
            self.lifted = true;
        }
    }

    /// 按左键的实际状态推进。松手后多等一拍，让窗口服务器送达最后的移动通知。
    fn tick(&mut self, down: bool, can_hold: bool, now: std::time::Instant) -> PressStep {
        if !down {
            return if std::mem::replace(&mut self.released, true) {
                PressStep::Settle
            } else {
                PressStep::Wait
            };
        }
        self.released = false;
        if !self.lifted && can_hold && now.saturating_duration_since(self.started) >= HOLD_TO_LIFT {
            self.lifted = true;
            return PressStep::Lift;
        }
        PressStep::Wait
    }
}

#[derive(Default)]
pub(crate) struct EdgeRuntime {
    state: parking_lot::Mutex<EdgePeekState>,
    #[cfg(any(test, target_os = "macos", target_os = "windows"))]
    drag: parking_lot::Mutex<DragMotionTracker>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    lift: parking_lot::Mutex<DragLift>,
    /// 每次改变桌宠位置的动作都会递增，正在进行的滑动据此让位。
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    motion: AtomicU64,
    /// 松手后的滑动尚未走完，包括被按下打断的。
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    gliding: AtomicBool,
}

/// 本次提起的抬高量，均以窗口高度为单位。
#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(Clone, Copy, Default)]
struct DragLift {
    /// 提起前桌宠已在窗口内抬高多少。
    base: f64,
    /// 提起动作把腰部抬到抓取点的距离，由前端按相机换算后上报。
    grip: f64,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
const MAX_DRAG_RISE: f64 = crate::placement::DRAG_RISE / crate::placement::HEIGHT;
/// 前端放下动作（DRAG_LIFT_EXIT_MS）的时长，走完后窗口才开始滑动，避免两段位移叠加。
#[cfg(any(target_os = "macos", target_os = "windows"))]
const LANDING_MS: u64 = 280;

pub(crate) fn edge_state(app: &tauri::AppHandle) -> EdgePeekState {
    *app.state::<EdgeRuntime>().state.lock()
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn update_edge(app: &tauri::AppHandle, change: impl FnOnce(&mut EdgePeekState)) {
    let next = {
        let runtime = app.state::<EdgeRuntime>();
        let mut current = runtime.state.lock();
        let mut next = *current;
        change(&mut next);
        if std::mem::replace(&mut *current, next) == next {
            return;
        }
        next
    };
    let _ = app.emit_to("pet", "pet:edge-state", next);
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn settle_edge(app: &tauri::AppHandle, position: &WindowPlacement, side: Option<EdgeSide>) {
    let (_, rise) = position.split_rise();
    app.state::<EdgeRuntime>()
        .gliding
        .store(false, Ordering::Relaxed);
    update_edge(app, |edge| {
        *edge = EdgePeekState {
            side,
            dragging: false,
            rise,
            rest_rise: rise,
        };
    });
}

/// 接管桌宠的移动，让正在进行的滑动停下。
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn take_motion(app: &tauri::AppHandle) -> u64 {
    app.state::<EdgeRuntime>()
        .motion
        .fetch_add(1, Ordering::Relaxed)
        + 1
}

#[derive(Debug)]
pub struct PlatformError(tauri::Error);
impl fmt::Display for PlatformError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}
impl std::error::Error for PlatformError {}
impl From<tauri::Error> for PlatformError {
    fn from(value: tauri::Error) -> Self {
        Self(value)
    }
}

pub fn create_pet_window(app: &tauri::AppHandle) -> Result<(), PlatformError> {
    let builder = WebviewWindowBuilder::new(app, "pet", WebviewUrl::App("index.html".into()))
        .title(format!("{}桌宠", crate::settings::DEFAULT_PET_NAME))
        .visible(false)
        .inner_size(
            crate::placement::WINDOW_WIDTH,
            crate::placement::WINDOW_HEIGHT,
        )
        .resizable(false)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false);
    #[cfg(target_os = "macos")]
    let builder = macos::configure(builder);
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    {
        macos::install_input(&window)?;
        macos_power::install(app);
    }
    #[cfg(target_os = "windows")]
    {
        windows::install_input(&window)?;
        windows_power::install(&window)?;
    }
    set_pet_visible(
        app,
        std::env::var("PET_VALIDATION_PHASE").as_deref() != Ok("hidden"),
    )?;
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    start_pointer_sampling(app);
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn route_report(window: &tauri::WebviewWindow) -> Option<serde_json::Value> {
    macos::route_report(window)
}

/// 操作整个桌宠窗口组，调用者不能只隐藏 macOS 的 Canvas 子窗。
pub fn set_pet_visible(app: &tauri::AppHandle, visible: bool) -> tauri::Result<()> {
    flush_placement(app);
    if visible {
        restore_placement(app)?;
    } else {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        app.state::<EdgeRuntime>().drag.lock().reset();
    }
    #[cfg(target_os = "macos")]
    {
        macos::set_visible(visible)?;
    }
    #[cfg(target_os = "windows")]
    if let Some(window) = app.get_webview_window("pet") {
        windows::set_visible(&window, visible)?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window("pet") {
            if visible {
                window.show()?;
            } else {
                window.hide()?;
            }
        }
    }
    playback::set_visible(app, visible);
    crate::tray::sync_visibility(app, visible)?;
    Ok(())
}

pub(crate) fn shutdown_input(_app: &tauri::AppHandle) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(sampler) = _app.try_state::<PointerSampler>() {
        let worker = sampler.0.lock().take();
        if let Some(worker) = worker {
            worker.abort();
            let _ = tauri::async_runtime::block_on(worker);
        }
    }
    #[cfg(target_os = "macos")]
    {
        macos_power::shutdown();
        macos::shutdown_input();
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
struct PointerSampler(parking_lot::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>);

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn start_pointer_sampling(app: &tauri::AppHandle) {
    use crate::windows::PointerTracker;
    use std::time::Duration;
    use tauri::Emitter;

    if [
        "PET_VALIDATION_PHASE",
        "PET_VALIDATION_STATE",
        "PET_VALIDATION_FPS",
        "PET_VALIDATION_DATA_DIR",
        "PET_DIAGNOSTICS_DIR",
    ]
    .into_iter()
    .any(|name| std::env::var_os(name).is_some())
    {
        return;
    }

    let mut playback = app.state::<Playback>().subscribe();
    let handle = app.clone();
    let worker = tauri::async_runtime::spawn(async move {
        let mut tracker = PointerTracker::default();
        let mut revision = None;
        loop {
            let signal = *playback.borrow_and_update();
            if revision != Some(signal.revision) {
                tracker = PointerTracker::default();
                revision = Some(signal.revision);
            }
            if !signal.visible || signal.suspended {
                if playback.changed().await.is_err() {
                    break;
                }
                continue;
            }

            let (tx, rx) = tokio::sync::oneshot::channel();
            let app = handle.clone();
            if handle
                .run_on_main_thread(move || {
                    if tx.is_closed()
                        || app.state::<Playback>().snapshot().revision != signal.revision
                    {
                        return;
                    }
                    #[cfg(target_os = "macos")]
                    let sample = macos::sample_pointer();
                    #[cfg(target_os = "windows")]
                    let sample = app
                        .get_webview_window("pet")
                        .and_then(|window| windows::sample_pointer(&window));
                    let _ = tx.send(sample);
                })
                .is_err()
            {
                break;
            }
            // 只允许一条主线程采样在途，避免窗口拖拽期间累积请求。
            if let Ok(Some(sample)) = rx.await {
                let same_revision = playback.borrow().revision == signal.revision;
                if same_revision && let Some(event) = tracker.update(sample) {
                    let _ = handle.emit_to("pet", "pet:pointer", event);
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(50)) => {}
                changed = playback.changed() => if changed.is_err() { break; }
            }
        }
    });
    app.manage(PointerSampler(parking_lot::Mutex::new(Some(worker))));
}

pub(crate) fn flush_placement(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    if !macos_power::pressing() && macos_power::take_pending_move() {
        finish_drag(app);
    }
    if let Some(state) = app.try_state::<crate::placement::PlacementState>() {
        state.retry_write();
    }
}

pub(crate) fn restore_placement(app: &tauri::AppHandle) -> tauri::Result<()> {
    let (saved, side) = app.state::<PlacementState>().dock();
    place_pet(app, saved, side)
}

pub(crate) fn apply_placement(app: &tauri::AppHandle, saved: WindowPlacement) -> tauri::Result<()> {
    let (previous, side) = app.state::<PlacementState>().dock();
    let side = side.filter(|_| previous.x == saved.x && previous.monitor_id == saved.monitor_id);
    place_pet(app, saved, side)
}

fn place_pet(
    app: &tauri::AppHandle,
    saved: WindowPlacement,
    side: Option<EdgeSide>,
) -> tauri::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(position) = move_pet(app, saved, side)? {
        settle_edge(app, &position, side);
        app.state::<PlacementState>().remember(position, side);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = (app, saved, side);
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn move_pet(
    app: &tauri::AppHandle,
    saved: WindowPlacement,
    side: Option<EdgeSide>,
) -> tauri::Result<Option<WindowPlacement>> {
    take_motion(app);
    let areas = work_areas(app)?;
    let Some(fit) = crate::placement::fit_placement(saved, side, &areas) else {
        return Ok(None);
    };
    let (window, _) = fit.split_rise();
    Ok(set_window(app, &window, &areas, true)?.then_some(fit))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn work_areas(_app: &tauri::AppHandle) -> tauri::Result<Vec<WorkArea>> {
    #[cfg(target_os = "macos")]
    return macos::work_areas();
    #[cfg(target_os = "windows")]
    return windows::work_areas(_app);
}

/// 把窗口放到指定位置，不改动保存的位置。`settled` 表示这是最终位置，应完全留在工作区内。
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn set_window(
    _app: &tauri::AppHandle,
    window: &WindowPlacement,
    areas: &[WorkArea],
    settled: bool,
) -> tauri::Result<bool> {
    let Some(area) = areas
        .iter()
        .find(|area| area.usable() && Some(&area.id) == window.monitor_id.as_ref())
    else {
        return Ok(false);
    };
    #[cfg(target_os = "macos")]
    {
        let _ = settled;
        macos::set_window(area, window)
    }
    #[cfg(target_os = "windows")]
    windows_power::with_programmatic_move(|| windows::set_window(_app, area, window, settled))
}

/// 从窗口当前位置平滑滑到目标。目标立即保存；贴边状态与横向位置立即生效，只有高度是滑过去的。
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn glide_to(
    app: &tauri::AppHandle,
    (target, side): (WindowPlacement, Option<EdgeSide>),
    window: &WindowPlacement,
    rise: f64,
    delay_ms: u64,
) -> tauri::Result<()> {
    let height = target.window_height();
    let (end, end_rise) = target.split_rise();
    let glide = Glide {
        window_y: (window.y, end.y),
        rise: (rise, end_rise),
    };
    let shift = (end.y - window.y)
        .abs()
        .max((end_rise - rise).abs() * height);
    let start = WindowPlacement {
        y: window.y,
        ..end.clone()
    };
    if shift < 1.
        || window.monitor_id != target.monitor_id
        || !set_window(app, &start, &work_areas(app)?, false)?
    {
        return place_pet(app, target, side);
    }
    app.state::<PlacementState>().remember(target.clone(), side);
    app.state::<EdgeRuntime>()
        .gliding
        .store(true, Ordering::Relaxed);
    update_edge(app, |edge| {
        *edge = EdgePeekState {
            side,
            dragging: false,
            rise,
            rest_rise: end_rise,
        };
    });
    let motion = take_motion(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        const STEP: std::time::Duration = std::time::Duration::from_millis(16);
        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
        let started = std::time::Instant::now();
        let duration_ms = glide.duration_ms(height);
        loop {
            let progress = started.elapsed().as_secs_f64() * 1000. / duration_ms;
            let (tx, rx) = tokio::sync::oneshot::channel();
            let handle = app.clone();
            let (end, target) = (end.clone(), target.clone());
            let queued = app.run_on_main_thread(move || {
                if handle.state::<EdgeRuntime>().motion.load(Ordering::Relaxed) != motion {
                    return;
                }
                if progress >= 1. {
                    if let Err(error) = place_pet(&handle, target, side) {
                        eprintln!("桌宠位置更新失败：{error}");
                    }
                    return;
                }
                let (y, rise) = glide.at(progress);
                let next = WindowPlacement { y, ..end };
                let moved =
                    work_areas(&handle).and_then(|areas| set_window(&handle, &next, &areas, false));
                if matches!(moved, Ok(true)) {
                    update_edge(&handle, |edge| edge.rise = rise);
                    let _ = tx.send(());
                } else if let Err(error) = place_pet(&handle, target, side) {
                    eprintln!("桌宠位置更新失败：{error}");
                }
            });
            if queued.is_err() || rx.await.is_err() {
                break;
            }
            tokio::time::sleep(STEP).await;
        }
    });
    Ok(())
}

/// 滑动曾被按下打断时，继续滑到保存的位置。
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn resume_glide(app: &tauri::AppHandle, delay_ms: u64) {
    if !app.state::<EdgeRuntime>().gliding.load(Ordering::Relaxed) {
        return;
    }
    let home = app.state::<PlacementState>().dock();
    let result = capture_window(app).and_then(|captured| match captured {
        Some((window, _)) => glide_to(app, home, &window, edge_state(app).rise, delay_ms),
        None => Ok(()),
    });
    if let Err(error) = result {
        eprintln!("桌宠位置更新失败：{error}");
    }
}

pub(crate) fn undock_pet_edge(app: &tauri::AppHandle) -> tauri::Result<bool> {
    let state = edge_state(app);
    let Some(side) = state.side.filter(|_| !state.dragging) else {
        return Ok(false);
    };
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let (window, area) = capture_window(app)?
            .ok_or_else(|| std::io::Error::other("暂时无法获取桌宠所在的工作区"))?;
        let ctx = crate::placement::desktop_context_for(window.raised(state.rise), &[area])
            .ok_or_else(|| std::io::Error::other("暂时无法获取桌宠所在的工作区"))?;
        crate::autonomy::interrupt_user_activity(app);
        let target = crate::placement::undocked_placement(ctx, side);
        glide_to(app, (target, None), &window, state.rise, 0)?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = side;
    Ok(edge_state(app).side.is_none())
}

/// 沿着已吸附的屏幕侧边平滑滑动换高度（捉迷藏被抓包后偷偷溜到旁边继续藏）。
pub(crate) async fn reposition_pet_edge(
    app: &tauri::AppHandle,
    delta_y: f64,
) -> tauri::Result<bool> {
    let state = edge_state(app);
    let Some(side) = state.side.filter(|_| !state.dragging) else {
        return Ok(false);
    };
    let Some((ctx, start_y)) = pet_context(app).await else {
        return Ok(false);
    };
    let Some(target) = crate::placement::repositioned_edge_placement(ctx, side, start_y, delta_y)
    else {
        return Ok(false);
    };
    let end_y = target.y;

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        const STEPS: u32 = 12;
        for step in 1..=STEPS {
            let t = f64::from(step) / f64::from(STEPS);
            // Smoothstep 缓入缓出，贴边悄悄滑走
            let eased = t * t * (3.0 - 2.0 * t);
            let mut next = target.clone();
            next.y = start_y + (end_y - start_y) * eased;
            let persist = step == STEPS;
            let handle = app.clone();
            let (tx, rx) = tokio::sync::oneshot::channel();
            if app
                .run_on_main_thread(move || {
                    let current = edge_state(&handle);
                    if tx.is_closed() || current.dragging || current.side != Some(side) {
                        let _ = tx.send(false);
                        return;
                    }
                    let moved = move_pet(&handle, next, Some(side)).ok().flatten();
                    if let Some(ref pos) = moved {
                        settle_edge(&handle, pos, Some(side));
                    }
                    if persist && let Some(ref pos) = moved {
                        handle
                            .state::<PlacementState>()
                            .remember(pos.clone(), Some(side));
                    }
                    let _ = tx.send(moved.is_some());
                })
                .is_err()
            {
                return Ok(false);
            }
            let ok = tokio::time::timeout(std::time::Duration::from_millis(300), rx)
                .await
                .ok()
                .and_then(|res| res.ok())
                .unwrap_or(false);
            if !ok {
                return Ok(false);
            }
            if step < STEPS {
                tokio::time::sleep(std::time::Duration::from_millis(26)).await;
            }
        }
        Ok(true)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (start_y, end_y);
        Ok(false)
    }
}

/// 查询当前显示器工作区和桌宠逻辑坐标，供自主活动规划使用。
pub(crate) async fn desktop_context(
    app: &tauri::AppHandle,
) -> Option<crate::placement::DesktopContext> {
    pet_context(app).await.map(|(ctx, _)| ctx)
}

/// 当前工作区，以及未经夹取的桌宠高度（贴边时可为负）。
async fn pet_context(app: &tauri::AppHandle) -> Option<(crate::placement::DesktopContext, f64)> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let context = capture_window(&handle)
                .ok()
                .flatten()
                .and_then(|(window, area)| {
                    let pet = window.raised(edge_state(&handle).rise);
                    let y = pet.y;
                    crate::placement::desktop_context_for(pet, &[area]).map(|ctx| (ctx, y))
                });
            let _ = tx.send(context);
        })
        .ok()?;
        tokio::time::timeout(std::time::Duration::from_millis(500), rx)
            .await
            .ok()
            .and_then(|res| res.ok())
            .flatten()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        None
    }
}

/// 平滑移动桌宠窗口一步。`persist` 为 false 时仅更新窗口位置，不频繁写盘；
/// 移动结束时以 `persist = true` 写入最终位置。
pub(crate) async fn step_placement(
    app: &tauri::AppHandle,
    target: WindowPlacement,
    persist: bool,
    activity_generation: u64,
) -> Option<WindowPlacement> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let app_handle = app.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        if app
            .run_on_main_thread(move || {
                let edge = edge_state(&app_handle);
                if tx.is_closed()
                    || edge.dragging
                    || edge.side.is_some()
                    || !crate::autonomy::is_current_activity(&app_handle, activity_generation)
                {
                    return;
                }
                let moved = move_pet(&app_handle, target, None).ok().flatten();
                if let Some(ref pos) = moved {
                    settle_edge(&app_handle, pos, None);
                }
                if persist && let Some(ref pos) = moved {
                    app_handle
                        .state::<PlacementState>()
                        .remember(pos.clone(), None);
                }
                let _ = tx.send(moved);
            })
            .is_err()
        {
            return None;
        }
        tokio::time::timeout(std::time::Duration::from_millis(500), rx)
            .await
            .ok()
            .and_then(|res| res.ok())
            .flatten()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, target, persist, activity_generation);
        None
    }
}

/// 窗口当前位置及桌宠所在的工作区。窗口可能大半落在另一块屏幕上，因此按桌宠腰部判断归属。
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn capture_window(app: &tauri::AppHandle) -> tauri::Result<Option<(WindowPlacement, WorkArea)>> {
    let lift = app.state::<EdgeRuntime>().lift.lock().grip;
    let waist = crate::placement::WAIST - edge_state(app).rise - lift;
    #[cfg(target_os = "macos")]
    return macos::capture_placement(waist);
    #[cfg(target_os = "windows")]
    return windows::capture_placement(app, waist);
}

/// 提起桌宠并跟随窗口移动。松手前一律保持提起，是否吸附到屏幕边缘留到松手时判断。
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn preview_drag(app: &tauri::AppHandle) {
    let current = edge_state(app);
    if !current.dragging {
        take_motion(app);
        *app.state::<EdgeRuntime>().lift.lock() = DragLift {
            base: current.rise,
            grip: 0.,
        };
    }
    let motion = capture_window(app).ok().flatten().and_then(|(raw, _)| {
        app.state::<EdgeRuntime>()
            .drag
            .lock()
            .record(&raw, std::time::Instant::now())
    });
    update_edge(app, |edge| {
        edge.side = None;
        edge.dragging = true;
        edge.rest_rise = edge.rise;
    });
    if let Some(event) = motion {
        let _ = app.emit_to("pet", "pet:drag-move", event);
    }
}

/// 窗口顶住工作区上缘后，桌宠改为在窗口内继续跟随鼠标。`distance` 以窗口高度为单位。
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn follow_overshoot(app: &tauri::AppHandle, distance: f64) {
    let base = app.state::<EdgeRuntime>().lift.lock().base;
    update_edge(app, |edge| {
        if edge.dragging {
            edge.rise = (base + distance).min(MAX_DRAG_RISE);
            edge.rest_rise = edge.rise;
        }
    });
}

/// 前端提起桌宠后上报腰部被抬高的距离，松手时计入落点。
pub(crate) fn report_drag_lift(app: &tauri::AppHandle, lift: f64) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if edge_state(app).dragging && lift.is_finite() {
        app.state::<EdgeRuntime>().lift.lock().grip = lift.clamp(0., MAX_DRAG_RISE);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = (app, lift);
}

/// 结算落点。松手后迟到的移动会再结算一次：此时提起的高度已并入 `rise`，不会重复计入。
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn finish_drag(app: &tauri::AppHandle) -> Option<EdgeSide> {
    let runtime = app.state::<EdgeRuntime>();
    runtime.drag.lock().reset();
    let result = capture_window(app).and_then(|captured| {
        let grip = std::mem::take(&mut runtime.lift.lock().grip);
        let rise = (edge_state(app).rise + grip).min(MAX_DRAG_RISE);
        let Some((window, area)) = captured else {
            return Ok(());
        };
        let home = app.state::<PlacementState>().dock();
        let target = crate::placement::release_placement(home, Some((&window, &area)), rise);
        glide_to(app, target, &window, rise, LANDING_MS)
    });
    if let Err(error) = result {
        eprintln!("桌宠位置更新失败：{error}");
    }
    let (_, side) = app.state::<PlacementState>().dock();
    update_edge(app, |edge| {
        edge.side = side;
        edge.dragging = false;
    });
    side
}

/// 松手：通知前端放下桌宠。只是原地提起又放下时，位置与贴边状态保持原样。
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn end_drag(app: &tauri::AppHandle, moved: bool) {
    let edge = if moved {
        finish_drag(app)
    } else {
        let runtime = app.state::<EdgeRuntime>();
        runtime.drag.lock().reset();
        let base = std::mem::take(&mut *runtime.lift.lock()).base;
        let home = app.state::<PlacementState>().dock();
        let (home, side) = crate::placement::release_placement(home, None, base);
        update_edge(app, |edge| {
            *edge = EdgePeekState {
                side,
                dragging: false,
                rise: base,
                rest_rise: home.split_rise().1,
            };
        });
        resume_glide(app, LANDING_MS);
        side
    };
    let _ = app.emit_to(
        "pet",
        "pet:drag-end",
        serde_json::json!({ "edge": edge, "moved": moved }),
    );
}

/// WebView 报告左键按住未动，返回是否已提起。macOS 由原生输入代理自行跟踪按压。
pub(crate) fn begin_hold(window: &tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "windows")]
    {
        let on_bubble =
            windows::sample_pointer(window).is_some_and(|sample| sample.hovering_bubble);
        if on_bubble || !windows::button_down() {
            return false;
        }
        let app = window.app_handle();
        crate::autonomy::interrupt_user_activity(app);
        preview_drag(app);
        watch_release(app.clone());
        true
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        false
    }
}

/// 按住后可能从未进入系统的移动循环，此时没有结束消息，需自行等待松手。
#[cfg(target_os = "windows")]
fn watch_release(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut released = false;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(16)).await;
            let (tx, rx) = tokio::sync::oneshot::channel();
            let handle = app.clone();
            let queued = app.run_on_main_thread(move || {
                // 已由移动循环结算。
                if !edge_state(&handle).dragging {
                    return;
                }
                let up = !windows::button_down() && !windows_power::moving();
                if up && released {
                    end_drag(&handle, false);
                } else {
                    let _ = tx.send(up);
                }
            });
            match (queued, rx.await) {
                (Ok(()), Ok(up)) => released = up,
                _ => break,
            }
        }
    });
}

pub(crate) fn update_hit_region(
    window: &tauri::WebviewWindow,
    frame: &pet_core::pet_package::FrameRect,
    mask: crate::windows::AlphaMask,
    pet_mask: Option<crate::windows::AlphaMask>,
    bubble_input: Option<crate::windows::BubbleInput>,
) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        macos::update_hit_region(frame, mask, pet_mask, bubble_input)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = frame;
        windows::update_hit_region(window, mask, pet_mask, bubble_input)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, frame, mask, pet_mask, bubble_input);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn placement(x: f64, y: f64, monitor_id: &str) -> WindowPlacement {
        WindowPlacement {
            x,
            y,
            scale: 1.0,
            monitor_id: Some(monitor_id.into()),
        }
    }

    #[test]
    fn press_lifts_on_hold_and_stays_lifted_until_release() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut press = Press::new((100.0, 100.0), start);

        assert_eq!(press.tick(true, true, at(100)), PressStep::Wait);
        assert!(!press.lifted);
        assert_eq!(press.tick(true, true, at(150)), PressStep::Lift);
        // 提起后一直不动也不会放下，更不会重复提起。
        assert_eq!(press.tick(true, true, at(10_000)), PressStep::Wait);
        assert!(press.lifted && !press.moved);

        assert_eq!(press.tick(false, true, at(10_016)), PressStep::Wait);
        assert_eq!(press.tick(false, true, at(10_032)), PressStep::Settle);
    }

    #[test]
    fn press_moves_lift_immediately_but_jitter_and_bubble_holds_do_not() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);

        let mut drag = Press::new((0.0, 0.0), start);
        assert!(!drag.move_to((1.0, 1.0)));
        assert!(drag.move_to((3.0, 0.0)));
        assert!(drag.lifted);
        // 移回原位仍属于同一次拖动。
        assert!(drag.move_to((0.0, 0.0)));
        assert_eq!(drag.tick(true, true, at(2_000)), PressStep::Wait);

        let mut bubble = Press::new((0.0, 0.0), start);
        assert_eq!(bubble.tick(true, false, at(2_000)), PressStep::Wait);
        assert!(!bubble.lifted);

        // 单帧误报的松开不会结束按压。
        assert_eq!(bubble.tick(false, false, at(2_016)), PressStep::Wait);
        assert_eq!(bubble.tick(true, false, at(2_032)), PressStep::Wait);
        assert_eq!(bubble.tick(false, false, at(2_048)), PressStep::Wait);
        assert_eq!(bubble.tick(false, false, at(2_064)), PressStep::Settle);
    }

    #[test]
    fn press_counts_as_a_drag_when_the_window_is_stuck_at_the_top() {
        let start = Instant::now();
        let mut press = Press::new((0.0, 0.0), start);
        press.overshoot(1.0);
        assert!(!press.moved);
        press.overshoot(3.0);
        assert!(press.moved && press.lifted);
    }

    #[test]
    fn drag_motion_tracker_anchors_throttles_accumulates_and_resets_across_monitors() {
        let mut tracker = DragMotionTracker::default();
        let start = Instant::now();

        // 首次采样只建立锚点，不产生虚假位移。
        assert_eq!(tracker.record(&placement(100.0, 200.0, "m1"), start), None);

        // 节流窗口内的位移累积，窗口到达后一次性上报完整偏移。
        assert_eq!(
            tracker.record(
                &placement(112.0, 204.0, "m1"),
                start + Duration::from_millis(10)
            ),
            None
        );
        assert_eq!(
            tracker.record(
                &placement(130.0, 195.0, "m1"),
                start + Duration::from_millis(25)
            ),
            Some(DragMoveEvent { dx: 30.0, dy: -5.0 })
        );

        // 小于最小距离阈值不发送。
        assert_eq!(
            tracker.record(
                &placement(130.4, 195.4, "m1"),
                start + Duration::from_millis(60)
            ),
            None
        );

        // 跨屏切换时重置锚点，避免不同显示器坐标系产生巨幅速度尖峰。
        assert_eq!(
            tracker.record(
                &placement(12.0, 40.0, "m2"),
                start + Duration::from_millis(90)
            ),
            None
        );
        assert_eq!(
            tracker.record(
                &placement(28.0, 46.0, "m2"),
                start + Duration::from_millis(120)
            ),
            Some(DragMoveEvent { dx: 16.0, dy: 6.0 })
        );

        tracker.reset();
        assert_eq!(
            tracker.record(
                &placement(500.0, 500.0, "m2"),
                start + Duration::from_millis(160)
            ),
            None
        );
    }
}
