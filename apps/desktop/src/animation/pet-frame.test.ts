import { expect, it } from 'vitest';
import { clipMaskColumns, frameMask, petFrame } from './pet-frame';

it('定位框在任意缩放下保持 240×440，左右与下方留出透明边', () => {
  expect(petFrame(400, 472)).toEqual({ x: 80, y: 0, width: 240, height: 440 });
  expect(petFrame(800, 944)).toEqual({ x: 160, y: 0, width: 480, height: 880 });
});

it('贴边时只截掉指定的列，画布尺寸不变', () => {
  const mask = {
    width: 10,
    height: 2,
    runs: [
      [0, 0, 2],
      [0, 1, 6],
      [1, 5, 10],
    ] as [number, number, number][],
  };
  expect(clipMaskColumns(mask, 0, 10)).toBe(mask);
  expect(clipMaskColumns(mask, 2, 10)).toEqual({
    width: 10,
    height: 2,
    runs: [
      [0, 2, 6],
      [1, 5, 10],
    ],
  });
});

it('掩码换算到定位框坐标时舍去透明边里的部分', () => {
  const mask = {
    width: 400,
    height: 472,
    runs: [
      [100, 60, 120],
      [200, 10, 40],
      [460, 100, 300],
    ] as [number, number, number][],
  };
  expect(frameMask(mask, petFrame(400, 472))).toEqual({
    width: 240,
    height: 440,
    runs: [[100, 0, 40]],
  });
});
