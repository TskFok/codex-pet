//! 持久位置为目标显示器工作区左上角的逻辑偏移。只在同一显示器内做 DPI 换算。
use pet_core::{AppPaths, StorageError, paths};
use serde::{Deserialize, Serialize};
use std::{fs::OpenOptions, io::Read};

/// 桌宠的定位框（未缩放的逻辑像素）。位置、贴边、抬高量与归一化坐标都以它为准，
/// 本模块所说的“窗口”均指定位框。
pub const WIDTH: f64 = 240.;
pub const HEIGHT: f64 = 440.;
/// 实际窗口在定位框左右与下方多留的透明边，让伸出定位框的尾巴、裙摆完整显示。
/// 上方不留：定位框上部本就空着，而且窗口上缘不能越过菜单栏。与前端 pet-frame.ts 一致。
pub const SIDE_BLEED: f64 = 80.;
pub const BOTTOM_BLEED: f64 = 32.;
pub const WINDOW_WIDTH: f64 = WIDTH + 2. * SIDE_BLEED;
pub const WINDOW_HEIGHT: f64 = HEIGHT + BOTTOM_BLEED;

/// 定位框在实际窗口中的范围，单位与传入的窗口尺寸相同，原点为窗口左上角。
#[cfg(any(test, target_os = "macos", target_os = "windows"))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct FrameInWindow {
    pub left: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg(any(test, target_os = "macos", target_os = "windows"))]
impl FrameInWindow {
    pub fn of(window_width: f64, window_height: f64) -> Self {
        Self {
            left: window_width * SIDE_BLEED / WINDOW_WIDTH,
            width: window_width * WIDTH / WINDOW_WIDTH,
            height: window_height * HEIGHT / WINDOW_HEIGHT,
        }
    }
}

