import { expect, it } from 'vitest';
import { DIZZY_HOLD_MS, DragShake } from './drag-shake';

/** 按给定路径每 25 ms 上报一次位移，返回触发眩晕的时刻。 */
function play(shake: DragShake, path: (sec: number) => [number, number], endMs: number) {
  const triggered: number[] = [];
  let [px, py] = path(0);
  for (let t = 25; t <= endMs; t += 25) {
    const [x, y] = path(t / 1000);
    if (shake.push(x - px, y - py, t)) triggered.push(t);
    [px, py] = [x, y];
  }
  return triggered;
}

it.each([
  ['左右', (s: number): [number, number] => [70 * Math.sin(s * 18), 0]],
  ['上下', (s: number): [number, number] => [0, 70 * Math.sin(s * 18)]],
  ['斜向', (s: number): [number, number] => [50 * Math.sin(s * 18), 50 * Math.sin(s * 18)]],
  ['甩圈', (s: number): [number, number] => [60 * Math.cos(s * 18), 60 * Math.sin(s * 18)]],
])('%s快速晃动会晃晕，持续晃动只触发一次', (_, path) => {
  const shake = new DragShake();
  const triggered = play(shake, path, 4000);
  expect(triggered).toHaveLength(1);
  expect(triggered[0]).toBeLessThan(1500);
  expect(shake.dizzyMs(4000)).toBe(4000 - triggered[0]!);
  expect(shake.isDizzy(4000 + DIZZY_HOLD_MS)).toBe(false);
});

it.each([
  ['单向快速拖动', (s: number): [number, number] => [900 * s, 200 * s]],
  ['原地手抖', (s: number): [number, number] => [10 * Math.sin(s * 40), 8 * Math.cos(s * 40)]],
  ['慢悠悠来回挪', (s: number): [number, number] => [150 * Math.sin(s * 3), 0]],
  [
    '拖到目标后来回微调',
    (s: number): [number, number] =>
      s < 0.5 ? [800 * s, 0] : [400 + 40 * Math.sin(Math.min(s - 0.5, 0.8) * 8), 0],
  ],
])('%s不会误判为晃动', (_, path) => {
  expect(play(new DragShake(), path, 4000)).toEqual([]);
});

it('缓过来后再次晃动可以重新晃晕，重置后立即清醒', () => {
  const shake = new DragShake();
  const swing = (s: number): [number, number] => [70 * Math.sin(s * 18), 0];
  play(shake, swing, 2000);
  const later = 2000 + DIZZY_HOLD_MS + 500;
  let retriggered = 0;
  for (let i = 0; i < 12; i++) {
    if (shake.push(i % 2 ? 80 : -80, 0, later + i * 100)) retriggered++;
  }
  expect(retriggered).toBe(1);
  shake.reset();
  expect(shake.dizzyMs(later + 1200)).toBeUndefined();
});
