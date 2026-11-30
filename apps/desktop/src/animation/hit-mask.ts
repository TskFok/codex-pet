import type { FrameRect } from '../types';
export interface AlphaMask {
  width: number;
  height: number;
  /** 每个连续非透明像素段为 [行, 起点, 终点)，坐标含 Canvas 留白。 */
  runs: [number, number, number][];
}

type MaskPoint = { x: number; y: number };

/** 在归一化移动路径与不透明跨度的交集内取一点。 */
export function segmentAlphaHit(mask: AlphaMask, from: MaskPoint, to: MaskPoint): MaskPoint | undefined {
  const x = from.x * mask.width;
  const y = from.y * mask.height;
  const endX = to.x * mask.width;
  const endY = to.y * mask.height;
  if (Math.max(x, endX) < 0 || Math.min(x, endX) >= mask.width) return undefined;
  const firstRow = Math.max(0, Math.floor(Math.min(y, endY)));
  const lastRow = Math.min(mask.height - 1, Math.floor(Math.max(y, endY)));
  if (firstRow > lastRow) return undefined;

  const dx = endX - x;
  const dy = endY - y;
  let lo = 0;
  let hi = mask.runs.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (mask.runs[mid][0] < firstRow) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < mask.runs.length; i++) {
    const run = mask.runs[i];
    const row = run[0];
    const left = run[1];
    const right = run[2];
    if (row > lastRow) break;
    if (dx === 0 && (x < left || x >= right)) continue;
    const tx0 = dx === 0 ? 0 : (left - x) / dx;
    const tx1 = dx === 0 ? 1 : (right - x) / dx;
    const ty0 = dy === 0 ? 0 : (row - y) / dy;
    const ty1 = dy === 0 ? 1 : (row + 1 - y) / dy;
    const enter = Math.max(0, Math.min(tx0, tx1), Math.min(ty0, ty1));
    const leave = Math.min(1, Math.max(tx0, tx1), Math.max(ty0, ty1));
    if (enter < leave) {
      const t = (enter + leave) / 2;
      return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    }
  }
}

export class PoseMasks {
  private frames = new Map<string, AlphaMask>();
  private last?: FrameRect;
  private lastKey?: string;
  private width = 0;
  private height = 0;

  constructor(private readonly capacity = Infinity) {}

  resetDelivery(): void {
    this.last = undefined;
    this.lastKey = undefined;
  }

  hasCached(frame: FrameRect, width: number, height: number, region?: FrameRect): boolean {
    if (width !== this.width || height !== this.height) return false;
    const rx = region ? Math.max(0, Math.floor(region.x)) : 0;
    const ry = region ? Math.max(0, Math.floor(region.y)) : 0;
    const rw = region ? Math.max(0, Math.min(width - rx, Math.ceil(region.x + region.width) - rx)) : width;
    const rh = region ? Math.max(0, Math.min(height - ry, Math.ceil(region.y + region.height) - ry)) : height;
    const key = [frame.x, frame.y, frame.width, frame.height, rx, ry, rw, rh].join(',');
    return this.frames.has(key);
  }

  sample(
    frame: FrameRect,
    width: number,
    height: number,
    read: () => Uint8ClampedArray,
    region?: FrameRect,
    variant = '',
  ): AlphaMask | undefined {
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.frames.clear();
      this.lastKey = undefined;
      this.last = undefined;
    }
    const rx = region ? Math.max(0, Math.floor(region.x)) : 0;
    const ry = region ? Math.max(0, Math.floor(region.y)) : 0;
    const rw = region ? Math.max(0, Math.min(width - rx, Math.ceil(region.x + region.width) - rx)) : width;
    const rh = region ? Math.max(0, Math.min(height - ry, Math.ceil(region.y + region.height) - ry)) : height;
    const key = (variant ? `${variant}|` : '') + [frame.x, frame.y, frame.width, frame.height, rx, ry, rw, rh].join(',');
    if (frame === this.last && key === this.lastKey) return undefined;
    if (key === this.lastKey) { this.last = frame; return undefined; }
    const cached = this.frames.get(key);
    this.last = frame;
    this.lastKey = key;
    if (cached) return cached;
    const runs: AlphaMask['runs'] = [];
    if (rw > 0 && rh > 0) {
      const pixels = read();
      for (let y = 0; y < rh; y++) {
        let start = -1;
        for (let x = 0; x <= rw; x++) {
          const solid = x < rw && pixels[(y * rw + x) * 4 + 3] > 0;
          if (solid && start === -1) start = x;
          if (!solid && start >= 0) {
            runs.push([ry + y, rx + start, rx + x]);
            start = -1;
          }
        }
      }
    }
    const mask = { width, height, runs };
    this.frames.set(key, mask);
    if (this.frames.size > this.capacity) this.frames.delete(this.frames.keys().next().value!);
    return mask;
  }
}
