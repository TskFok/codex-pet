import { describe, expect, it } from 'vitest';
import type { Locomotion } from '../types';
import { sampleLocomotion, strideCycles, travelAt } from './locomotion';

const locomotion: Locomotion = {
  distancePx: 270,
  leadMs: 320,
  rampMs: 320,
  durationMs: 3320,
  from: [1, -0.2],
  to: [1, 0.2],
};

describe('自主移动', () => {
  it('短加速后保持匀速，再短减速停下，与原生端走过同样的路程', () => {
    expect(travelAt(locomotion, 0)).toEqual({ progress: 0, speed: 0, acceleration: 0 });
    // 匀速段每毫秒走过 1 / (durationMs - rampMs)。
    const early = travelAt(locomotion, 800);
    const late = travelAt(locomotion, 2300);
    expect(early).toMatchObject({ speed: 1, acceleration: 0 });
    expect(late.progress - early.progress).toBeCloseTo(1500 / 3000);
    expect(travelAt(locomotion, 1660).progress).toBeCloseTo(0.5);
    expect(travelAt(locomotion, 3320)).toMatchObject({ progress: 1, speed: 0 });
    // 速度是路程的导数，三段衔接处不跳变。
    for (let ms = 5; ms < 3320; ms += 5) {
      const slope =
        (travelAt(locomotion, ms + 1).progress - travelAt(locomotion, ms - 1).progress) / 2;
      expect(slope * 3000, `${ms}ms`).toBeCloseTo(travelAt(locomotion, ms).speed, 2);
    }
  });

  it('步频跟随位移速度，并在双腿并拢时起步和停下', () => {
    // 90px/s、每圈 60px，3 秒共 4.5 圈。
    expect(strideCycles(locomotion, 'walk', 60)).toBe(4.5);
    // 腿太短时限制步频，腿很长时也不会慢得像慢动作。
    expect(strideCycles(locomotion, 'walk', 5)).toBe(6);
    expect(strideCycles(locomotion, 'walk', 900)).toBe(2.5);
    expect(strideCycles({ ...locomotion, distancePx: 4, durationMs: 640 }, 'walk', 60)).toBe(0.5);

    const step = (ms: number) => {
      const progress = (at: number) =>
        sampleLocomotion(locomotion, 'walking-right', at, 60)!.clipProgress!;
      return (progress(ms + 10) - progress(ms) + 1) % 1;
    };
    expect(step(380)).toBeLessThan(step(1500) * 0.4);
    expect(step(3580)).toBeLessThan(step(1500) * 0.4);
    expect(step(1000)).toBeCloseTo(step(2500));
    const last = sampleLocomotion(locomotion, 'walking-right', 3639.9, 60)!.clipProgress!;
    expect(last).toBeCloseTo(0.5, 3);
  });

  it('先看向目标，再起步前倾，停下时后仰并甩动头发', () => {
    const at = (ms: number, state = 'walking-right', path = locomotion) =>
      sampleLocomotion(path, state, ms, 60);
    const glance = at(100)!;
    expect(glance.clipProgress).toBeUndefined();
    expect(glance.lookX).toBeGreaterThan(0.9);
    expect(at(250)!.clipProgress).toBe(0);
    expect(at(480)!.lean).toBeLessThan(0);
    expect(at(480)!.inertiaX).toBeGreaterThan(at(1500)!.inertiaX);
    expect(at(3480)!.lean).toBeGreaterThan(0);
    expect(at(3480)!.inertiaX).toBeLessThan(0);
    expect(at(3640)).toBeUndefined();

    const left: Locomotion = { ...locomotion, from: [-1, 0], to: [-1, 0] };
    expect(at(480, 'walking-left', left)!.lean).toBeGreaterThan(0);
    expect(at(1500, 'walking-left', left)!.inertiaX).toBeLessThan(0);
  });

  it('沿弧线改变视线，朝屏幕下方走时才转向正面', () => {
    const at = (ms: number, from: [number, number], to: [number, number], state: string) =>
      sampleLocomotion({ ...locomotion, from, to }, state, ms, 60)!;
    expect(at(500, [1, -1], [1, 1], 'running-right').lookY).toBeLessThan(0);
    expect(at(3400, [1, -1], [1, 1], 'running-right').lookY).toBeGreaterThan(0);
    expect(at(1500, [0.1, 1], [0.1, 1], 'running-right').yaw).toBeLessThan(-0.5);
    expect(at(1500, [-0.1, 1], [-0.1, 1], 'running-left').yaw).toBeGreaterThan(0.5);
    expect(at(1500, [0.1, -1], [0.1, -1], 'running-right').yaw).toBeCloseTo(0);
  });
});
