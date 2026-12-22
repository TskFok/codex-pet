//! 活动范围换算与行走、跳跃的目标点和时长计算。

use crate::{
    placement::DesktopContext,
    settings::{ActivityRange, MAX_ACTIVITY_SPEED, MIN_ACTIVITY_SPEED},
};

pub const WALK_SPEED_PX_PER_SEC: f64 = 175.0;
const MIN_WALK_DURATION_MS: u64 = 900;
const MAX_WALK_DURATION_MS: u64 = 4_200;
const BASE_HOP_DURATION_MS: f64 = 760.0;
const MIN_HOP_DURATION_MS: f64 = 450.0;
const MAX_HOP_DURATION_MS: f64 = 1_200.0;

pub(super) fn ease_in_out_cubic(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
    }
}

pub fn range_bounds_px(ctx: &DesktopContext, range: &ActivityRange) -> (f64, f64, f64, f64) {
    let range = range.normalized();
    let min_x = (range.min_x.clamp(0.0, 1.0) * ctx.max_x).clamp(0.0, ctx.max_x);
    let max_x = (range.max_x.clamp(0.0, 1.0) * ctx.max_x).clamp(min_x, ctx.max_x);
    let min_y = (range.min_y.clamp(0.0, 1.0) * ctx.max_y).clamp(0.0, ctx.max_y);
    let max_y = (range.max_y.clamp(0.0, 1.0) * ctx.max_y).clamp(min_y, ctx.max_y);
    (min_x, max_x, min_y, max_y)
}

pub fn resolve_walk_target(
    ctx: &DesktopContext,
    range: &ActivityRange,
    target_x: f64,
    target_y: f64,
) -> (f64, f64) {
    let (min_x, max_x, min_y, max_y) = range_bounds_px(ctx, range);
    let start_x = ctx.placement.x;
    let start_y = ctx.placement.y;
    let mut end_x = (target_x * ctx.max_x).clamp(min_x, max_x);
    let mut end_y = (target_y * ctx.max_y).clamp(min_y, max_y);
    let dist = (end_x - start_x).hypot(end_y - start_y);
    if dist < 48.0 {
        let span_x = max_x - min_x;
        let span_y = max_y - min_y;
        if span_x > 96.0 {
            let shift = (span_x * 0.25).clamp(56.0, 260.0);
            let base_x = start_x.clamp(min_x, max_x);
            end_x = if base_x + shift <= max_x {
                base_x + shift
            } else {
                (base_x - shift).max(min_x)
            };
        } else if span_y > 96.0 {
            let shift = (span_y * 0.25).clamp(56.0, 260.0);
            let base_y = start_y.clamp(min_y, max_y);
            end_y = if base_y + shift <= max_y {
                base_y + shift
            } else {
                (base_y - shift).max(min_y)
            };
        }
    }
    (end_x.clamp(min_x, max_x), end_y.clamp(min_y, max_y))
}

pub fn resolve_hop_target(
    ctx: &DesktopContext,
    range: &ActivityRange,
    target_x: f64,
    target_y: f64,
) -> (f64, f64) {
    let (min_x, max_x, min_y, max_y) = range_bounds_px(ctx, range);
    let start_x = ctx.placement.x;
    let start_y = ctx.placement.y;
    let desired_x = (target_x * ctx.max_x).clamp(min_x, max_x);
    let desired_y = (target_y * ctx.max_y).clamp(min_y, max_y);
    let raw_dx = (desired_x - start_x).clamp(-200.0, 200.0);
    let raw_dy = (desired_y - start_y).clamp(-120.0, 120.0);
    (
        (start_x + raw_dx).clamp(min_x, max_x),
        (start_y + raw_dy).clamp(min_y, max_y),
    )
}

