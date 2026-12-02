import { expect, it } from 'vitest';
import {
  composeTransforms,
  IDENTITY_TRANSFORM,
  IDLE_ACTIONS,
  IdleChoreographer,
  isIdentityTransform,
  type SpriteTransform,
} from './idle-actions';
import type { IdleActionId } from '../types';

const options = {
  enabled: true,
  hasLookDirections: false,
  availableStates: new Set(['idle', 'review', 'waiting', 'waving', 'jumping', 'running-right', 'running-left']),
};

const cases = [
  ['glance-around', 'review', ['sparkle'], [0.52]],
  ['stretch', undefined, ['sparkle'], [0.56]],
  ['doze', 'waiting', ['zzz', 'zzz', 'zzz'], [0.25, 0.46, 0.69]],
  ['hum-sway', 'waving', ['note', 'note', 'note'], [0.2, 0.4, 0.6]],
  ['mini-hop', 'jumping', ['star', 'sparkle'], [0.16, 0.48]],
  ['pacing', 'running-left', [], []],
  ['curious-peek', 'review', ['question'], [0.33]],
  ['happy-wiggle', 'waving', ['heart'], [0.42]],
  ['spin-peek', 'jumping', ['star'], [0.5]],
  ['daydream', 'waiting', ['bubble', 'bubble', 'bubble'], [0.25, 0.48, 0.68]],
] as const;

function expectBounds(t: SpriteTransform) {
  for (const [value, min, max] of [
    [t.offsetX, -0.14, 0.14],
    [t.offsetY, -0.15, 0.06],
    [t.scaleX, 0.87, 1.13],
    [t.scaleY, 0.87, 1.13],
    [t.rotation, -0.22, 0.22],
  ]) {
    expect(value).toBeGreaterThanOrEqual(min);
    expect(value).toBeLessThanOrEqual(max);
  }
}

it.each(cases)('%s 完整执行，原地收势，并且每个粒子脉冲只发射一次', (id, state, kinds, phases) => {
  const choreographer = new IdleChoreographer(() => 0);
  const { durationMs } = IDLE_ACTIONS[id];
  choreographer.triggerAction(id, 100);
  const states = new Set<string | undefined>();
  const effects: string[] = [];
  let moves = false;
  for (let elapsed = 0; elapsed < durationMs; elapsed += 10) {
    const frame = choreographer.update(100 + elapsed, options);
    expect(frame.activeAction).toBe(id);
    expect(frame.lookDirectionIndex).toBeUndefined();
    expectBounds(frame.transform);
    moves ||= !isIdentityTransform(frame.transform);
    states.add(frame.spriteState);
    if (frame.effect) {
      expect(frame.effect.bounce).toBe(0);
      expect(frame.effect.count).toBeLessThanOrEqual(3);
      const plannedAt = phases[effects.length] * durationMs;
      expect(elapsed).toBeGreaterThanOrEqual(plannedAt - 0.001);
      expect(elapsed).toBeLessThan(plannedAt + 10.001);
      effects.push(frame.effect.kind);
      expect(choreographer.update(100 + elapsed, options).effect).toBeUndefined();
    }
  }
  expect(moves).toBe(true);
  if (state) expect(states).toContain(state);
  expect(effects).toEqual(kinds);
  const end = choreographer.update(100 + durationMs, options);
  expect(end.activeAction).toBeUndefined();
  expect(end.transform).toEqual(IDENTITY_TRANSFORM);
});

it('v2 转完连续的 16 个方向，且顺逆时针都能播放', () => {
  for (const [random, step] of [[0, 1], [0.9, -1]]) {
    const choreographer = new IdleChoreographer(() => random);
    const directions = new Set<number>();
    choreographer.triggerAction('spin-peek', 0);
    for (let time = 0; time < 2400; time += 10) {
      const index = choreographer.update(time, { ...options, hasLookDirections: true }).lookDirectionIndex;
      if (index !== undefined) directions.add(index);
    }
    const ordered = [...directions];
    expect(ordered).toHaveLength(16);
    expect(ordered.slice(1).every((index, i) => index === (ordered[i] + step + 16) % 16)).toBe(true);
  }
});

it('张望、歪头和发呆优先使用对应视线，缺少精灵时回退到 idle', () => {
  const choreographer = new IdleChoreographer(() => 0);
  for (const [id, time, direction, state] of [
    ['glance-around', 300, 12, 'review'],
    ['curious-peek', 950, 2, 'review'],
    ['daydream', 1300, 0, 'waiting'],
  ] as const) {
    choreographer.triggerAction(id, 0);
    expect(choreographer.update(time, { ...options, hasLookDirections: true })).toMatchObject({
      lookDirectionIndex: direction,
    });
    expect(choreographer.update(time, options).spriteState).toBe(state);
    expect(choreographer.update(time, { ...options, availableStates: new Set(['idle']) }).spriteState).toBe('idle');
  }
  for (const id of ['pacing', 'spin-peek'] as const) {
    choreographer.triggerAction(id, 0);
    expect(choreographer.update(500, { ...options, availableStates: new Set(['idle', 'running']) }).spriteState).toBe('running');
    expect(choreographer.update(500, { ...options, availableStates: new Set(['idle']) }).spriteState).toBe('idle');
  }
});

