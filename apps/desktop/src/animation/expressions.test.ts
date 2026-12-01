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

  it('校验全部 8 种表情标识与程序化微动数值范围', () => {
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
    }
    expect(fullCtx.save).toHaveBeenCalled();
    expect(fullCtx.restore).toHaveBeenCalled();

    const minimalCtx = { drawImage: vi.fn(), clearRect: vi.fn() } as unknown as CanvasRenderingContext2D;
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

    const drawImage = vi.fn();
    const ctx = { clearRect: vi.fn(), drawImage } as unknown as CanvasRenderingContext2D;
    const canvas = { width: 192, height: 208, clientWidth: 192, clientHeight: 208, getContext: () => ctx } as unknown as HTMLCanvasElement;

    const manifest: PetManifest = {
      version: 1,
      id: 'expr-pet',
      name: '表情测试宠',
      atlas: { path: 'atlas.webp', width: 192, height: 624, cellWidth: 192, cellHeight: 208 },
      animations: {
        idle: { loopStart: 0, frames: [{ rect: { x: 0, y: 0, width: 192, height: 208 }, durationMs: 200 }] },
      },
      expressions: {
        happy: { x: 0, y: 208, width: 192, height: 208 },
        sleepy: { x: 0, y: 416, width: 192, height: 208 },
        surprised: { x: 0, y: 208, width: 192, height: 208 },
        angry: { x: 0, y: 416, width: 192, height: 208 },
      },
    };

    const onDraw = vi.fn();
    const renderer = new PetRenderer({ resolveAtlasUrl: () => 'atlas.webp', onDraw });
    await renderer.mount(canvas, manifest, 'atlas.webp');
    renderer.setVisible(true, 0);

    // 显式表情触发 -> 绘制 happy 表情帧
    expect(renderer.setExpression('happy', 100, { durationMs: 1200, priority: 3 })).toBe(true);
    frames.shift()!(200);
    expect(onDraw.mock.lastCall?.[2].rect).toEqual(manifest.expressions!.happy);

    // 打盹待机动作 -> 切换到 sleepy 表情帧
    renderer.clearExpression();
    renderer.playIdleAction('doze', 300, 1000);
    frames.shift()!(600);
    expect(onDraw.mock.lastCall?.[2].rect).toEqual(manifest.expressions!.sleepy);

    // 拖拽提起 -> 初期 surprised，久拖超过 2200ms 切到 angry
    renderer.setEdgePeek({ side: null, dragging: true }, 1000);
    frames.shift()!(1200);
    expect(onDraw.mock.lastCall?.[2].rect).toEqual(manifest.expressions!.surprised);
    frames.shift()!(3500);
    expect(onDraw.mock.lastCall?.[2].rect).toEqual(manifest.expressions!.angry);

    renderer.dispose();
  });
});
