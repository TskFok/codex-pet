import { parseHTML } from 'linkedom';
import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { PetEffects } from './effects';
import { IDENTITY_TRANSFORM } from './idle-actions';
import { WorkScene3D } from './vrm/work-scene-3d';
import {
  WORK_CYCLE_MS,
  WORK_ENTER_MS,
  WORK_EXIT_MS,
  WORK_SPRINT_MS,
  WORK_THINKING_MS,
  WORK_TYPING_MS,
  WorkChoreographer,
} from './work-action';

const v1 = {
  hasLookDirections: false,
  availableStates: new Set(['idle', 'waiting', 'review', 'running']),
};
const v2 = { ...v1, hasLookDirections: true };

function canvasContext() {
  const methods = [
    'save',
    'restore',
    'translate',
    'scale',
    'transform',
    'rotate',
    'beginPath',
    'moveTo',
    'lineTo',
    'quadraticCurveTo',
    'bezierCurveTo',
    'closePath',
    'rect',
    'clip',
    'fill',
    'stroke',
    'fillRect',
    'ellipse',
    'fillText',
    'strokeText',
  ] as const;
  const mock = Object.fromEntries(methods.map((method) => [method, vi.fn()])) as Record<
    (typeof methods)[number],
    ReturnType<typeof vi.fn>
  >;
  const gradient = { addColorStop: vi.fn() };
  const context = {
    ...mock,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    createRadialGradient: vi.fn(() => gradient),
    createLinearGradient: vi.fn(() => gradient),
  };
  return { context: context as unknown as CanvasRenderingContext2D, mock, gradient };
}

it('按六段式完整生命周期运转：enter -> typing -> sprint -> thinking -> confirm 循环，退出时平滑播放 exit', () => {
  const work = new WorkChoreographer();
  work.start(1000);
  const at = (ms: number) => work.update(ms + 1000, v2);

  // 1. work-enter (0 ~ 450ms)
  expect(at(0)).toMatchObject({
    phase: 'enter',
    phaseMs: 0,
    entrance: 0,
    lookTarget: 'user',
    transform: IDENTITY_TRANSFORM,
  });
  expect(at(225).entrance).toBeCloseTo(0.875, 3);
  expect(at(225).lookTarget).toBe('screen');

  // 2. work-typing (450 ~ 3850ms)
  const typingStart = at(WORK_ENTER_MS);
  expect(typingStart).toMatchObject({ phase: 'typing', phaseMs: 0, entrance: 1, cycle: 0 });
  const typingLate = at(WORK_ENTER_MS + WORK_TYPING_MS - 200);

  // 3. work-sprint (3850 ~ 6050ms)，滚屏速率高于 typing
  const sprintAt = WORK_ENTER_MS + WORK_TYPING_MS;
  const sprintStart = at(sprintAt);
  const sprintMid = at(sprintAt + 200);
  const sprintLate = at(sprintAt + 1500);
  expect(sprintStart).toMatchObject({ phase: 'sprint', phaseMs: 0, expression: 'confused' });
  expect(sprintLate.expression).toBe('excited');
  expect(sprintMid.scroll - sprintStart.scroll).toBeGreaterThan(
    sprintStart.scroll - typingLate.scroll,
  );

  // 4. work-think (6050 ~ 8450ms)，前段认真抿嘴看 R1 副卡，末段灵光一现 surprised
  const thinkAt = sprintAt + WORK_SPRINT_MS;
  const thinking = at(thinkAt);
  expect(thinking).toMatchObject({
    phase: 'thinking',
    phaseMs: 0,
    keyGlow: 0,
    lookTarget: 'thought',
    expression: 'confused',
  });
  expect(at(thinkAt + 2000)).toMatchObject({
    phase: 'thinking',
    lookTarget: 'screen',
    expression: 'surprised',
  });
  expect(at(thinkAt + 2200).scroll).toBe(thinking.scroll);

  // 5. work-confirm (8450 ~ 9550ms)，偶数轮 smug -> wink，奇数轮 excited
  const confirmAt = thinkAt + WORK_THINKING_MS;
  expect(at(confirmAt)).toMatchObject({ phase: 'confirm', phaseMs: 0, lookTarget: 'keyboard' });
  expect(at(confirmAt + 300)).toMatchObject({
    keyIndex: 23,
    completion: 1,
    lookTarget: 'user',
    expression: 'smug',
  });
  expect(at(confirmAt + 900)).toMatchObject({ expression: 'wink' });

  // 第二轮无缝切回 typing（不重复播放 enter），且奇数轮 confirm 切为 excited
  const cycle1Start = WORK_ENTER_MS + WORK_CYCLE_MS;
  expect(at(cycle1Start)).toMatchObject({
    phase: 'typing',
    phaseMs: 0,
    cycle: 1,
    entrance: 1,
    scroll: thinking.scroll,
  });
  const cycle1Confirm = cycle1Start + WORK_TYPING_MS + WORK_SPRINT_MS + WORK_THINKING_MS;
  expect(at(cycle1Confirm + 300)).toMatchObject({
    phase: 'confirm',
    cycle: 1,
    expression: 'excited',
  });

  // 6. work-exit (380ms)，entrance 从 1 平滑回落至 0 后自动结束
  const exitAt = 1000 + cycle1Confirm + 400;
  expect(work.beginExit(exitAt)).toBe(true);
  expect(work.isExiting).toBe(true);
  const exitMid = work.sampleExit(exitAt + WORK_EXIT_MS / 2);
  expect(exitMid).toMatchObject({ phase: 'exit', lookTarget: 'user' });
  expect(exitMid!.entrance).toBeCloseTo(0.5, 2);
  expect(work.sampleExit(exitAt + WORK_EXIT_MS)).toBeUndefined();
  expect(work.isExiting).toBe(false);
});

