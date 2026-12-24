import type { FrameRect } from '../types';
import type { AlphaMask } from './hit-mask';

/**
 * 桌宠的定位框（未缩放的逻辑像素）。站位、贴边、气泡与 [0, 1] 归一化坐标都以它为准。
 * 窗口在定位框左右和下方各留一圈透明边，尾巴、裙摆等伸出定位框的部分因此能完整显示。
 * 以下数值与原生端 placement.rs 一致。
 */
export const PET_FRAME_WIDTH = 240;
export const PET_FRAME_HEIGHT = 440;
export const PET_SIDE_BLEED = 80;
export const PET_BOTTOM_BLEED = 32;
const CANVAS_WIDTH = PET_FRAME_WIDTH + 2 * PET_SIDE_BLEED;
const CANVAS_HEIGHT = PET_FRAME_HEIGHT + PET_BOTTOM_BLEED;

/** 给定画布尺寸，返回定位框在其中的范围。 */
export type FrameLocator = (width: number, height: number) => FrameRect;

export const petFrame: FrameLocator = (width, height) => ({
  x: (width * PET_SIDE_BLEED) / CANVAS_WIDTH,
  y: 0,
  width: (width * PET_FRAME_WIDTH) / CANVAS_WIDTH,
  height: (height * PET_FRAME_HEIGHT) / CANVAS_HEIGHT,
});

/** 画布没有透明边，定位框即整个画布。 */
export const fullFrame: FrameLocator = (width, height) => ({ x: 0, y: 0, width, height });

/** 截取掩码的 [left, right) 列，画布尺寸不变。 */
export function clipMaskColumns(mask: AlphaMask, left: number, right: number): AlphaMask {
  const from = Math.max(0, Math.round(left));
  const to = Math.min(mask.width, Math.round(right));
  if (from === 0 && to === mask.width) return mask;
  const runs: AlphaMask['runs'] = [];
  for (const [row, start, end] of mask.runs) {
    const l = Math.max(from, start);
    const r = Math.min(to, end);
    if (l < r) runs.push([row, l, r]);
  }
  return { width: mask.width, height: mask.height, runs };
}

/** 把画布掩码换算到定位框坐标，超出定位框的部分舍去。 */
export function frameMask(mask: AlphaMask, frame: FrameRect): AlphaMask {
  const x = Math.round(frame.x);
  const y = Math.round(frame.y);
  const width = Math.round(frame.width);
  const height = Math.round(frame.height);
  if (x === 0 && y === 0 && width === mask.width && height === mask.height) return mask;
  const runs: AlphaMask['runs'] = [];
  for (const [row, left, right] of clipMaskColumns(mask, x, x + width).runs) {
    if (row >= y && row < y + height) runs.push([row - y, left - x, right - x]);
  }
  return { width, height, runs };
}
