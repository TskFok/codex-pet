import { expect, it, vi } from 'vitest';
import { PetEffects } from './effects';
import { IDENTITY_TRANSFORM } from './idle-actions';
import { WorkChoreographer } from './work-action';
import {
  canDrawWorkScene, drawWorkBackdrop, drawWorkForeground, drawWorkLight, workScene, workSpriteBounds,
} from './work-scene';

const v1 = { hasLookDirections: false, availableStates: new Set(['idle', 'waiting', 'review', 'running']) };
const v2 = { ...v1, hasLookDirections: true };

function canvasContext() {
  const methods = [
    'save', 'restore', 'translate', 'scale', 'transform', 'rotate', 'beginPath', 'moveTo', 'lineTo',
    'quadraticCurveTo', 'bezierCurveTo', 'closePath', 'rect', 'clip', 'fill', 'stroke', 'fillRect', 'ellipse', 'fillText', 'strokeText',
  ] as const;
  const mock = Object.fromEntries(methods.map((method) => [method, vi.fn()])) as Record<typeof methods[number], ReturnType<typeof vi.fn>>;
  const gradient = { addColorStop: vi.fn() };
  const fills: unknown[] = [];
  const strokes: unknown[] = [];
  const context = {
    ...mock, globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '', strokeStyle: '',
    createRadialGradient: vi.fn(() => gradient), createLinearGradient: vi.fn(() => gradient),
  };
  mock.fill.mockImplementation(() => fills.push(context.fillStyle));
  mock.stroke.mockImplementation(() => strokes.push(context.strokeStyle));
  return { context: context as unknown as CanvasRenderingContext2D, mock, gradient, fills, strokes };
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
  expect(sprint.transform).not.toEqual(IDENTITY_TRANSFORM);
  const thinking = at(5200);
  expect(thinking).toMatchObject({ phase: 'thinking', phaseMs: 0, keyGlow: 0 });
  expect(at(6900).scroll).toBe(thinking.scroll);
  expect(at(7000)).toMatchObject({ phase: 'confirm', phaseMs: 0 });
  const confirm = at(7200);
  expect(confirm).toMatchObject({ keyIndex: 11, completion: 1, scroll: thinking.scroll });
  expect(confirm.transform.offsetY).toBeLessThan(0);
  const hop = at(7295);
  expect(hop.transform.scaleY - 1 - hop.transform.offsetY).toBeLessThan(0.035);
  expect(hop.keyGlow).toBeGreaterThan(0.6);
  expect(at(7900)).toMatchObject({ phase: 'typing', phaseMs: 0, entrance: 1, scroll: thinking.scroll });
});

it('根据可用精灵帧选择专注、低头扫视、审视与确认姿势', () => {
  const sample = (ms: number, options = v1) => {
    const work = new WorkChoreographer();
    work.start(0);
    return work.update(ms, options);
  };
  expect(sample(180)).toMatchObject({ spriteState: 'idle' });
  expect(sample(240).transform).not.toEqual(sample(340).transform);
  expect(sample(180, v2).lookDirectionIndex).toBe(11);
  expect(sample(500, v2).lookDirectionIndex).toBe(12);
  expect(sample(3600, v2).lookDirectionIndex).toBe(12);
  for (const cycleStart of [0, 7900]) {
    const typingLooks = new Set(Array.from({ length: 32 }, (_, i) => sample(cycleStart + i * 100, v2).lookDirectionIndex));
    const sprintLooks = new Set(Array.from({ length: 20 }, (_, i) => sample(cycleStart + 3200 + i * 100, v2).lookDirectionIndex));
    expect(typingLooks).toEqual(new Set([11, 12, 10]));
    expect(sprintLooks).toEqual(new Set([11, 12, 10]));
  }
  expect(sample(5550, v2).lookDirectionIndex).toBe(13);
  expect(sample(6000, v2)).toMatchObject({ spriteState: 'review', spriteMs: 240, lookDirectionIndex: undefined });
  expect(sample(6460, v2).lookDirectionIndex).toBe(13);
  expect(sample(6870, v2).lookDirectionIndex).toBe(12);
  expect(sample(6000)).toMatchObject({ spriteState: 'review', lookDirectionIndex: undefined });
  expect(sample(7100).spriteState).toBe('running');
  expect(sample(7350).spriteState).toBe('idle');
  expect(sample(7200, v2).lookDirectionIndex).toBe(11);
  expect(sample(3600).transform.rotation).toBeLessThan(0);
  expect(sample(6000).transform.rotation).toBeGreaterThan(0);
  const waitingOnly = { ...v1, availableStates: new Set(['waiting']) };
  expect(sample(3600, waitingOnly).spriteState).toBe('waiting');
  expect([12, 13]).toContain(sample(6000, { ...waitingOnly, hasLookDirections: true }).lookDirectionIndex);
  expect(sample(7100, waitingOnly).spriteState).toBe('waiting');
  expect(sample(7100, { ...v1, availableStates: new Set(['custom']) }).spriteState).toBeUndefined();
});