pub fn compute_walk_duration_ms(dist_px: f64, speed_multiplier: f64) -> u64 {
    let multiplier = if speed_multiplier.is_finite() {
        speed_multiplier.clamp(MIN_ACTIVITY_SPEED, MAX_ACTIVITY_SPEED)
    } else {
        1.0
    };
    let speed_px_per_sec = WALK_SPEED_PX_PER_SEC * multiplier;
    let min_ms = (MIN_WALK_DURATION_MS as f64 / multiplier).round();
    let max_ms = (MAX_WALK_DURATION_MS as f64 / multiplier).round();
    ((dist_px.max(0.0) / speed_px_per_sec) * 1000.0)
        .clamp(min_ms, max_ms)
        .round() as u64
}

pub fn compute_hop_duration_ms(speed_multiplier: f64) -> u64 {
    let multiplier = if speed_multiplier.is_finite() {
        speed_multiplier.clamp(MIN_ACTIVITY_SPEED, MAX_ACTIVITY_SPEED)
    } else {
        1.0
    };
    (BASE_HOP_DURATION_MS / multiplier)
        .clamp(MIN_HOP_DURATION_MS, MAX_HOP_DURATION_MS)
        .round() as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::placement::WindowPlacement;

    #[test]
    fn walk_and_hop_targets_respect_configured_activity_range() {
        use crate::settings::ActivityRangePreset;
        let ctx = DesktopContext {
            placement: WindowPlacement {
                x: 600.0,
                y: 500.0,
                scale: 1.0,
                monitor_id: Some("main".into()),
            },
            work_area_width: 1440.0,
            work_area_height: 900.0,
            max_x: 1200.0,
            max_y: 580.0,
        };

        let bottom = ActivityRange::from_preset(ActivityRangePreset::Bottom);
        let (x, y) = resolve_walk_target(&ctx, &bottom, 0.2, 0.1);
        assert!((x - 240.0).abs() < 1e-6);
        assert!((y - 580.0 * 0.7).abs() < 1e-6);

        let right_edge = ActivityRange::from_preset(ActivityRangePreset::RightEdge);
        let (rx, ry) = resolve_walk_target(&ctx, &right_edge, 0.1, 0.4);
        assert!((rx - 1200.0 * 0.75).abs() < 1e-6);
        assert!((ry - 580.0 * 0.4).abs() < 1e-6);

        let custom = ActivityRange {
            preset: ActivityRangePreset::Custom,
            min_x: 0.2,
            max_x: 0.4,
            min_y: 0.5,
            max_y: 0.8,
        };
        let (hx, hy) = resolve_hop_target(&ctx, &custom, 0.9, 0.1);
        assert!((240.0..=480.0).contains(&hx));
        assert!((290.0..=464.0).contains(&hy));
    }

    #[test]
    fn walk_and_hop_durations_scale_with_activity_speed_and_bounds() {
        // 基准 1.0x：525px / 175px/s = 3000ms
        assert_eq!(compute_walk_duration_ms(525.0, 1.0), 3_000);
        // 0.5x 慢速：速度减半，时长翻倍，且上限随之放宽到 8400ms
        assert_eq!(compute_walk_duration_ms(525.0, 0.5), 6_000);
        assert_eq!(compute_walk_duration_ms(2000.0, 0.5), 8_400);
        assert_eq!(compute_walk_duration_ms(10.0, 0.5), 1_800);
        // 2.0x 快速：速度翻倍，时长减半，上下限同步缩放到 450..=2100ms
        assert_eq!(compute_walk_duration_ms(525.0, 2.0), 1_500);
        assert_eq!(compute_walk_duration_ms(2000.0, 2.0), 2_100);
        assert_eq!(compute_walk_duration_ms(10.0, 2.0), 450);

        // 蹦跳时长随速率联动且在合理上下限内
        assert_eq!(compute_hop_duration_ms(1.0), 760);
        assert_eq!(compute_hop_duration_ms(0.5), 1_200);
        assert_eq!(compute_hop_duration_ms(2.0), 450);
    }
}
