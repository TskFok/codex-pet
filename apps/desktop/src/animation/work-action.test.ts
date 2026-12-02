import { parseHTML } from 'linkedom';
import { expect, it, vi } from 'vitest';
import { PetEffects } from './effects';
import { IDENTITY_TRANSFORM } from './idle-actions';
import { WorkScene3D } from './vrm/work-scene-3d';
import { WorkChoreographer } from './work-action';

const v1 = { hasLookDirections: false, availableStates: new Set(['idle', 'waiting', 'review', 'running']) };
const v2 = { ...v1, hasLookDirections: true };

function canvasContext() {
  const methods = [
    'save', 'restore', 'translate', 'scale', 'transform', 'rotate', 'beginPath', 'moveTo', 'lineTo',
    'quadraticCurveTo', 'bezierCurveTo', 'closePath', 'rect', 'clip', 'fill', 'stroke', 'fillRect', 'ellipse', 'fillText', 'strokeText',
  ] as const;
  const mock = Object.fromEntries(methods.map((method) => [method, vi.fn()])) as Record<typeof methods[number], ReturnType<typeof vi.fn>>;
  const gradient = { addColorStop: vi.fn() };
  const context = {
    ...mock, globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '', strokeStyle: '',
    createRadialGradient: vi.fn(() => gradient), createLinearGradient: vi.fn(() => gradient),
  };
  return { context: context as unknown as CanvasRenderingContext2D, mock, gradient };
}

it('按四个阶段循环，220ms 内平滑淡入，代码滚动连续且冲刺更快', () => {
  const work = new WorkChoreographer();
  work.start(1000);
  const at = (ms: number) => work.update(ms + 1000, v1);
  expect(at(0)).toMatchObject({ phase: 'typing', phaseMs: 0, entrance: 0, transform: IDENTITY_TRANSFORM });
  expect(at(110).entrance).toBe(0.875);
  expect(at(220).entrance).toBe(1);
  const typing = at(3000);
  const sprintStart = at(3200);
  const sprint = at(3400);
  expect(typing.phase).toBe('typing');
  expect(sprintStart).toMatchObject({ phase: 'sprint', phaseMs: 0 });
  expect(sprint.scroll - sprintStart.scroll).toBeGreaterThan(sprintStart.scroll - typing.scroll);
  const thinking = at(5200);
  expect(thinking).toMatchObject({ phase: 'thinking', phaseMs: 0, keyGlow: 0 });
  expect(at(6900).scroll).toBe(thinking.scroll);
  expect(at(7000)).toMatchObject({ phase: 'confirm', phaseMs: 0 });
  const confirm = at(7200);
  expect(confirm).toMatchObject({ keyIndex: 11, completion: 1, scroll: thinking.scroll });
  expect(at(7900)).toMatchObject({ phase: 'typing', phaseMs: 0, entrance: 1, scroll: thinking.scroll });
});

it('冲刺和确认各自触发粒子，跳过过期脉冲且重置后从头播放', () => {
  const work = new WorkChoreographer();
  const at = (ms: number) => work.update(ms, v1);
  expect(at(0).effects).toEqual([]);
  expect(at(490).effects).toEqual([expect.objectContaining({ kind: 'sparkle' })]);
  const [code] = at(3610).effects;
  expect(code).toMatchObject({ kind: 'code', bounce: 0 });
  const [sweat] = at(4000).effects;
  expect(sweat).toMatchObject({ kind: 'sweat', bounce: 0 });
  const confirmation = at(7260).effects;
  expect(confirmation.map(({ kind }) => kind)).toEqual(['sparkle', 'code']);
  work.reset();
  expect(at(70000)).toMatchObject({ phase: 'typing', elapsedMs: 0, entrance: 0, effects: [] });
});

it('3D 工位道具随运行态弹性显隐，并包含办公椅、书桌、显示器、键盘、台灯与杯本道具', () => {
  const { document } = parseHTML('<html><body></body></html>');
  vi.stubGlobal('document', document);
  try {
    const scene3d = new WorkScene3D();
    expect(scene3d.group.visible).toBe(false);
    // 2 盏点光源 + 6 组 3D 道具（椅、桌、显示器、键鼠、台灯、杯本）
    expect(scene3d.group.children.length).toBe(8);

    const work = new WorkChoreographer();
    work.start(0);
    scene3d.update(work.update(0, v2), 0);
    expect(scene3d.group.visible).toBe(false);

    scene3d.update(work.update(110, v2), 110);
    expect(scene3d.group.visible).toBe(true);
    expect(scene3d.group.scale.x).toBeGreaterThan(0.9);

    scene3d.update(work.update(240, v2), 240);
    expect(scene3d.group.scale.x).toBeCloseTo(1, 3);

    scene3d.update(undefined, 300);
    expect(scene3d.group.visible).toBe(false);
    scene3d.dispose();
  } finally {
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
