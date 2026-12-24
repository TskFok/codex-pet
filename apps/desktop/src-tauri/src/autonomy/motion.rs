//! 活动范围换算，以及行走路线、速度曲线和跳跃的计算。

use crate::{
    placement::DesktopContext,
    settings::{ActivityRange, MAX_ACTIVITY_SPEED, MIN_ACTIVITY_SPEED},
};
use serde::Serialize;

/// 不超过这个距离就走过去，更远则小跑。
const WALK_MAX_DISTANCE_PX: f64 = 320.0;
const WALK_SPEED_PX_PER_SEC: f64 = 90.0;
/// 跑步的匀速随距离提高，远路不至于走太久。
const RUN_SPEED_PX_PER_SEC: (f64, f64) = (230.0, 340.0);
const RUN_TARGET_SEC: f64 = 5.0;
/// 速度超过它（按桌宠缩放折算）时迈步频率过高，改用跑步姿态。
const WALK_GAIT_MAX_SPEED: f64 = 150.0;
/// 起步加速与停下减速各自的时长。
const RAMP_MS: f64 = 320.0;
/// 迈步前先看向目标并开始转身的时长。
const LEAD_MS: f64 = 320.0;
/// 到达后收步、转回正面的时长，之后再说话或招手。
pub(super) const SETTLE_MS: u64 = 280;
/// 路线中段偏离直线的最大距离，以及它占路程的比例。
const MAX_BULGE_PX: f64 = 48.0;
const BULGE_RATIO: f64 = 0.08;
const PATH_SEGMENTS: usize = 48;
const BASE_HOP_DURATION_MS: f64 = 760.0;
const MIN_HOP_DURATION_MS: f64 = 450.0;
const MAX_HOP_DURATION_MS: f64 = 1_200.0;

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

