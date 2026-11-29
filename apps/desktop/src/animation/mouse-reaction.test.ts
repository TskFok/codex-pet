import { expect, it } from 'vitest';
import type { PetPointerEvent } from '../types';
import { IDENTITY_TRANSFORM } from './idle-actions';
import { lookDirection, MouseReaction } from './mouse-reaction';

function pointer(overrides: Partial<PetPointerEvent> = {}): PetPointerEvent {
  return { x: 0.8, y: 0.72, dx: 72, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false, ...overrides };
}

const head = (dx: number) => pointer({ x: 0.5 + dx / 240, y: 0.7, dx, hoveringPet: true });

it('从正北顺时针映射全部 16 个扇区，并在两侧的边界和 0° 接缝保持迟滞', () => {
  const at = (degrees: number, previous?: number) => {
    const a = degrees * Math.PI / 180;
    return lookDirection(Math.sin(a), -Math.cos(a), previous);
  };
  for (let i = 0; i < 16; i++) expect(at(i * 22.5)).toBe(i);
  expect(at(12)).toBe(1);
  expect(at(16, 0)).toBe(0);
  expect(at(18, 0)).toBe(1);
  expect(at(7, 1)).toBe(1);
  expect(at(5, 1)).toBe(0);
  expect(at(346, 0)).toBe(0);
  expect(at(341, 0)).toBe(15);
  expect(lookDirection(0, 0)).toBeUndefined();
});

it('使用逻辑像素定向，有方向图时微微倾身，无图时加大程序化动作', () => {
  const controller = new MouseReaction();
  controller.handlePointer(pointer({ dx: 60, dy: -60, x: 0.75, y: 0.57 }), undefined, 0);
  const withSprites = controller.sample(150, true);
  const procedural = controller.sample(150, false);
  expect(withSprites.lookDirectionIndex).toBe(2);
  expect(withSprites.transform.rotation).toBeGreaterThan(0);
  expect(procedural.lookDirectionIndex).toBeUndefined();
  expect(procedural.transform.offsetX).toBeGreaterThan(withSprites.transform.offsetX);
  expect(procedural.transform.scaleY).toBeGreaterThan(1);
  expect(procedural.transform.offsetY).toBeLessThan(0);
});

it('移入不透明像素时抬头并闪光，同位置的命中变化不会刷新注意力或重复闪光', () => {
  const controller = new MouseReaction();
  controller.handlePointer(pointer(), undefined, 0);
  const entered = pointer({ dx: 64, hoveringPet: true });
  expect(controller.handlePointer(entered, 'body-center', 50)?.effect?.kind).toBe('sparkle');
  expect(controller.sample(135, false).transform.offsetY).toBeLessThan(-0.01);
  controller.handlePointer({ ...entered, hoveringPet: false }, undefined, 160);
  expect(controller.handlePointer(entered, 'body-center', 210)).toBeUndefined();
  controller.handlePointer({ ...entered, hoveringPet: false, dx: 72 }, undefined, 260);
  expect(controller.handlePointer(entered, 'body-center', 310)).toBeUndefined();
  expect(controller.sample(2700, true)).toEqual({ active: false, transform: IDENTITY_TRANSFORM });
});

it('头部要有来回行程才会出现爱心，音效使用更长的冷却', () => {
  const controller = new MouseReaction();
  controller.handlePointer(head(-16), 'head', 0);
  expect(controller.handlePointer(head(-4), 'head', 70)).toBeUndefined();
  expect(controller.handlePointer(head(12), 'head', 140)).toBeUndefined();
  expect(controller.handlePointer(head(-10), 'head', 210)).toBeUndefined();
  expect(controller.handlePointer(head(9), 'head', 280)).toMatchObject({
    effect: { kind: 'heart' }, sound: 'pet_head',
  });
  expect(controller.sample(390, false).transform.offsetY).toBeLessThan(-0.01);
  const rubAgain = (start: number) => {
    controller.handlePointer(pointer({ hoveringBubble: true }), undefined, start - 10);
    const results = [-14, 8, -12, 9].map((dx, i) => controller.handlePointer(head(dx), 'head', start + 70 * i));
    return results[results.length - 1];
  };
  expect(rubAgain(480)).toBeUndefined();
  expect(rubAgain(1600)).toMatchObject({ effect: { kind: 'heart' } });
  expect(rubAgain(8100)?.sound).toBe('pet_head');
});

it('快速划过沿运动方向倾身，离开宠物也能识别，且粒子有冷却', () => {
  for (const side of [-1, 1]) {
    const controller = new MouseReaction();
    controller.handlePointer(pointer({ dx: -side * 45, hoveringPet: true }), 'body-center', 0);
    expect(controller.handlePointer(pointer({ dx: side * 55 }), undefined, 50)?.effect?.kind).toBe('note');
    expect(side * controller.sample(145, false).transform.rotation).toBeGreaterThan(0.08);
    expect(controller.handlePointer(pointer({ dx: -side * 45, hoveringPet: true }), 'body-center', 180)).toBeUndefined();
  }
});

