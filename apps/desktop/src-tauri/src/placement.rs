//! 持久位置为目标显示器工作区左上角的逻辑偏移。只在同一显示器内做 DPI 换算。
use pet_core::{AppPaths, StorageError, paths};
use serde::{Deserialize, Serialize};
use std::{fs::OpenOptions, io::Read};

pub const WIDTH: f64 = 240.;
pub const HEIGHT: f64 = 440.;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeSide {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgePeekState {
    pub side: Option<EdgeSide>,
    pub dragging: bool,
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
    let x = raw.x;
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
    Some((side, docked_placement(ctx, side)))
}

pub(crate) fn docked_placement(mut ctx: DesktopContext, side: EdgeSide) -> WindowPlacement {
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
/// 若请求方向空间不足，自动向反方向折返，保证有明显位移且始终停留在工作区内。
pub(crate) fn repositioned_edge_placement(
    mut ctx: DesktopContext,
    side: EdgeSide,
    delta_y: f64,
) -> Option<WindowPlacement> {
    if !delta_y.is_finite() || ctx.max_y < 40. {
        return None;
    }
    let current_y = ctx.placement.y;
    let step = delta_y.abs().clamp(72., 220.) * ctx.placement.scale.clamp(0.75, 1.5);
    let preferred_sign = if delta_y < 0. { -1. } else { 1. };
    let primary = (current_y + preferred_sign * step).clamp(0., ctx.max_y);
    let fallback = (current_y - preferred_sign * step).clamp(0., ctx.max_y);
    let next_y = if (primary - current_y).abs() >= (fallback - current_y).abs() {
        primary
    } else {
        fallback
    };
    if (next_y - current_y).abs() < 24. {
        return None;
    }
    ctx.placement = docked_placement(ctx.clone(), side);
    ctx.placement.y = next_y;
    Some(ctx.placement)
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
pub(crate) struct PlacementState(std::sync::Mutex<StoredPlacement>);

fn persist(value: &SavedPlacement) -> Result<(), StorageError> {
    crate::notification_paths().and_then(|paths| save(&paths, value))
}

impl PlacementState {
    pub fn new(value: SavedPlacement) -> Self {
        Self(std::sync::Mutex::new(StoredPlacement {
            current: value,
            dirty: false,
        }))
    }
    pub fn current(&self) -> WindowPlacement {
        self.0.lock().unwrap().current.position.clone()
    }
    pub fn dock(&self) -> (WindowPlacement, Option<EdgeSide>) {
        let state = self.0.lock().unwrap();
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
        let mut placement = self.0.lock().unwrap();
        if placement.current != value {
            placement.current = value;
            placement.dirty = true;
        }
        placement.flush(write);
    }
    pub fn retry_write(&self) {
        self.0.lock().unwrap().flush(persist);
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
                let restored = docked_placement(ctx.clone(), side);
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
        let top = WindowPlacement {
            x: 0.,
            y: 10.,
            scale: 1.,
            monitor_id: Some("display".into()),
        };
        let ctx = desktop_context_for(top, std::slice::from_ref(&area)).unwrap();
        // 靠顶时即便请求向上（-140）也会自动折返向下滑动，且保持贴齐左边缘
        let moved = repositioned_edge_placement(ctx, EdgeSide::Left, -140.).unwrap();
        assert_eq!(moved.x, 0.);
        assert!(moved.y > 100.);

        let bottom = WindowPlacement {
            x: 1200.,
            y: 450.,
            scale: 1.,
            monitor_id: Some("display".into()),
        };
        let ctx = desktop_context_for(bottom, std::slice::from_ref(&area)).unwrap();
        let moved = repositioned_edge_placement(ctx.clone(), EdgeSide::Right, 140.).unwrap();
        assert_eq!(moved.x, ctx.max_x);
        assert!(moved.y < 360.);
    }
}
