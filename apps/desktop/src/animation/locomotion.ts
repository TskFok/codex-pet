import type { Locomotion } from '../types';

type Gait = 'walk' | 'run';

/** 每秒迈步圈数的上下限：腿短的角色不至于倒腾成残影，腿长的也不会像慢动作。 */
const CADENCE: Readonly<Record<Gait, readonly [number, number]>> = {
  walk: [0.8, 2],
  run: [1.3, 2.7],
};
/** 竖直移动时最多转回正面多少（弧度）。只在朝屏幕下方走时生效，朝上走保持侧身。 */
const MAX_TOWARD_VIEWER_YAW = 0.7;
/** 起步前倾、停下后仰的幅度（弧度）。 */
const LEAN: Readonly<Record<Gait, number>> = { walk: 0.035, run: 0.07 };
/** 位移速度与加速度换算成头发、尾巴的惯性。 */
const INERTIA_PER_SPEED = 0.0016;
const INERTIA_PER_ACCELERATION = 0.0008;
const MAX_INERTIA = 1.6;
/** 看向目标后，约这么久身体才跟着转过去。 */
const GLANCE_RATIO = 0.6;

export interface LocomotionPose {
  /** 迈步动画的进度 [0, 1)；仍在张望或已经停下时为空，身体保持站姿。 */
  clipProgress?: number;
  lookX: number;
  lookY: number;
  /** 叠加在侧身动作上的转向与倾斜（弧度）。 */
  yaw: number;
  lean: number;
  inertiaX: number;
}

export function gaitOf(state: string): { gait: Gait; side: 1 | -1 } | undefined {
  switch (state) {
    case 'walking-right':
      return { gait: 'walk', side: 1 };
    case 'walking-left':
      return { gait: 'walk', side: -1 };
    case 'running-right':
      return { gait: 'run', side: 1 };
    case 'running-left':
      return { gait: 'run', side: -1 };
    default:
      return undefined;
  }
}

/**
 * 迈步 ms 毫秒后的路程比例，以及相对匀速的速度与加速度（均为 [-1.5, 1.5] 内的比值）。
 * 曲线与原生端 autonomy/motion.rs 的 Stroll::travelled 一致。
 */
export function travelAt(
  { durationMs, rampMs }: Pick<Locomotion, 'durationMs' | 'rampMs'>,
  ms: number,
): { progress: number; speed: number; acceleration: number } {
  const t = Math.max(0, Math.min(durationMs, ms));
  const rampShare = rampMs / (durationMs - rampMs);
  const ramp = (u: number) => ({
    progress: rampShare * (u ** 3 - u ** 4 / 2),
    speed: u * u * (3 - 2 * u),
    acceleration: 6 * u * (1 - u),
  });
  if (t < rampMs) return ramp(t / rampMs);
  if (t > durationMs - rampMs) {
    const end = ramp((durationMs - t) / rampMs);
    return { progress: 1 - end.progress, speed: end.speed, acceleration: -end.acceleration };
  }
  return { progress: rampShare * (t / rampMs - 0.5), speed: 1, acceleration: 0 };
}

/**
 * 整段路迈多少圈。取半圈的整数倍：半圈处双腿正好并拢，起步和停下都不会定格在跨步中。
 * @param stridePx 动画走一圈时脚掌划过的距离（逻辑像素）
 */
export function strideCycles(
  { distancePx, durationMs, rampMs }: Locomotion,
  gait: Gait,
  stridePx: number,
): number {
  const cruiseSec = (durationMs - rampMs) / 1000;
  const [min, max] = CADENCE[gait];
  const cadence = Math.max(min, Math.min(max, distancePx / Math.max(1, stridePx) / cruiseSec));
  return Math.max(0.5, Math.round(cadence * cruiseSec * 2) / 2);
}

/** 采样自主移动某一刻的姿态；到达终点后返回空，由调用方恢复站姿。 */
export function sampleLocomotion(
  locomotion: Locomotion,
  state: string,
  elapsedMs: number,
  stridePx: number,
): LocomotionPose | undefined {
  const facing = gaitOf(state);
  const moveMs = elapsedMs - locomotion.leadMs;
  if (!facing || moveMs >= locomotion.durationMs) return undefined;
  const { gait, side } = facing;
  const { progress, speed, acceleration } = travelAt(locomotion, moveMs);
  const { from, to } = locomotion;
  const dx = from[0] + (to[0] - from[0]) * progress;
  const dy = from[1] + (to[1] - from[1]) * progress;
  const length = Math.hypot(dx, dy) || 1;
  const headingX = dx / length;
  const headingY = dy / length;

  if (elapsedMs < locomotion.leadMs * GLANCE_RATIO) {
    return { lookX: headingX, lookY: headingY * 0.7, yaw: 0, lean: 0, inertiaX: 0 };
  }
  const cruisePxPerSec =
    (locomotion.distancePx / (locomotion.durationMs - locomotion.rampMs)) * 1000;
  const speedX = headingX * cruisePxPerSec * speed;
  const accelerationX =
    (headingX * cruisePxPerSec * acceleration) / Math.max(0.05, locomotion.rampMs / 1000);
  const inertia = speedX * INERTIA_PER_SPEED + accelerationX * INERTIA_PER_ACCELERATION;
  return {
    clipProgress: (progress * strideCycles(locomotion, gait, stridePx)) % 1,
    lookX: headingX * 0.35,
    lookY: headingY * 0.35,
    yaw: -side * MAX_TOWARD_VIEWER_YAW * Math.max(0, headingY) ** 2,
    lean: -side * LEAN[gait] * acceleration,
    inertiaX: Math.max(-MAX_INERTIA, Math.min(MAX_INERTIA, inertia)),
  };
}