it('滑过脚部会小跳，身体两侧会向不同方向轻避', () => {
  const reaction = (zone: 'feet' | 'body-left' | 'body-right') => {
    const controller = new MouseReaction();
    controller.handlePointer(pointer({ dx: 0, dy: 85, hoveringPet: true }), 'body-center', 0);
    controller.handlePointer(pointer({ dx: 5, dy: 85, hoveringPet: true }), zone, 400);
    return controller.sample(485, true).transform;
  };
  expect(reaction('feet').offsetY).toBeLessThan(-0.02);
  expect(reaction('body-left').offsetX).toBeGreaterThan(0.007);
  expect(reaction('body-right').offsetX).toBeLessThan(-0.007);
});

it('外部左右键都能直接引来张望，只有近处点击发出冷却粒子', () => {
  const controller = new MouseReaction();
  expect(controller.handlePointer(pointer({ x: 1.1, dx: 145, pressed: true, click: 'left' }), undefined, 0)?.effect?.kind).toBe('question');
  expect(controller.sample(90, true)).toMatchObject({ active: true, lookDirectionIndex: 4 });
  expect(controller.sample(90, true).transform.offsetY).toBeLessThan(-0.02);
  expect(controller.handlePointer(pointer({ x: -0.2, dx: -170, pressed: true, click: 'right' }), undefined, 200)).toBeUndefined();
  expect(controller.sample(300, true).lookDirectionIndex).toBe(12);
  expect(controller.handlePointer(pointer({ x: 5, dx: 1100, pressed: true, click: 'left' }), undefined, 2300)).toBeUndefined();
  expect(controller.sample(2430, true).lookDirectionIndex).toBe(4);
});

it('气泡屏蔽移入、轻抚、划过和外部点击反馈，按住移动也不会抚摸宠物', () => {
  const controller = new MouseReaction();
  controller.handlePointer(head(-15), 'head', 0);
  const bubble = { ...head(70), hoveringBubble: true, click: 'right' as const, pressed: true };
  expect(controller.handlePointer(bubble, 'head', 50)).toBeUndefined();
  for (const [i, dx] of [15, -15, 15, -15].entries()) {
    expect(controller.handlePointer({ ...bubble, dx, pressed: false, click: undefined }, 'head', 100 + i * 60)).toBeUndefined();
    expect(controller.handlePointer({ ...head(dx), pressed: true }, 'head', 500 + i * 60)).toBeUndefined();
  }
});

it('静止后平滑回正，位置不变的按键释放不会续期，移出范围会提前衰减', () => {
  const controller = new MouseReaction();
  controller.handlePointer(pointer(), undefined, 0);
  const steady = controller.sample(1800, true);
  controller.handlePointer(pointer({ pressed: true }), undefined, 1850);
  controller.handlePointer(pointer(), undefined, 1900);
  const settling = controller.sample(2270, true);
  expect(settling.active).toBe(true);
  expect(settling.transform.rotation).toBeLessThan(steady.transform.rotation);
  expect(settling.transform.rotation).toBeGreaterThan(0);
  expect(controller.sample(2440, true)).toEqual({ active: false, transform: IDENTITY_TRANSFORM });

  controller.handlePointer(pointer({ dx: -90 }), undefined, 2800);
  controller.handlePointer(pointer({ dx: -900 }), undefined, 3000);
  expect(controller.sample(3120, true).active).toBe(true);
  expect(controller.sample(3400, true).active).toBe(false);
});

it('宠物点击的位置产生轻微回弹，重置后清除方向和姿态', () => {
  const controller = new MouseReaction();
  controller.petClick(-40, 0, 100);
  expect(controller.sample(200, true)).toMatchObject({ active: true, lookDirectionIndex: 12 });
  expect(controller.sample(200, true).transform.offsetY).toBeLessThan(0);
  controller.reset();
  expect(controller.sample(201, true)).toEqual({ active: false, transform: IDENTITY_TRANSFORM });
});

it('累计 20Hz 采样的小幅位移，忽略回转前的短抖动', () => {
  const controller = new MouseReaction();
  const positions = [-10, -8, -6, -4, -2, 0, -2, 1, -1, -3, -5, -7, -9, -7, -5, -3, -1, 1];
  const feedback = positions.map((dx, i) => controller.handlePointer(head(dx), 'head', i * 50)?.effect?.kind);
  expect(feedback.filter((kind) => kind === 'heart')).toHaveLength(1);
});

it('快速划过完整轮廓时用缓存的 alpha 跨度识别，两端都透明也能响应', () => {
  const mask = { width: 100, height: 100, runs: [[71, 40, 60] as [number, number, number]] };
  for (const [y, expected] of [[0.715, 'note'], [0.73, undefined]] as const) {
    const controller = new MouseReaction();
    controller.handlePointer(pointer({ x: 0.1, y, dx: -96 }), undefined, 0, mask);
    const result = controller.handlePointer(pointer({ x: 0.9, y, dx: 96 }), undefined, 50, mask);
    expect(result?.effect?.kind).toBe(expected);
    if (expected) expect(result?.effect?.x).toBeCloseTo(0.5);
  }
});