fn clamp_speed(speed_multiplier: f64) -> f64 {
    if speed_multiplier.is_finite() {
        speed_multiplier.clamp(MIN_ACTIVITY_SPEED, MAX_ACTIVITY_SPEED)
    } else {
        1.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Gait {
    Walk,
    Run,
}

/// 发给前端的移动参数。前端按同一条速度曲线推算步伐、朝向与惯性。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Locomotion {
    pub distance_px: f64,
    /// 迈步前看向目标的时长，不计入 `duration_ms`。
    pub lead_ms: f64,
    pub ramp_ms: f64,
    pub duration_ms: f64,
    /// 起点与终点处的行进方向（屏幕坐标，向右、向下为正）。
    pub from: [f64; 2],
    pub to: [f64; 2],
}

/// 一次行走：沿略带弧度的路线，以短加速、匀速、短减速的方式移动。
#[derive(Clone, Debug)]
pub struct Stroll {
    start: (f64, f64),
    control: (f64, f64),
    end: (f64, f64),
    /// 路线各采样点到起点的弧长，用于按路程而非曲线参数取位置。
    lengths: [f64; PATH_SEGMENTS + 1],
    pub gait: Gait,
    pub locomotion: Locomotion,
}

impl Stroll {
    /// `bend` 取 -1 到 1，决定路线向哪一侧弯、弯多少。
    pub fn plan(
        ctx: &DesktopContext,
        range: &ActivityRange,
        end: (f64, f64),
        speed_multiplier: f64,
        bend: f64,
    ) -> Self {
        let start = (ctx.placement.x, ctx.placement.y);
        let control = bend_control(start, end, range_bounds_px(ctx, range), bend);
        let mut lengths = [0.0; PATH_SEGMENTS + 1];
        let mut previous = start;
        for i in 1..=PATH_SEGMENTS {
            let point = curve_point(start, control, end, i as f64 / PATH_SEGMENTS as f64);
            lengths[i] = lengths[i - 1] + (point.0 - previous.0).hypot(point.1 - previous.1);
            previous = point;
        }
        let distance = lengths[PATH_SEGMENTS];
        let base_speed = if distance <= WALK_MAX_DISTANCE_PX {
            WALK_SPEED_PX_PER_SEC
        } else {
            (distance / RUN_TARGET_SEC).clamp(RUN_SPEED_PX_PER_SEC.0, RUN_SPEED_PX_PER_SEC.1)
        };
        let cruise = base_speed * clamp_speed(speed_multiplier);
        let gait = if cruise > WALK_GAIT_MAX_SPEED * ctx.placement.scale.max(0.1) {
            Gait::Run
        } else {
            Gait::Walk
        };
        // 加速与减速合起来正好走完一个 RAMP_MS 的匀速路程；路程更短时降低最高速度。
        let duration_ms = (distance / cruise * 1000.0).max(RAMP_MS) + RAMP_MS;
        Self {
            start,
            control,
            end,
            lengths,
            gait,
            locomotion: Locomotion {
                distance_px: distance,
                lead_ms: LEAD_MS,
                ramp_ms: RAMP_MS,
                duration_ms,
                from: [control.0 - start.0, control.1 - start.1],
                to: [end.0 - control.0, end.1 - control.1],
            },
        }
    }

    pub fn state(&self) -> &'static str {
        match (self.gait, self.end.0 >= self.start.0) {
            (Gait::Walk, true) => "walking-right",
            (Gait::Walk, false) => "walking-left",
            (Gait::Run, true) => "running-right",
            (Gait::Run, false) => "running-left",
        }
    }

    /// 从活动开始算起，此刻是否已经迈步。
    pub fn has_departed(&self, elapsed_ms: f64) -> bool {
        elapsed_ms > self.locomotion.lead_ms
    }

    pub fn is_finished(&self, elapsed_ms: f64) -> bool {
        elapsed_ms >= self.locomotion.lead_ms + self.locomotion.duration_ms
    }

    pub fn position_at(&self, elapsed_ms: f64) -> (f64, f64) {
        if self.is_finished(elapsed_ms) {
            return self.end;
        }
        let travelled = self.travelled(elapsed_ms - self.locomotion.lead_ms);
        let next = self
            .lengths
            .partition_point(|length| *length < travelled)
            .clamp(1, PATH_SEGMENTS);
        let (before, after) = (self.lengths[next - 1], self.lengths[next]);
        let within = if after > before {
            ((travelled - before) / (after - before)).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let t = ((next - 1) as f64 + within) / PATH_SEGMENTS as f64;
        curve_point(self.start, self.control, self.end, t)
    }

    /// 迈步 `ms` 毫秒后走过的路程。速度按 smoothstep 升降，两端的加速度也连续。
    fn travelled(&self, ms: f64) -> f64 {
        let Locomotion {
            distance_px,
            ramp_ms,
            duration_ms,
            ..
        } = self.locomotion;
        let ms = ms.clamp(0.0, duration_ms);
        let ramp_distance = distance_px / (duration_ms - ramp_ms) * ramp_ms;
        let ramp = |u: f64| ramp_distance * (u.powi(3) - u.powi(4) / 2.0);
        if ms < ramp_ms {
            ramp(ms / ramp_ms)
        } else if ms > duration_ms - ramp_ms {
            distance_px - ramp((duration_ms - ms) / ramp_ms)
        } else {
            ramp_distance * (ms / ramp_ms - 0.5)
        }
    }
}

fn curve_point(start: (f64, f64), control: (f64, f64), end: (f64, f64), t: f64) -> (f64, f64) {
    let rest = 1.0 - t;
    let mix = |a: f64, b: f64, c: f64| rest * rest * a + 2.0 * rest * t * b + t * t * c;
    (
        mix(start.0, control.0, end.0),
        mix(start.1, control.1, end.1),
    )
}

/// 二次曲线的控制点。曲线不会超出三点围成的范围，因此控制点在活动范围内即可保证全程不越界。
fn bend_control(
    start: (f64, f64),
    end: (f64, f64),
    (min_x, max_x, min_y, max_y): (f64, f64, f64, f64),
    bend: f64,
) -> (f64, f64) {
    let (dx, dy) = (end.0 - start.0, end.1 - start.1);
    let distance = dx.hypot(dy);
    let middle = ((start.0 + end.0) / 2.0, (start.1 + end.1) / 2.0);
    if distance < 1.0 {
        return middle;
    }
    // 曲线中点只偏离控制点的一半。
    let offset = 2.0 * (distance * BULGE_RATIO).min(MAX_BULGE_PX) * bend.clamp(-1.0, 1.0);
    let candidate = |offset: f64| {
        let raw = (
            middle.0 - dy / distance * offset,
            middle.1 + dx / distance * offset,
        );
        // 起点可能被用户拖到了活动范围之外，允许从那里走回来。
        (
            raw.0.clamp(min_x.min(start.0), max_x.max(start.0)),
            raw.1.clamp(min_y.min(start.1), max_y.max(start.1)),
        )
    };
    let deviation = |point: (f64, f64)| (point.0 - middle.0).hypot(point.1 - middle.1);
    let (preferred, mirrored) = (candidate(offset), candidate(-offset));
    // 贴着范围边缘时朝内侧弯，免得被压成直线。
    if deviation(mirrored) > deviation(preferred) + 1.0 {
        mirrored
    } else {
        preferred
    }
}

pub fn compute_hop_duration_ms(speed_multiplier: f64) -> u64 {
    (BASE_HOP_DURATION_MS / clamp_speed(speed_multiplier))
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

    fn context(x: f64, y: f64) -> DesktopContext {
        DesktopContext {
            placement: WindowPlacement {
                x,
                y,
                scale: 1.0,
                monitor_id: Some("main".into()),
            },
            work_area_width: 2560.0,
            work_area_height: 1440.0,
            max_x: 2320.0,
            max_y: 1000.0,
        }
    }

    fn stroll(from: (f64, f64), to: (f64, f64), speed: f64, bend: f64) -> Stroll {
        Stroll::plan(
            &context(from.0, from.1),
            &ActivityRange::default(),
            to,
            speed,
            bend,
        )
    }

    #[test]
    fn hop_duration_scales_with_activity_speed_and_bounds() {
        assert_eq!(compute_hop_duration_ms(1.0), 760);
        assert_eq!(compute_hop_duration_ms(0.5), 1_200);
        assert_eq!(compute_hop_duration_ms(2.0), 450);
    }

    #[test]
    fn stroll_picks_gait_and_direction_from_distance_and_speed() {
        let near = stroll((600.0, 500.0), (860.0, 500.0), 1.0, 0.0);
        assert_eq!(near.state(), "walking-right");
        let far = stroll((1600.0, 500.0), (400.0, 500.0), 1.0, 0.0);
        assert_eq!(far.state(), "running-left");
        // 调快后短距离也要跑起来，调慢后长距离可以走过去。
        assert_eq!(
            stroll((600.0, 500.0), (860.0, 500.0), 2.0, 0.0).gait,
            Gait::Run
        );
        assert_eq!(
            stroll((600.0, 500.0), (1200.0, 500.0), 0.5, 0.0).gait,
            Gait::Walk
        );
    }

    #[test]
    fn stroll_keeps_a_steady_speed_between_short_ramps() {
        for (distance, speed) in [(20.0, 1.0), (260.0, 1.0), (900.0, 0.5), (2000.0, 2.0)] {
            let stroll = stroll((100.0, 500.0), (100.0 + distance, 500.0), speed, 0.8);
            let Locomotion {
                distance_px,
                lead_ms,
                ramp_ms,
                duration_ms,
                ..
            } = stroll.locomotion;
            assert_eq!(stroll.position_at(0.0), (100.0, 500.0));
            assert_eq!(stroll.position_at(lead_ms), (100.0, 500.0));
            assert!(!stroll.has_departed(lead_ms) && stroll.has_departed(lead_ms + 1.0));
            let cruise = distance_px / (duration_ms - ramp_ms);
            let step_ms = 4.0;
            let mut elapsed = lead_ms;
            let mut previous = stroll.position_at(elapsed);
            let mut total = 0.0;
            while !stroll.is_finished(elapsed) {
                elapsed += step_ms;
                let point = stroll.position_at(elapsed);
                let step = (point.0 - previous.0).hypot(point.1 - previous.1);
                assert!(step <= cruise * step_ms * 1.02 + 1e-6, "不应超过匀速");
                let moved = elapsed - lead_ms;
                if moved - step_ms > ramp_ms && moved < duration_ms - ramp_ms {
                    assert!(step >= cruise * step_ms * 0.98, "中段应保持匀速");
                }
                total += step;
                previous = point;
            }
            assert_eq!(previous, (100.0 + distance, 500.0));
            assert!((total - distance_px).abs() < distance_px * 0.01 + 0.1);
        }
    }

    #[test]
    fn stroll_curves_inside_the_activity_range() {
        let deepest = |stroll: &Stroll| {
            let duration = stroll.locomotion.lead_ms + stroll.locomotion.duration_ms;
            (0..=100)
                .map(|i| stroll.position_at(duration * f64::from(i) / 100.0))
                .inspect(|(x, y)| {
                    assert!((-1e-6..=2320.0 + 1e-6).contains(x));
                    assert!((-1e-6..=1000.0 + 1e-6).contains(y));
                })
                .map(|(_, y)| y - 1000.0)
                .fold(0.0, f64::min)
        };
        // 贴着范围下沿走时，无论原本向哪侧弯都改为向上弯。
        for bend in [-1.0, 1.0] {
            let bottom = stroll((200.0, 1000.0), (1400.0, 1000.0), 1.0, bend);
            assert!((deepest(&bottom) + MAX_BULGE_PX).abs() < 1.0);
            assert!(bottom.locomotion.from[1] < 0.0 && bottom.locomotion.to[1] > 0.0);
        }
        let straight = stroll((200.0, 1000.0), (1400.0, 1000.0), 1.0, 0.0);
        assert!(deepest(&straight).abs() < 1e-6);
    }
}