it('冲刺和确认各自触发粒子，跳过过期脉冲且重置后从头播放', () => {
  const work = new WorkChoreographer();
  const at = (ms: number) => work.update(ms, v1);
  expect(at(0).effects).toEqual([]);
  expect(at(490).effects).toEqual([expect.objectContaining({ kind: 'sparkle' })]);
  expect(at(3609).effects).toEqual([]);
  const [code] = at(3610).effects;
  expect(code).toMatchObject({ kind: 'code', bounce: 0 });
  expect(code.x).toBeLessThan(0.4);
  expect(code.y).toBeLessThan(0.25);
  expect(at(3700).effects).toEqual([]);
  const [sweat] = at(4000).effects;
  expect(sweat).toMatchObject({ kind: 'sweat', bounce: 0 });
  expect(sweat.x).toBeGreaterThan(0.85);
  expect(sweat.y).toBeLessThan(0.45);
  const confirmation = at(7260).effects;
  expect(confirmation.map(({ kind }) => kind)).toEqual(['sparkle', 'code']);
  for (const effect of confirmation) {
    expect(effect.x).toBeLessThan(0.45);
    expect(effect.y).toBeLessThanOrEqual(0.4);
  }
  expect(at(7260).effects).toEqual([]);
  expect(at(7900 * 7 + 4900).effects).toEqual([]);
  expect(at(7900 * 7 + 7150).effects.map(({ kind }) => kind)).toEqual(['sparkle']);
  work.reset();
  expect(at(70000)).toMatchObject({ phase: 'typing', elapsedMs: 0, entrance: 0, effects: [] });
  expect(at(73610).effects.map(({ kind }) => kind)).toEqual(['code']);
});

it('舞台全宽裁剪，异形窗口等比贴底，精灵缩小并向右入座', () => {
  const viewport = { x: 40, y: 260, width: 160, height: 180 };
  const scene = workScene(viewport, 240, 440)!;
  expect(scene).toEqual({ x: 0, y: 260, scale: 1, clip: { x: 0, y: 260, width: 240, height: 180 } });
  expect(workSpriteBounds(scene, viewport, 0)).toEqual(viewport);
  const seated = workSpriteBounds(scene, viewport, 1);
  expect(seated.x + seated.width / 2).toBeCloseTo(153);
  expect(seated.y + seated.height).toBeCloseTo(423);
  expect(seated.width / viewport.width).toBeCloseTo(0.89);
  expect(seated.y).toBeGreaterThan(viewport.y);
  const halfway = workSpriteBounds(scene, viewport, 0.875);
  expect(halfway.x).toBeGreaterThan(viewport.x);
  expect(halfway.x).toBeLessThan(seated.x);

  const wide = workScene({ x: 62, y: 97.5, width: 186, height: 82.5 }, 310, 180)!;
  expect(wide.clip).toEqual({ x: 0, y: 97.5, width: 310, height: 82.5 });
  expect(wide.y).toBeCloseTo(97.5);
  expect(wide.x).toBeCloseTo(100);
  expect(wide.scale).toBeCloseTo(82.5 / 180);
  const narrow = workScene({ x: 20, y: 100, width: 60, height: 180 }, 100, 280)!;
  expect(narrow).toMatchObject({ x: 0, y: 205, scale: 100 / 240 });
  expect(workScene(viewport, 0, 440)).toBeUndefined();
  expect(workScene(viewport, 240, 260)).toBeUndefined();
  expect(workScene({ ...viewport, y: 439.5 }, 240, 440)).toBeUndefined();
});

