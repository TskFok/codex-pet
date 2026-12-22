import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import {
  composeTransforms,
  IDENTITY_TRANSFORM,
  IDLE_ACTIONS,
  IdleChoreographer,
  availableIdleActions,
  isIdentityTransform,
  isIdleActionAvailable,
  petExclusiveIdleActions,
  type SpriteTransform,
} from './idle-actions';
import type { IdleActionId } from '../types';
import { SHARED_VRMA_CLIPS } from '../assets/animations';

const options = {
  enabled: true,
  hasLookDirections: false,
  availableStates: new Set([
    'idle',
    'review',
    'waiting',
    'waving',
    'jumping',
    'running-right',
    'running-left',
  ]),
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

const deepOptions = { ...options, petId: 'deep-3d' };
const deepCases = [
  ['deep-dance', ['happy', 'excited', 'wink'], ['note', 'sparkle', 'note', 'heart']],
  [
    'deep-bubble-blow',
    ['shy', 'surprised', 'excited', 'happy'],
    ['bubble', 'bubble', 'bubble', 'sparkle'],
  ],
  [
    'deep-think-eureka',
    ['confused', 'surprised', 'excited', 'smug'],
    ['question', 'code', 'sparkle', 'star'],
  ],
  ['deep-maid-curtsy', ['happy', 'wink', 'shy'], ['sparkle', 'heart']],
  ['deep-tail-boogie', ['smug', 'excited', 'happy'], ['bubble', 'note', 'sparkle']],
] as const;

const mioOptions = { ...options, petId: 'mio-3d' };
const mioCases = [
  ['mio-zephyr-dance', ['happy', 'excited', 'wink'], ['note', 'sparkle', 'star', 'heart']],
  ['mio-flute-serenade', ['shy', 'happy'], ['note', 'sparkle', 'note', 'sparkle']],
  [
    'mio-ring-flourish',
    ['confused', 'excited', 'smug', 'wink'],
    ['sparkle', 'star', 'sparkle', 'star'],
  ],
  ['mio-ear-twitch', ['surprised', 'confused', 'shy', 'happy'], ['question', 'sparkle', 'heart']],
  ['mio-diary-jot', ['confused', 'shy', 'happy'], ['question', 'sparkle', 'note', 'heart']],
] as const;

it.each([
  ['mio-zephyr-dance', '疾风跃动舞', 4800, 16, []],
  ['mio-flute-serenade', '送行之笛', 5000, 16, ['face', 'face']],
  ['mio-ring-flourish', '双环演武', 4400, 15, ['rightHand']],
  ['mio-ear-twitch', '猫耳雷达', 4000, 14, []],
  ['mio-diary-jot', '写进日记', 4600, 14, ['rightHand', 'rightHand']],
] as const)('%s 使用固定菜单规格、粒子锚点与首尾惯性', (id, label, durationMs, weight, anchors) => {
  const spec = IDLE_ACTIONS[id];
  expect(spec).toMatchObject({ label, durationMs, weight, onlyPets: ['mio-3d'] });
  expect(spec.pulses.flatMap(({ effect }) => (effect.anchor ? [effect.anchor] : []))).toEqual(
    anchors,
  );
  const context = { ...mioOptions, side: 1 };
  for (const t of [0, 1]) {
    const { inertiaX = 0, inertiaY = 0 } = spec.pose(t, context);
    expect(Math.abs(inertiaX) + Math.abs(inertiaY)).toBe(0);
  }
});

it.each([...deepCases, ...mioCases])(
  '%s 完整编排表情和粒子，惯性平滑归零',
  (id, expressions, effects) => {
    const choreographer = new IdleChoreographer(() => 0);
    const petOptions = id.startsWith('mio-') ? mioOptions : deepOptions;
    const { durationMs } = IDLE_ACTIONS[id];
    expect(SHARED_VRMA_CLIPS[id].durationMs).toBe(durationMs);
    choreographer.triggerAction(id, 0);
    const seenExpressions = new Set<string>();
    const seenEffects: string[] = [];
    let previousX = 0;
    let previousY = 0;
    let minLookY = 0;
    for (let elapsed = 0; elapsed < durationMs; elapsed += 10) {
      const frame = choreographer.update(elapsed, petOptions);
      expect(frame.activeAction).toBe(id);
      expect(frame.clipId).toBe(id);
      expectBounds(frame.transform);
      if (frame.expression) seenExpressions.add(frame.expression);
      const x = frame.inertiaX ?? 0;
      const y = frame.inertiaY ?? 0;
      expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThanOrEqual(0.8);
      expect(Math.max(Math.abs(x - previousX), Math.abs(y - previousY))).toBeLessThan(0.055);
      previousX = x;
      previousY = y;
      minLookY = Math.min(minLookY, frame.lookY ?? 0);
      if (frame.effect) {
        const pulses = [frame.effect, ...(frame.additionalEffects ?? [])];
        expect(pulses.every((effect) => effect.bounce === 0)).toBe(true);
        seenEffects.push(...pulses.map(({ kind }) => kind));
        expect(choreographer.update(elapsed, petOptions).effect).toBeUndefined();
      }
    }
    expect([...seenExpressions]).toEqual(expressions);
    expect(seenEffects).toEqual(effects);
    expect(Math.abs(previousX) + Math.abs(previousY)).toBeLessThan(0.001);
    if (id === 'deep-bubble-blow') expect(minLookY).toBeLessThanOrEqual(-0.64);
    expect(choreographer.update(durationMs, petOptions)).toEqual({ transform: IDENTITY_TRANSFORM });
  },
);

it('只有 deep-3d 能抽到全部五个专属动作，其他宠物保留通用池顺序与分布', () => {
  const general = availableIdleActions();
  const exclusive = deepCases.map(([id]) => id);
  expect(general).toHaveLength(13);
  expect(availableIdleActions('chatgpt-dragon-3d')).toEqual(general);
  expect(petExclusiveIdleActions('chatgpt-dragon-3d')).toEqual([]);
  expect(petExclusiveIdleActions('deep-3d')).toEqual(exclusive);
  expect(availableIdleActions('deep-3d')).toEqual([...general, ...exclusive]);

  const draws = Array.from({ length: 200 }, (_, i) => i / 200);
  const select = (petId?: string) =>
    draws.map((draw) => {
      const values = [0, draw, 0];
      const choreographer = new IdleChoreographer(() => values.shift() ?? 0);
      choreographer.update(0, { ...options, petId });
      return choreographer.update(3800, { ...options, petId }).activeAction;
    });
  const genericSelections = select();
  expect(select('chatgpt-dragon-3d')).toEqual(genericSelections);
  expect([...new Set(genericSelections)]).toEqual(general);
  const deepSelections = select('deep-3d');
  expect([...new Set(deepSelections)]).toEqual([...general, ...exclusive]);
  expect(
    deepSelections.filter(
      (id) => id !== undefined && exclusive.includes(id as (typeof exclusive)[number]),
    ).length,
  ).toBeGreaterThan(70);
});

it('Mio 和 DeepSeek 各自使用五段专属动作，切换宠物时中断原动作', () => {
  const general = availableIdleActions();
  const mio = mioCases.map(([id]) => id);
  expect(petExclusiveIdleActions('mio-3d')).toEqual(mio);
  expect(availableIdleActions('mio-3d')).toEqual([...general, ...mio]);
  for (const [id] of mioCases) {
    for (const petId of [undefined, 'deep-3d', 'chatgpt-dragon-3d']) {
      expect(isIdleActionAvailable(id, petId)).toBe(false);
    }
    const choreographer = new IdleChoreographer(() => 0);
    choreographer.triggerAction(id, 0);
    expect(choreographer.update(500, mioOptions).activeAction).toBe(id);
    expect(choreographer.update(600, deepOptions).activeAction).toBeUndefined();
  }
  for (const [id] of deepCases) expect(isIdleActionAvailable(id, 'mio-3d')).toBe(false);
  const choreographer = new IdleChoreographer(() => 0);
  choreographer.triggerAction('deep-dance', 0);
  expect(choreographer.update(500, deepOptions).activeAction).toBe('deep-dance');
  expect(choreographer.update(600, options).activeAction).toBeUndefined();
});

async function readVrmaEndpointTracks(
  id: (typeof deepCases)[number][0] | (typeof mioCases)[number][0],
) {
  const buffer = await readFile(new URL(`../assets/animations/${id}.vrma`, import.meta.url));
  const jsonEnd = 20 + buffer.readUInt32LE(12);
  const binaryStart = jsonEnd + 8;
  const gltf = JSON.parse(buffer.toString('utf8', 20, jsonEnd)) as {
    extensions: {
      VRMC_vrm_animation: { humanoid: { humanBones: Record<string, { node: number }> } };
    };
    animations: { samplers: { output: number }[] }[];
    accessors: { bufferView: number; count: number; type: 'VEC3' | 'VEC4' }[];
    bufferViews: { byteOffset: number }[];
  };
  const { humanBones } = gltf.extensions.VRMC_vrm_animation.humanoid;
  expect(Object.keys(humanBones)).toHaveLength(50);
  expect(humanBones.upperChest).toBeDefined();
  expect(
    Object.keys(humanBones).filter((name) => /Thumb|Index|Middle|Ring|Little/.test(name)),
  ).toHaveLength(30);
  const { samplers } = gltf.animations[0]!;
  expect(samplers).toHaveLength(51);
  return samplers.map(({ output }) => {
    const { bufferView, count, type } = gltf.accessors[output]!;
    const start = binaryStart + gltf.bufferViews[bufferView]!.byteOffset;
    const stride = type === 'VEC4' ? 16 : 12;
    const end = start + stride * (count - 1);
    const standing = buffer.subarray(start, start + stride);
    expect(standing.equals(buffer.subarray(end, end + stride))).toBe(true);
    return standing;
  });
}

it.each([...deepCases, ...mioCases].map(([id]) => id))(
  '%s 的 VRMA 包含 50 根骨骼且首尾逐轨衔接同一站姿',
  async (id) => {
    const standing = await readVrmaEndpointTracks(id);
    if (id.startsWith('mio-')) expect(standing).toEqual(await readVrmaEndpointTracks('deep-dance'));
  },
);

function expectBounds(t: SpriteTransform) {
  for (const [value, min, max] of [
    [t.offsetX, -0.14, 0.14],
    [t.offsetY, -0.15, 0.06],
    [t.scaleX, 0.87, 1.13],
    [t.scaleY, 0.87, 1.13],
    [t.rotation, -0.22, 0.22],
  ]) {
    expect(value).toBeGreaterThanOrEqual(min!);
    expect(value).toBeLessThanOrEqual(max!);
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
      const plannedAt = phases[effects.length]! * durationMs;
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
  for (const [random, step] of [
    [0, 1],
    [0.9, -1],
  ] as const) {
    const choreographer = new IdleChoreographer(() => random);
    const directions = new Set<number>();
    choreographer.triggerAction('spin-peek', 0);
    for (let time = 0; time < 2400; time += 10) {
      const index = choreographer.update(time, {
        ...options,
        hasLookDirections: true,
      }).lookDirectionIndex;
      if (index !== undefined) directions.add(index);
    }
    const ordered = [...directions];
    expect(ordered).toHaveLength(16);
    expect(ordered.slice(1).every((index, i) => index === (ordered[i]! + step + 16) % 16)).toBe(
      true,
    );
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
    expect(
      choreographer.update(time, { ...options, availableStates: new Set(['idle']) }).spriteState,
    ).toBe('idle');
  }
  for (const id of ['pacing', 'spin-peek'] as const) {
    choreographer.triggerAction(id, 0);
    expect(
      choreographer.update(500, { ...options, availableStates: new Set(['idle', 'running']) })
        .spriteState,
    ).toBe('running');
    expect(
      choreographer.update(500, { ...options, availableStates: new Set(['idle']) }).spriteState,
    ).toBe('idle');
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
  expect(choreographer.update(5500, { ...options, enabled: false })).toEqual({
    transform: IDENTITY_TRANSFORM,
  });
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
  expect(result).toEqual({
    offsetX: 0.07,
    offsetY: -0.03,
    scaleX: 0.95 * 1.05,
    scaleY: 1,
    rotation: 0,
  });
  expect(isIdentityTransform(result)).toBe(false);
  expect(isIdentityTransform(composeTransforms(IDENTITY_TRANSFORM, IDENTITY_TRANSFORM))).toBe(true);
});