/// 贴边时桌宠最多在窗口内抬高多少（未缩放的逻辑像素）。桌宠平时只占窗口底部，抬到这里时
/// 头顶刚好贴近窗口上缘。窗口本身不移出工作区：macOS 会把它压回菜单栏下方，上方有另一块
/// 屏幕时还会按窗口的多数面积改判所属显示器。
pub const DOCK_RISE: f64 = 236.;
/// 提起时允许的最大抬高。此时头与四肢垂在腰部以下，比站立时多出一些余量。
pub const DRAG_RISE: f64 = 270.;
/// 站立时腰部离窗口上缘的距离，以窗口高度为单位。
pub(crate) const WAIST: f64 = 0.75;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeSide {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgePeekState {
    pub side: Option<EdgeSide>,
    pub dragging: bool,
    /// 桌宠此刻在窗口内的抬高量，以窗口高度为单位。
    pub rise: f64,
    /// 抬高量将要停下的值，气泡据此选择放在桌宠上方还是下方。
    pub rest_rise: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowPlacement {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub monitor_id: Option<String>,
}

impl Default for WindowPlacement {
    fn default() -> Self {
        Self {
            x: 120.,
            y: 180.,
            scale: 1.,
            monitor_id: None,
        }
    }
}

/// 平台提供的屏幕坐标和工作区尺寸，以目标屏幕像素计。不能跨屏比较不同坐标系的原点。
pub struct WorkArea {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale_factor: f64,
}
impl WorkArea {
    pub(crate) fn usable(&self) -> bool {
        [self.width, self.height, self.scale_factor]
            .into_iter()
            .all(|n| n.is_finite() && n > 0.)
    }
    pub fn capture(&self, x: f64, y: f64, scale: f64) -> WindowPlacement {
        WindowPlacement {
            x: (x - self.x) / self.scale_factor,
            y: (y - self.y) / self.scale_factor,
            scale,
            monitor_id: Some(self.id.clone()),
        }
    }
    pub fn position(&self, p: &WindowPlacement) -> (f64, f64) {
        (
            self.x + p.x * self.scale_factor,
            self.y + p.y * self.scale_factor,
        )
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct DesktopContext {
    pub placement: WindowPlacement,
    pub work_area_width: f64,
    pub work_area_height: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl WindowPlacement {
    /// 窗口高度（逻辑像素）。抬高量以它为单位传给前端，缩放后无需换算。
    pub(crate) fn window_height(&self) -> f64 {
        HEIGHT * self.scale
    }

    /// 桌宠位置拆成窗口位置与窗口内的抬高量：贴边时 `y` 可为负，超出的部分由桌宠在窗口内上移。
    pub(crate) fn split_rise(&self) -> (WindowPlacement, f64) {
        let window = WindowPlacement {
            y: self.y.max(0.),
            ..self.clone()
        };
        (window, (-self.y).max(0.) / self.window_height())
    }

    /// 窗口位置加上窗口内的抬高量，还原桌宠位置。
    pub(crate) fn raised(&self, rise: f64) -> WindowPlacement {
        WindowPlacement {
            y: self.y - rise * self.window_height(),
            ..self.clone()
        }
    }
}

/// 列表首项为主显示器。短时没有工作区时沿用原位置，等待下次显示器事件。
pub fn clamp_placement(mut value: WindowPlacement, monitors: &[WorkArea]) -> WindowPlacement {
    let usable = monitors.iter().filter(|area| area.usable());
    let Some(area) = usable
        .clone()
        .find(|area| Some(&area.id) == value.monitor_id.as_ref())
        .or_else(|| usable.into_iter().next())
    else {
        return value;
    };
    let width = area.width / area.scale_factor;
    let height = area.height / area.scale_factor;
    if !value.scale.is_finite() || value.scale <= 0. {
        value.scale = 1.;
    }
    value.scale = value.scale.min(width / WIDTH).min(height / HEIGHT);
    value.x = value.x.max(0.).min((width - WIDTH * value.scale).max(0.));
    value.y = value.y.max(0.).min((height - HEIGHT * value.scale).max(0.));
    value.monitor_id = Some(area.id.clone());
    value
}

pub fn desktop_context_for(
    value: WindowPlacement,
    monitors: &[WorkArea],
) -> Option<DesktopContext> {
    let fit = clamp_placement(value, monitors);
    let area = monitors
        .iter()
        .find(|area| area.usable() && Some(&area.id) == fit.monitor_id.as_ref())?;
    let work_area_width = area.width / area.scale_factor;
    let work_area_height = area.height / area.scale_factor;
    let max_x = (work_area_width - WIDTH * fit.scale).max(0.);
    let max_y = (work_area_height - HEIGHT * fit.scale).max(0.);
    Some(DesktopContext {
        placement: fit,
        work_area_width,
        work_area_height,
        max_x,
        max_y,
    })
}

/// 桌宠可停的位置。贴边时允许 `y` 为负，头部可到工作区顶端附近；其余情况仍整窗留在工作区内。
pub(crate) fn fit_placement(
    value: WindowPlacement,
    side: Option<EdgeSide>,
    monitors: &[WorkArea],
) -> Option<WindowPlacement> {
    let y = value.y;
    let ctx = desktop_context_for(value, monitors)?;
    Some(match side {
        Some(side) => docked_placement(ctx, side, y),
        None => ctx.placement,
    })
}

/// 松手时桌宠应停在哪里。真正拖动过才按看到的高度落下；原地提起又放下则回到原处。
/// `rise` 为松手瞬间桌宠在窗口内的抬高量，含提起动作抬高的部分。
pub(crate) fn release_placement(
    home: (WindowPlacement, Option<EdgeSide>),
    dropped: Option<(&WindowPlacement, &WorkArea)>,
    rise: f64,
) -> (WindowPlacement, Option<EdgeSide>) {
    let Some((window, area)) = dropped else {
        return home;
    };
    let seen = window.raised(rise);
    match snap_edge_placement(seen.clone(), area) {
        Some((side, target)) => (target, Some(side)),
        None => (clamp_placement(seen, std::slice::from_ref(area)), None),
    }
}

/// 窗口被挡在工作区顶端、鼠标却继续向上时，两者拉开的距离（逻辑像素）。
#[cfg(any(test, target_os = "macos", target_os = "windows"))]
pub(crate) fn drag_overshoot(intended_top: f64, window_top: f64) -> f64 {
    if window_top.abs() <= 1. {
        (window_top - intended_top).max(0.)
    } else {
        0.
    }
}

/// 松手后把窗口和窗口内的抬高量平滑移到目标。两者同步变化，桌宠在屏幕上的位置由差值决定。
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Glide {
    pub window_y: (f64, f64),
    pub rise: (f64, f64),
}

impl Glide {
    /// 距离越长用时越久，让窗口与画面之间一两帧的时差看不出来。
    pub fn duration_ms(&self, window_height: f64) -> f64 {
        let shift = (self.window_y.1 - self.window_y.0).abs() / window_height;
        let rise = (self.rise.1 - self.rise.0).abs();
        (260. + 2.2 * HEIGHT * shift.max(rise)).min(800.)
    }

    pub fn at(&self, progress: f64) -> (f64, f64) {
        let t = progress.clamp(0., 1.);
        let eased = t * t * (3. - 2. * t);
        let lerp = |(from, to): (f64, f64)| from + (to - from) * eased;
        (lerp(self.window_y), lerp(self.rise))
    }
}

fn edge_threshold(ctx: &DesktopContext) -> f64 {
    (24. * ctx.placement.scale).max(16.).min(ctx.max_x / 3.)
}

/// 先根据未裁剪的横坐标判定吸附，再用工作区内的位置对齐窗口。
pub fn snap_edge_placement(
    raw: WindowPlacement,
    area: &WorkArea,
) -> Option<(EdgeSide, WindowPlacement)> {
    if raw.monitor_id.as_ref() != Some(&area.id) || !raw.x.is_finite() {
        return None;
    }
    let (x, y) = (raw.x, raw.y);
    let ctx = desktop_context_for(raw, std::slice::from_ref(area))?;
    if ctx.max_x <= 0. {
        return None;
    }
    let threshold = edge_threshold(&ctx);
    let side = if x <= threshold {
        EdgeSide::Left
    } else if x >= ctx.max_x - threshold {
        EdgeSide::Right
    } else {
        return None;
    };
    Some((side, docked_placement(ctx, side, y)))
}

/// 贴边桌宠的纵向范围。
fn docked_range(ctx: &DesktopContext) -> (f64, f64) {
    (-DOCK_RISE * ctx.placement.scale, ctx.max_y)
}

pub(crate) fn docked_placement(mut ctx: DesktopContext, side: EdgeSide, y: f64) -> WindowPlacement {
    let (min_y, max_y) = docked_range(&ctx);
    ctx.placement.y = y.max(min_y).min(max_y);
    ctx.placement.x = match side {
        EdgeSide::Left => 0.,
        EdgeSide::Right => ctx.max_x,
    };
    ctx.placement
}

pub(crate) fn undocked_placement(mut ctx: DesktopContext, side: EdgeSide) -> WindowPlacement {
    let offset = (edge_threshold(&ctx) + 40. * ctx.placement.scale).min(ctx.max_x / 2.);
    ctx.placement.x = match side {
        EdgeSide::Left => offset,
        EdgeSide::Right => ctx.max_x - offset,
    };
    ctx.placement
}

/// 沿着已吸附的屏幕侧边垂直滑动换位（捉迷藏被抓包后偷偷换个高度再躲）。
/// 若请求方向空间不足，自动向反方向折返，保证有明显位移且头部始终停留在工作区内。
pub(crate) fn repositioned_edge_placement(
    ctx: DesktopContext,
    side: EdgeSide,
    current_y: f64,
    delta_y: f64,
) -> Option<WindowPlacement> {
    let (min_y, max_y) = docked_range(&ctx);
    if !delta_y.is_finite() || !current_y.is_finite() || max_y - min_y < 40. {
        return None;
    }
    let current_y = current_y.clamp(min_y, max_y);
    let step = delta_y.abs().clamp(72., 220.) * ctx.placement.scale.clamp(0.75, 1.5);
    let preferred_sign = if delta_y < 0. { -1. } else { 1. };
    let primary = (current_y + preferred_sign * step).clamp(min_y, max_y);
    let fallback = (current_y - preferred_sign * step).clamp(min_y, max_y);
    let next_y = if (primary - current_y).abs() >= (fallback - current_y).abs() {
        primary
    } else {
        fallback
    };
    if (next_y - current_y).abs() < 24. {
        return None;
    }
    Some(docked_placement(ctx, side, next_y))
}

#[derive(Default, Serialize, Deserialize, PartialEq)]
pub(crate) struct SavedPlacement {
    #[serde(flatten)]
    pub position: WindowPlacement,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<EdgeSide>,
}

pub(crate) fn load(paths: &AppPaths) -> Result<WindowPlacement, StorageError> {
    Ok(load_saved(paths)?.position)
}

pub(crate) fn load_saved(paths: &AppPaths) -> Result<SavedPlacement, StorageError> {
    paths.prepare_root()?;
    let path = paths.root.join("placement.json");
    let file = match paths::open_regular(&path, OpenOptions::new().read(true)) {
        Err(StorageError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(SavedPlacement::default());
        }
        result => result?,
    };
    let mut data = Vec::new();
    file.take(4097).read_to_end(&mut data)?;
    if data.len() > 4096 {
        return Err(StorageError::InvalidData("窗口位置太长"));
    }
    serde_json::from_slice(&data).map_err(|_| StorageError::InvalidData("窗口位置无效"))
}

fn save(paths: &AppPaths, value: &SavedPlacement) -> Result<(), StorageError> {
    paths.prepare_root()?;
    let data = serde_json::to_vec(value).map_err(|_| StorageError::InvalidData("窗口位置无效"))?;
    paths::atomic_write(&paths.root.join("placement.json"), ".placement-", &data)?;
    paths::sync_directory(&paths.root)
}

struct StoredPlacement {
    current: SavedPlacement,
    dirty: bool,
}
pub(crate) struct PlacementState(parking_lot::Mutex<StoredPlacement>);

fn persist(value: &SavedPlacement) -> Result<(), StorageError> {
    crate::notification_paths().and_then(|paths| save(&paths, value))
}

impl PlacementState {
    pub fn new(value: SavedPlacement) -> Self {
        Self(parking_lot::Mutex::new(StoredPlacement {
            current: value,
            dirty: false,
        }))
    }
    pub fn current(&self) -> WindowPlacement {
        self.0.lock().current.position.clone()
    }
    pub fn dock(&self) -> (WindowPlacement, Option<EdgeSide>) {
        let state = self.0.lock();
        (state.current.position.clone(), state.current.edge)
    }
    pub fn remember(&self, position: WindowPlacement, edge: Option<EdgeSide>) {
        self.remember_with(SavedPlacement { position, edge }, persist);
    }
    fn remember_with(
        &self,
        value: SavedPlacement,
        write: impl FnOnce(&SavedPlacement) -> Result<(), StorageError>,
    ) {
        let mut placement = self.0.lock();
        if placement.current != value {
            placement.current = value;
            placement.dirty = true;
        }
        placement.flush(write);
    }
    pub fn retry_write(&self) {
        self.0.lock().flush(persist);
    }
}

impl StoredPlacement {
    fn flush(&mut self, write: impl FnOnce(&SavedPlacement) -> Result<(), StorageError>) {
        if self.dirty {
            match write(&self.current) {
                Ok(()) => self.dirty = false,
                Err(error) => eprintln!("保存桌宠位置失败：{error}"),
            }
        }
    }
}

#[cfg(test)]
mod persistence_tests {
    use super::*;

    #[test]
    fn same_position_is_retried_after_failed_atomic_publish() {
        let temp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&temp.path().canonicalize().unwrap().join("app"));
        paths.prepare_root().unwrap();
        let state = PlacementState::new(SavedPlacement::default());
        let target = WindowPlacement {
            x: 85.,
            ..WindowPlacement::default()
        };
        let path = paths.root.join("placement.json");
        std::fs::create_dir(&path).unwrap();
        let write = |value: &SavedPlacement| save(&paths, value);
        let saved = || SavedPlacement {
            position: target.clone(),
            edge: Some(EdgeSide::Left),
        };
        state.remember_with(saved(), write);
        assert_eq!(state.current(), target);
        std::fs::remove_dir(&path).unwrap();
        state.remember_with(saved(), write);
        assert_eq!(load(&paths).unwrap(), target);
        assert_eq!(load_saved(&paths).unwrap().edge, Some(EdgeSide::Left));
    }

    #[test]
    fn reads_legacy_placements_and_undocks_beyond_the_snap_zone() {
        let saved: SavedPlacement =
            serde_json::from_str(r#"{"x":0,"y":120,"scale":1,"monitorId":"display"}"#).unwrap();
        assert_eq!(saved.position.x, 0.);
        assert_eq!(saved.edge, None);

        for width in [242., 1920.] {
            let area = WorkArea {
                id: "display".into(),
                x: 0.,
                y: 0.,
                width,
                height: 1000.,
                scale_factor: 1.,
            };
            for side in [EdgeSide::Left, EdgeSide::Right] {
                let ctx = desktop_context_for(saved.position.clone(), std::slice::from_ref(&area))
                    .unwrap();
                let restored = docked_placement(ctx.clone(), side, 120.);
                assert_eq!(snap_edge_placement(restored, &area).unwrap().0, side);
                assert!(snap_edge_placement(undocked_placement(ctx, side), &area).is_none());
            }
        }
    }

    #[test]
    fn repositions_along_docked_edge_and_flips_direction_near_bounds() {
        let area = WorkArea {
            id: "display".into(),
            x: 0.,
            y: 0.,
            width: 1440.,
            height: 900.,
            scale_factor: 1.,
        };
        let ctx = desktop_context_for(
            WindowPlacement {
                monitor_id: Some("display".into()),
                ..WindowPlacement::default()
            },
            std::slice::from_ref(&area),
        )
        .unwrap();
        // 仍有空间时可以躲到顶端附近，窗口位置之外的部分由桌宠在窗口内上移
        let moved = repositioned_edge_placement(ctx.clone(), EdgeSide::Left, 10., -140.).unwrap();
        assert_eq!((moved.x, moved.y), (0., -130.));

        // 已在顶端时即便请求向上也会自动折返向下滑动，且保持贴齐左边缘
        let moved =
            repositioned_edge_placement(ctx.clone(), EdgeSide::Left, -DOCK_RISE, -140.).unwrap();
        assert_eq!((moved.x, moved.y), (0., 140. - DOCK_RISE));

        let moved = repositioned_edge_placement(ctx.clone(), EdgeSide::Right, 450., 140.).unwrap();
        assert_eq!(moved.x, ctx.max_x);
        assert!(moved.y < 360.);
    }

    #[test]
    fn the_frame_sits_inside_the_larger_window_at_any_scale() {
        for scale in [0.75, 1., 2.] {
            let frame = FrameInWindow::of(WINDOW_WIDTH * scale, WINDOW_HEIGHT * scale);
            assert_eq!(frame.left, SIDE_BLEED * scale);
            assert_eq!(frame.width, WIDTH * scale);
            assert!((frame.height - HEIGHT * scale).abs() < 1e-9);
        }
    }

    fn display(scale_factor: f64) -> WorkArea {
        WorkArea {
            id: "display".into(),
            x: 0.,
            y: 33. * scale_factor,
            width: 1512. * scale_factor,
            height: 949. * scale_factor,
            scale_factor,
        }
    }

    fn at(x: f64, y: f64, scale: f64) -> WindowPlacement {
        WindowPlacement {
            x,
            y,
            scale,
            monitor_id: Some("display".into()),
        }
    }

    #[test]
    fn only_docked_pets_may_rise_above_the_window() {
        let areas = [display(2.)];
        for scale in [0.75, 1., 1.5] {
            let fit = |x, y, side| fit_placement(at(x, y, scale), side, &areas).unwrap();
            let left = fit(30., -9999., Some(EdgeSide::Left));
            assert_eq!((left.x, left.y), (0., -DOCK_RISE * scale));
            let (window, rise) = left.split_rise();
            assert_eq!(window.y, 0.);
            assert!((rise - DOCK_RISE / HEIGHT).abs() < 1e-12);
            assert!((window.raised(rise).y - left.y).abs() < 1e-9);

            assert_eq!(fit(500., -100., None).y, 0.);
            assert_eq!(fit(500., -100., None).split_rise().1, 0.);
            // 下边界与非贴边时一致。
            let bottom = fit(0., 9999., Some(EdgeSide::Right));
            assert_eq!(bottom.y, 949. - HEIGHT * scale);
            assert_eq!(bottom.split_rise().1, 0.);
        }
        assert_eq!(
            fit_placement(at(0., f64::NAN, 1.), Some(EdgeSide::Left), &areas)
                .unwrap()
                .y,
            -DOCK_RISE
        );
        // 自主活动用的范围不受影响。
        let ctx = desktop_context_for(at(0., -200., 1.), &areas).unwrap();
        assert_eq!((ctx.placement.y, ctx.max_y), (0., 949. - HEIGHT));
    }

    #[test]
    fn released_pets_stay_where_they_were_seen() {
        for scale in [0.75, 1., 1.5] {
            let area = display(2.);
            let lift = 40. / HEIGHT;
            let home = || (at(500., 300., scale), None);
            let release = |window: &WindowPlacement, rise| {
                release_placement(home(), Some((window, &area)), rise)
            };

            let (free, side) = release(&at(600., 200., scale), lift);
            assert_eq!((side, free.x), (None, 600.));
            assert!((free.y - (200. - 40. * scale)).abs() < 1e-9);

            // 贴边时同样计入，且能越过窗口上限；非贴边落在上方则退回工作区内。
            let (docked, side) = release(&at(3., 10., scale), lift);
            assert_eq!((side, docked.x), (Some(EdgeSide::Left), 0.));
            assert!((docked.y - (10. - 40. * scale)).abs() < 1e-9);
            assert_eq!(release(&at(600., 10., scale), lift).0.y, 0.);
            assert_eq!(release(&at(0., 0., scale), 1.).0.y, -DOCK_RISE * scale);

            // 松手后迟到的移动会再结算一次：抬高量已并入当前状态，结果不变。
            let (window, rise) = docked.split_rise();
            let (again, side) = release(&window, rise);
            assert_eq!(side, Some(EdgeSide::Left));
            assert!((again.y - docked.y).abs() < 1e-9);
        }
    }

    #[test]
    fn lifting_in_place_never_drifts() {
        let home = (at(0., -120., 1.), Some(EdgeSide::Left));
        for _ in 0..5 {
            assert_eq!(release_placement(home.clone(), None, 0.5), home);
        }
    }

    #[test]
    fn glide_keeps_the_pet_still_while_the_window_catches_up() {
        let glide = Glide {
            window_y: (200., 160.),
            rise: (40. / HEIGHT, 0.),
        };
        for step in 0..=20 {
            let (y, rise) = glide.at(f64::from(step) / 20.);
            assert!((y - rise * HEIGHT - 160.).abs() < 1e-9);
        }
        assert_eq!(glide.at(1.), (160., 0.));
        assert!(glide.duration_ms(HEIGHT) >= 300.);
    }

    #[test]
    fn overshoot_only_counts_while_the_window_is_held_at_the_top() {
        assert_eq!(drag_overshoot(-80., 0.), 80.);
        assert_eq!(drag_overshoot(5., 0.), 0.);
        // 窗口只是比鼠标慢一拍，或已经越过顶端，都不算。
        assert_eq!(drag_overshoot(95., 100.), 0.);
        assert_eq!(drag_overshoot(-85., -80.), 0.);
    }

    #[test]
    fn docked_height_above_the_window_survives_a_restart() {
        let temp = tempfile::tempdir().unwrap();
        let paths = AppPaths::under(&temp.path().canonicalize().unwrap().join("app"));
        let state = PlacementState::new(SavedPlacement::default());
        let write = |value: &SavedPlacement| save(&paths, value);
        state.remember_with(
            SavedPlacement {
                position: at(0., -200., 1.),
                edge: Some(EdgeSide::Left),
            },
            write,
        );
        let saved = load_saved(&paths).unwrap();
        let restored = fit_placement(saved.position, saved.edge, &[display(2.)]).unwrap();
        assert_eq!((restored.x, restored.y), (0., -200.));
    }
}