it('各阶段按语义 3D 锚点触发粒子，跳过过期脉冲且重置后从头播放', () => {
  const work = new WorkChoreographer();
  const at = (ms: number) => work.update(ms, v1);

  expect(at(0).effects).toEqual([]);
  expect(at(WORK_ENTER_MS + 840).effects).toEqual([
    expect.objectContaining({ kind: 'sparkle', anchor: 'keyboard' }),
  ]);

  const sprintAt = WORK_ENTER_MS + WORK_TYPING_MS;
  const [code] = at(sprintAt + 400).effects;
  expect(code).toMatchObject({ kind: 'code', anchor: 'screen', bounce: 0 });

  const [sweat] = at(sprintAt + 980).effects;
  expect(sweat).toMatchObject({ kind: 'sweat', anchor: 'head', bounce: 0 });

  const thinkAt = sprintAt + WORK_SPRINT_MS;
  expect(at(thinkAt + 500).effects).toEqual([
    expect.objectContaining({ kind: 'bubble', anchor: 'thought' }),
  ]);
  expect(at(thinkAt + 1960).effects).toEqual([
    expect.objectContaining({ kind: 'sparkle', anchor: 'thought' }),
  ]);

  const confirmAt = thinkAt + WORK_THINKING_MS;
  const confirmation = at(confirmAt + 330).effects;
  expect(confirmation.map(({ kind, anchor }) => [kind, anchor])).toEqual([
    ['sparkle', 'keyboard'],
    ['code', 'screen'],
  ]);

  work.reset();
  expect(at(70000)).toMatchObject({ phase: 'enter', elapsedMs: 0, entrance: 0, effects: [] });
});