it('椅子和屏幕位于后景，桌面和键盘位于前景，两层共享全宽裁剪', () => {
  const { context, mock, fills } = canvasContext();
  const scene = workScene({ x: 40, y: 260.2, width: 160, height: 179.8 }, 240, 440)!;
  const work = new WorkChoreographer();
  const first = work.update(0, v2);
  drawWorkBackdrop(context, scene, first);
  drawWorkForeground(context, scene, first);
  expect(mock.save).not.toHaveBeenCalled();

  drawWorkBackdrop(context, scene);
  expect(mock.rect).toHaveBeenCalledExactlyOnceWith(0, 261, 240, 179);
  expect(fills).toContain('#1a315c');
  expect(fills).not.toContain('#fff9ed');
  expect(mock.fillRect).not.toHaveBeenCalled();
  drawWorkForeground(context, scene);
  expect(fills).toContain('#fff9ed');
  expect(mock.transform).toHaveBeenCalledWith(1, 0.106, -0.7, 1, 0, 0);
  expect(mock.save.mock.calls.length).toBe(mock.restore.mock.calls.length);

  const active = work.update(110, v2);
  drawWorkLight(context, scene, active);
  expect(context.globalCompositeOperation).toBe('source-atop');
  expect(mock.fillRect).toHaveBeenCalledWith(77, 6, 100, 144);
  const minimal = { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
  expect(canDrawWorkScene(minimal)).toBe(false);
  expect(() => {
    drawWorkBackdrop(minimal, scene, active);
    drawWorkForeground(minimal, scene, active);
    drawWorkLight(minimal, scene, active);
  }).not.toThrow();
});

it('普通打字绘制单弧线，冲刺加快按键节拍并绘制双弧线，回车有敲击反馈', () => {
  const { context, mock } = canvasContext();
  const scene = workScene({ x: 0, y: 0, width: 100, height: 100 }, 100, 100)!;
  const work = new WorkChoreographer();
  work.start(0);
  const drawAt = (ms: number) => {
    mock.quadraticCurveTo.mockClear();
    drawWorkForeground(context, scene, work.update(ms, v1));
    return mock.quadraticCurveTo.mock.calls
      .filter(([controlX, , endX]) => (controlX === 123.5 && endX === 129) || (controlX === 133.7 && endX === 139)).length;
  };
  expect(drawAt(1160)).toBe(0);
  expect(drawAt(1200)).toBe(1);
  expect(drawAt(4115)).toBe(2);
  expect(drawAt(5800)).toBe(0);
  expect(drawAt(7295)).toBe(1);
  const keyChanges = (start: number) => {
    const sampler = new WorkChoreographer();
    sampler.start(0);
    return new Set(Array.from({ length: 41 }, (_, i) => sampler.update(start + i * 20, v1).keyIndex)).size;
  };
  expect(keyChanges(3500)).toBeGreaterThan(keyChanges(300));
});

it('思考时网络节点脉动，确认时助手状态卡显示通过勾号', () => {
  const { context, gradient, fills, strokes } = canvasContext();
  const scene = workScene({ x: 0, y: 0, width: 240, height: 180 }, 240, 180)!;
  const work = new WorkChoreographer();
  work.start(0);
  const nodeLight = () => gradient.addColorStop.mock.calls
    .filter(([at, color]) => at === 0 && color.startsWith('rgba(120, 223, 255')).slice(-1)[0]?.[1];
  drawWorkBackdrop(context, scene, work.update(5500, v1));
  const first = nodeLight();
  drawWorkBackdrop(context, scene, work.update(5800, v1));
  expect(first).toBeDefined();
  expect(nodeLight()).not.toBe(first);
  expect(fills).not.toContain('#247b82');
  drawWorkBackdrop(context, scene, work.update(7200, v1));
  expect(fills).toContain('#247b82');
  expect(strokes).toContain('#22676c');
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
  expect(effects.bounceAt(125)).toBeUndefined();
  expect(() => effects.drawParticles({} as CanvasRenderingContext2D, 120, 76, 130)).not.toThrow();
  effects.clear();
  effects.drawParticles(context, 120, 76, 140);
  expect(mock.fillText).toHaveBeenCalledTimes(3);
  expect(effects.isActive(140)).toBe(false);
});
