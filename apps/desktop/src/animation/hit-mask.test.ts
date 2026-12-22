import type * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { PoseMasks } from './hit-mask';
import { HitMask3D } from './vrm/hit-mask-3d';

it('逐姿态缓存真实绘制 alpha，保留半透明与空洞，尺寸变化后重新采样', () => {
  const cache = new PoseMasks();
  const pixels = new Uint8ClampedArray(8 * 4);
  [0, 1, 255, 0, 2, 0, 0, 255].forEach((alpha, i) => (pixels[i * 4 + 3] = alpha));
  const read = vi.fn(() => pixels);
  const a = { x: 0, y: 0, width: 2, height: 2 };
  const b = { ...a, x: 2 };
  const mask = cache.sample(a, 4, 2, read);
  expect(mask).toEqual({
    width: 4,
    height: 2,
    runs: [
      [0, 1, 3],
      [1, 0, 1],
      [1, 3, 4],
    ],
  });
  expect(cache.sample(a, 4, 2, read)).toBeUndefined();
  cache.sample(b, 4, 2, read);
  expect(cache.sample(a, 4, 2, read)).toBe(mask);
  cache.sample(a, 2, 4, read);
  expect(read).toHaveBeenCalledTimes(3);
});

it('不同动作引用同一个图集矩形时沿用已经安装的命中区域', () => {
  const cache = new PoseMasks();
  const frame = { x: 12, y: 0, width: 2, height: 1 };
  const read = vi.fn(() => new Uint8ClampedArray(8));
  cache.sample(frame, 2, 1, read);
  expect(cache.sample({ ...frame }, 2, 1, read)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
});

it('按子区域采样时把非透明跨度偏移到完整画布坐标', () => {
  const cache = new PoseMasks();
  const pixels = new Uint8ClampedArray(4 * 4);
  [0, 255, 255, 0].forEach((alpha, i) => (pixels[i * 4 + 3] = alpha));
  const mask = cache.sample({ x: 0, y: 0, width: 2, height: 2 }, 10, 12, () => pixels, {
    x: 3,
    y: 7,
    width: 2,
    height: 2,
  });
  expect(mask).toEqual({
    width: 10,
    height: 12,
    runs: [
      [7, 4, 5],
      [8, 3, 4],
    ],
  });
});

it('HitMask3D 在同行多段像素与非 4 倍数尺寸下输出严格按行升序且不重叠的 runs', () => {
  const hitMask = new HitMask3D();
  const mockRenderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clear: () => {},
    render: () => {},
    readRenderTargetPixels: (
      _t: unknown,
      _x: number,
      _y: number,
      w: number,
      h: number,
      buf: Uint8Array,
    ) => {
      buf.fill(0);
      // 在同一行放置左右两段分离的不透明像素（模拟双腿/双马尾）
      const row = Math.floor(h / 2);
      const setOpaque = (x: number, y: number) => {
        buf[(y * w + x) * 4 + 3] = 255;
      };
      setOpaque(2, row);
      setOpaque(w - 3, row);
    },
  } as unknown as THREE.WebGLRenderer;

  for (const [fullW, fullH] of [
    [240, 440],
    [480, 880],
    [243, 445],
  ]) {
    const mask = hitMask.sample(
      mockRenderer,
      {} as THREE.Scene,
      {} as THREE.Camera,
      fullW!,
      fullH!,
      1000,
      true,
    );
    expect(mask).toBeDefined();
    expect(mask!.runs.length).toBeGreaterThan(0);
    // 验证与原生端 AlphaMask::validate 完全一致的不变量
    for (const [row, left, right] of mask!.runs) {
      expect(row).toBeGreaterThanOrEqual(0);
      expect(row).toBeLessThan(fullH!);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThan(right);
      expect(right).toBeLessThanOrEqual(fullW!);
    }
    for (let i = 1; i < mask!.runs.length; i++) {
      const prev = mask!.runs[i - 1]!;
      const curr = mask!.runs[i]!;
      const ordered = prev[0] < curr[0] || (prev[0] === curr[0] && prev[2] <= curr[1]);
      expect(ordered).toBe(true);
    }
  }
  hitMask.dispose();
});