it('连续四轮排除最近三次动作，且每轮结束后至少休息 3800ms', () => {
  const choreographer = new IdleChoreographer(() => 0);
  let now = 0;
  const seen = new Set<IdleActionId>();
  choreographer.update(now, options);
  for (let i = 0; i < 4; i++) {
    expect(choreographer.update(now + 3799, options).activeAction).toBeUndefined();
    now += 3800;
    const { activeAction } = choreographer.update(now, options);
    expect(activeAction).toBeDefined();
    seen.add(activeAction!);
    now += IDLE_ACTIONS[activeAction!].durationMs;
    expect(choreographer.update(now, options).activeAction).toBeUndefined();
  }
  expect(seen.size).toBe(4);
  choreographer.reset();
  choreographer.update(0, options);
  expect(choreographer.update(3800, options).activeAction).toBe('glance-around');
});

it('方向帧能力提高张望权重，并保留偶尔超过 8200ms 的安静期', () => {
  const select = (hasLookDirections: boolean) => {
    const draws = [0, 0.085, 0];
    const choreographer = new IdleChoreographer(() => draws.shift() ?? 0);
    const supported = { ...options, hasLookDirections };
    choreographer.update(0, supported);
    return choreographer.update(3800, supported).activeAction;
  };
  expect(select(false)).toBe('stretch');
  expect(select(true)).toBe('glance-around');

  const choreographer = new IdleChoreographer(() => 0.99);
  choreographer.update(0, options);
  expect(choreographer.update(8200, options).activeAction).toBeUndefined();
  expect(choreographer.update(9600, options).activeAction).toBeDefined();
});

it('暂停编排后立即恢复基态，显式动作时长生效且中断会重开冷却', () => {
  const choreographer = new IdleChoreographer(() => 0);
  choreographer.triggerAction('doze', 0, { durationMs: 1000 });
  expect(choreographer.update(500, options).activeAction).toBe('doze');
  expect(choreographer.update(1000, options).activeAction).toBeUndefined();
  choreographer.triggerAction('pacing', 1100);
  expect(choreographer.update(1600, options).transform.offsetX).toBeGreaterThan(0);
  choreographer.interrupt(1600);
  expect(choreographer.update(1600, options).transform).toEqual(IDENTITY_TRANSFORM);
  expect(choreographer.update(5399, options).activeAction).toBeUndefined();
  choreographer.triggerAction('mini-hop', 5400);
  expect(choreographer.update(5500, { ...options, enabled: false })).toEqual({ transform: IDENTITY_TRANSFORM });
  expect(choreographer.update(5500, options).activeAction).toBeUndefined();
});

it('呼吸与微晃在待机期间连续，且平滑衔接动作起点', () => {
  const choreographer = new IdleChoreographer(() => 0);
  choreographer.update(0, options);
  const before = choreographer.update(799, options).transform;
  const peak = choreographer.update(800, options).transform;
  const after = choreographer.update(801, options).transform;
  expect(peak.scaleY).toBeCloseTo(1.014);
  expect(peak.scaleX).toBeCloseTo(0.99);
  for (const key of Object.keys(peak) as (keyof SpriteTransform)[]) {
    expect(Math.abs(after[key] - 2 * peak[key] + before[key])).toBeLessThan(0.000001);
  }
  const transition = choreographer.update(3799, options).transform;
  expect(Math.abs(transition.rotation)).toBeLessThan(0.000001);
  expect(choreographer.update(3800, options).transform).toEqual(IDENTITY_TRANSFORM);
});

it('叠加时位移与旋转相加，缩放相乘', () => {
  const a = { ...IDENTITY_TRANSFORM, offsetX: 0.07, scaleX: 0.95, rotation: -0.1 };
  const b = { ...IDENTITY_TRANSFORM, offsetY: -0.03, scaleX: 1.05, rotation: 0.1 };
  const result = composeTransforms(a, b);
  expect(result).toEqual({ offsetX: 0.07, offsetY: -0.03, scaleX: 0.95 * 1.05, scaleY: 1, rotation: 0 });
  expect(isIdentityTransform(result)).toBe(false);
  expect(isIdentityTransform(composeTransforms(IDENTITY_TRANSFORM, IDENTITY_TRANSFORM))).toBe(true);
});