it('深海全息开放工位随入场/退场弹性显隐，并按不同 VRM 骨架满足零遮挡几何不变式', () => {
  const { document } = parseHTML('<html><body></body></html>');
  vi.stubGlobal('document', document);
  try {
    const scene3d = new WorkScene3D();
    expect(scene3d.group.visible).toBe(false);
    // 2 盏点光源 + 5 组 3D 道具（无靠背高脚凳、全息主屏、R1 思维副卡、悬浮全息键带、深海气泡）
    expect(scene3d.group.children.length).toBe(7);

    // 校验工位初始标定的零遮挡不变式
    const ds = scene3d.calibration;
    expect(ds.keyboardTopY).toBeLessThanOrEqual(ds.seatedChestY - 0.04);
    expect(ds.stoolTopY).toBeLessThan(ds.seatedHipsY);
    expect(ds.screenCenter.x).toBeLessThan(ds.seatPosition.x - 0.35);

    // 校验更高比例角色（如小蓝精灵）动态标定仍满足零遮挡不变式
    const tall = scene3d.calibrate({
      hipsY: 0.51,
      chestY: 0.64,
      shoulderY: 0.68,
      headY: 0.78,
      footY: 0.08,
      upperArmLen: 0.16,
      forearmLen: 0.13,
      shinLen: 0.24,
    });
    expect(tall.keyboardTopY).toBeLessThanOrEqual(tall.seatedChestY - 0.04);
    expect(tall.stoolTopY).toBeGreaterThan(ds.stoolTopY);
    expect(tall.screenCenter.y).toBeGreaterThan(ds.screenCenter.y);

    // 验证入场 -> 稳定 -> 退场显隐
    const work = new WorkChoreographer();
    work.start(0);
    scene3d.update(work.update(0, v2), 0);
    expect(scene3d.group.visible).toBe(false);

    scene3d.update(work.update(225, v2), 225);
    expect(scene3d.group.visible).toBe(true);

    scene3d.update(work.update(WORK_ENTER_MS + 100, v2), WORK_ENTER_MS + 100);
    expect(scene3d.group.visible).toBe(true);

    work.beginExit(1000);
    scene3d.update(work.sampleExit(1000 + WORK_EXIT_MS / 2), 1000 + WORK_EXIT_MS / 2);
    expect(scene3d.group.visible).toBe(true);

    scene3d.update(work.sampleExit(1000 + WORK_EXIT_MS), 1000 + WORK_EXIT_MS);
    expect(scene3d.group.visible).toBe(false);
    scene3d.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('长裙无坐姿校正时抬高角色和全息道具，并将坐垫、支柱和脚踏环置于裙底下方', () => {
  const { document } = parseHTML('<html><body></body></html>');
  vi.stubGlobal('document', document);
  const scene = new WorkScene3D();
  try {
    const metrics = {
      hipsY: 0.2942,
      chestY: 0.397,
      shoulderY: 0.431,
      headY: 0.51,
      footY: 0.04,
      upperArmLen: 0.115,
      forearmLen: 0.088,
      shinLen: 0.115,
    };
    const base = scene.calibrate(metrics);
    const garment = {
      ...metrics,
      lowerGarmentDrop: 0.193,
      lowerGarmentRadius: 0.158,
      hasTail: true,
    };
    expect(scene.calibrate(garment, { hasPoseCorrectives: true })).toEqual(base);
    expect(scene.calibrate({ ...garment, lowerGarmentDrop: 0.06 })).toEqual(base);
    expect(scene.calibrate({ ...garment, shinLen: 0.28 }).seatPosition.y).toBeLessThanOrEqual(0.14);

    const supported = scene.calibrate(garment);
    const stool = scene.group.getObjectByName('work-stool')!;
    const seat = stool.children.find((child) => child instanceof THREE.Group)!;
    const stem = stool.children.find(
      (child) =>
        child instanceof THREE.Mesh &&
        child.geometry instanceof THREE.CylinderGeometry &&
        child.geometry.parameters.height === 1,
    )!;
    const footRing = stool.children.find(
      (child) => child instanceof THREE.Mesh && child.geometry instanceof THREE.TorusGeometry,
    )!;
    const seatBox = new THREE.Box3().setFromObject(seat);
    const stemBox = new THREE.Box3().setFromObject(stem);
    const ringBox = new THREE.Box3().setFromObject(footRing);

    expect(supported.seatPosition.y).toBeGreaterThan(base.seatPosition.y);
    expect(supported.seatPosition.y).toBeLessThanOrEqual(0.205);
    expect(supported.stoolTopY).toBeLessThan(supported.seatedHipsY - garment.lowerGarmentDrop);
    expect(seatBox.max.y).toBeLessThan(supported.seatedHipsY - garment.lowerGarmentDrop);
    expect(ringBox.max.y).toBeLessThan(seatBox.min.y);
    expect(stemBox.max.y).toBeLessThan(seatBox.max.y);
    expect(stemBox.max.y).toBeGreaterThan(seatBox.min.y);
    expect(seat.scale.x).toBeLessThan(1);
    expect(stool.position.x).toBeLessThan(supported.seatPosition.x);
    expect(stool.position.z).toBeGreaterThan(supported.seatPosition.z);
    expect(supported.keyboardTopY).toBeGreaterThan(base.keyboardTopY);
    expect(supported.keyboardTopY).toBeLessThanOrEqual(supported.seatedChestY - 0.04);
    expect(supported.screenCenter.y).toBeGreaterThan(base.screenCenter.y);
    expect(supported.screenCenter.x).toBeLessThan(supported.seatPosition.x - 0.35);

    expect(scene.calibrate(metrics)).toEqual(base);
    expect(seat.scale.x).toBe(1);
  } finally {
    scene.dispose();
    vi.unstubAllGlobals();
  }
});

it('低髋宽躯干的高脚凳低于坐姿躯干，同时为贴近髋部的胸口保留键盘间隙', () => {
  const { document } = parseHTML('<html><body></body></html>');
  vi.stubGlobal('document', document);
  const scene = new WorkScene3D();
  try {
    const metrics = {
      hipsY: 0.19,
      chestY: 0.24,
      shoulderY: 0.35,
      headY: 0.46,
      footY: 0.035,
      upperArmLen: 0.14,
      forearmLen: 0.12,
      shinLen: 0.105,
    };
    const base = scene.calibrate(metrics);
    const compact = { ...metrics, lowerTorso: { drop: 0.17, radius: 0.28 } };
    const supported = scene.calibrate(compact);
    const stool = scene.group.getObjectByName('work-stool')!;
    const keyboard = scene.group.getObjectByName('work-holo-keyboard')!;

    expect(supported.seatPosition.y).toBeGreaterThan(base.seatPosition.y);
    expect(new THREE.Box3().setFromObject(stool).max.y).toBeLessThan(
      supported.seatedHipsY - compact.lowerTorso.drop,
    );
    expect(new THREE.Box3().setFromObject(keyboard).max.y).toBeLessThanOrEqual(
      supported.keyboardTopY,
    );
    expect(supported.keyboardTopY).toBeLessThanOrEqual(supported.seatedChestY - 0.04);
    expect(supported.screenCenter.x).toBeLessThan(supported.seatPosition.x - 0.35);
    expect(scene.calibrate(compact, { hasPoseCorrectives: true })).toEqual(base);
  } finally {
    scene.dispose();
    vi.unstubAllGlobals();
  }
});

it('代码和汗滴粒子使用各自的绘制路径，并在清理后消失', () => {
  const { context, mock } = canvasContext();
  const effects = new PetEffects();
  effects.trigger({ kind: 'code', x: 0.5, y: 0.5, count: 3, bounce: 0 }, 0);
  effects.trigger({ kind: 'sweat', x: 0.5, y: 0.5, bounce: 0 }, 10);
  effects.drawParticles(context, 120, 76, 125);
  expect(mock.fillText.mock.calls.map(([symbol]) => symbol)).toEqual(['</>', '{}', '01']);
  expect(mock.quadraticCurveTo).toHaveBeenCalledTimes(4);
  expect(mock.fill).toHaveBeenCalledTimes(1);
  effects.clear();
  expect(effects.isActive(140)).toBe(false);
});
