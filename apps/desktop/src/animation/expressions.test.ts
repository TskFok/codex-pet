import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PetManifest } from '../types';
import {
  drawExpressionAccent,
  EXPRESSION_IDS,
  expressionTransform,
  isPetExpressionId,
  PetExpressionController,
} from './expressions';
import { IDENTITY_TRANSFORM } from './idle-actions';
import { PetRenderer } from './renderer';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PetExpressionController', () => {
  it('按优先级抢占与到期自动清理，并输出平滑的淡入淡出包络', () => {
    const controller = new PetExpressionController();
    expect(controller.sample(0)).toBeUndefined();

    expect(controller.trigger('happy', 100, { durationMs: 1000, priority: 3 })).toBe(true);
    expect(controller.currentId).toBe('happy');
    // 低优先级不覆盖高优先级
    expect(controller.trigger('sleepy', 200, { durationMs: 1000, priority: 1 })).toBe(false);
    expect(controller.currentId).toBe('happy');
    // 同级或更高优先级立即切换
    expect(controller.trigger('angry', 300, { durationMs: 1000, priority: 3 })).toBe(true);
    expect(controller.currentId).toBe('angry');

    const mid = controller.sample(700)!;
    expect(mid.id).toBe('angry');
    expect(mid.alpha).toBeCloseTo(1, 3);
    expect(controller.sample(1250)!.alpha).toBeLessThan(1);
    expect(controller.sample(1300)).toBeUndefined();
    expect(controller.currentId).toBeUndefined();
  });

  it('校验全部表情标识与程序化微动数值范围', () => {
    for (const id of EXPRESSION_IDS) {
      expect(isPetExpressionId(id)).toBe(true);
      const t = expressionTransform({
        id,
        elapsedMs: 320,
        durationMs: 2000,
        progress: 0.16,
        alpha: 1,
        priority: 3,
      });
      expect(Number.isFinite(t.offsetX)).toBe(true);
      expect(Number.isFinite(t.offsetY)).toBe(true);
      expect(t.scaleX).toBeGreaterThan(0.85);
      expect(t.scaleX).toBeLessThan(1.15);
      expect(t.scaleY).toBeGreaterThan(0.85);
      expect(t.scaleY).toBeLessThan(1.15);
      expect(Math.abs(t.rotation)).toBeLessThan(0.2);
    }
    expect(isPetExpressionId('unknown')).toBe(false);
    expect(isPetExpressionId(null)).toBe(false);
  });

  it('头顶表情动效在完整和精简绘图上下文中均安全渲染', () => {
    const fullCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      font: '',
      textAlign: 'center',
      textBaseline: 'middle',
    } as unknown as CanvasRenderingContext2D;

    const bounds = { x: 40, y: 260, width: 160, height: 180 };
    for (const id of EXPRESSION_IDS) {
      drawExpressionAccent(
        fullCtx,
        bounds,
        IDENTITY_TRANSFORM,
        { id, elapsedMs: 260, durationMs: 2000, progress: 0.13, alpha: 1, priority: 3 },
        false,
      );
      drawExpressionAccent(
        fullCtx,
        bounds,
        IDENTITY_TRANSFORM,
        { id, elapsedMs: 260, durationMs: 2000, progress: 0.13, alpha: 1, priority: 3 },
        true,
        0.5,
        1,
        'left',
      );
    }
    expect(fullCtx.save).toHaveBeenCalled();
    expect(fullCtx.restore).toHaveBeenCalled();

    const minimalCtx = {
      drawImage: vi.fn(),
      clearRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    expect(() =>
      drawExpressionAccent(
        minimalCtx,
        bounds,
        IDENTITY_TRANSFORM,
        { id: 'angry', elapsedMs: 200, durationMs: 2000, progress: 0.1, alpha: 1, priority: 3 },
        true,
      ),
    ).not.toThrow();
  });

  it('PetRenderer 在拥有表情矩形时按情绪、打盹与拖拽切换对应表情帧', async () => {
    const frames: Array<(ts: number) => void> = [];
    vi.stubGlobal('requestAnimationFrame', (cb: (ts: number) => void) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        decode() {
          return Promise.resolve();
        }
      },
    );

    const canvas = {
      width: 240,
      height: 440,
      clientWidth: 240,
      clientHeight: 440,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;

    const manifest: PetManifest = {
      version: 2,
      id: 'expr-pet',
      name: '表情测试宠',
      model: {
        path: 'model.vrm',
        scale: 1,
        yOffset: 0,
        cameraFov: 26,
        cameraDistance: 2.45,
        cameraTargetY: 0.52,
      },
      expressionMap: {
        happy: 'happy',
        sleepy: 'relaxed',
        surprised: 'surprised',
        angry: 'angry',
      },
    };

    const onDraw = vi.fn();
    const renderer = new PetRenderer({ resolveModelUrl: () => 'model.vrm', onDraw });
    await renderer.mount(canvas, manifest, 'model.vrm');
    renderer.setVisible(true, 0);

    // 显式表情触发 -> 记录 happy 状态
    expect(renderer.setExpression('happy', 100, { durationMs: 1200, priority: 3 })).toBe(true);
    expect(renderer.getActiveExpression()).toBe('happy');
    frames.shift()!(200);
    expect(onDraw.mock.lastCall?.[2].clipId).toBe('idle');

    // 打盹待机动作 -> 切换到坐姿打盹动作 sit-doze
    renderer.clearExpression();
    renderer.playIdleAction('doze', 300, 1000);
    frames.shift()!(600);
    expect(onDraw.mock.lastCall?.[2].clipId).toBe('sit-doze');

    // 拖拽提起 -> 切换到 drag-dangle 悬空挣扎动作
    renderer.setEdgePeek({ side: null, dragging: true }, 1000);
    frames.shift()!(1200);
    expect(onDraw.mock.lastCall?.[2].clipId).toBe('drag-dangle');

    renderer.dispose();
  });
});

it('失落表情默认持续数秒并带有垂肩微动', () => {
  expect(isPetExpressionId('sad')).toBe(true);
  const controller = new PetExpressionController();
  controller.trigger('sad', 100);
  const mid = controller.sample(1200)!;
  expect(expressionTransform(mid)).toMatchObject({
    offsetY: expect.any(Number),
    scaleY: expect.any(Number),
  });
  expect(expressionTransform(mid).offsetY).toBeGreaterThan(0);
  expect(expressionTransform(mid).scaleY).toBeLessThan(1);
  expect(controller.sample(3100)).toBeUndefined();
});
