import { expect, it } from 'vitest';
import { EDGE_TRANSITION_MS, EdgePeek, edgeMaskReference, edgeTransform } from './edge-peek';

it('进入、途中反向和退出都从当前姿态缓动，最终回到原点', () => {
  const peek = new EdgePeek(() => 0);
  expect(peek.sample(0)).toBeUndefined();
  peek.setState({ side: 'left', dragging: false }, 10);
  expect(peek.sample(10)?.dock).toBe(0);
  const halfway = peek.sample(130)!;
  expect(halfway.dock).toBeCloseTo(-0.875);
  peek.setState({ side: null, dragging: true }, 130);
  expect(peek.sample(130)?.dock).toBe(halfway.dock);
  expect(peek.sample(250)?.dock).toBeCloseTo(-0.109375);
  expect(peek.isActive(369)).toBe(true);
  expect(peek.sample(130 + EDGE_TRANSITION_MS)).toBeUndefined();
});

it('左右姿态以脚下为支点向内倾，躲藏时支点落在画布之外', () => {
  const left = new EdgePeek(() => 0);
  const right = new EdgePeek(() => 0);
  left.setState({ side: 'left', dragging: false }, 0);
  right.setState({ side: 'right', dragging: false }, 0);
  const l = edgeTransform(left.sample(240)!, 240, 160);
  const r = edgeTransform(right.sample(240)!, 240, 160);
  expect(l.offsetX).toBe(-r.offsetX);
  expect(l.rotation).toBe(-r.rotation);
  expect(l.rotation).toBeGreaterThan(0);
  expect(120 + l.offsetX * 160).toBeCloseTo(-20);
  expect(120 + r.offsetX * 160).toBeCloseTo(260);
  expect(l.scaleY).toBe(r.scaleY);
});

it('等待后朝屏幕内侧张望，再缩回去并等待下一轮', () => {
  for (const side of ['left', 'right'] as const) {
    const peek = new EdgePeek(() => 0.5); // 4500ms 后开始，持续 2150ms
    peek.setState({ side, dragging: false }, 0);
    expect(peek.sample(4499)).toMatchObject({ phase: 'tucked', exposure: 0 });
    const lookStart = peek.sample(4500);
    expect(lookStart).toMatchObject({ phase: 'peeking', lookDirectionIndex: side === 'left' ? 4 : 12 });
    const firstGlance = peek.sample(5100);
    expect(firstGlance).toMatchObject({ phase: 'peeking', exposure: 0.5, lookDirectionIndex: side === 'left' ? 2 : 14 });
    expect(peek.sample(6200)?.lookDirectionIndex).toBe(side === 'left' ? 6 : 10);
    expect(peek.sample(6650)?.phase).toBe('tucked');
    expect(peek.sample(6890)?.exposure).toBe(0);
    expect(peek.sample(11149)?.phase).toBe('tucked');
    expect(peek.sample(11150)?.phase).toBe('peeking');
  }
});

it('拖动预览压住好奇探头，完成后悬停和紧急提醒逐步加大露出', () => {
  const peek = new EdgePeek(() => 0);
  peek.setState({ side: 'right', dragging: true }, 0);
  peek.setHovered(true, 100);
  expect(peek.sample(5000)).toMatchObject({ phase: 'preview', exposure: 0.125, breath: 0 });
  peek.setState({ side: 'right', dragging: false }, 5000);
  expect(peek.sample(5240)).toMatchObject({ phase: 'tucked', exposure: 0 });

  peek.setHovered(true, 5250);
  expect(peek.sample(5490)).toMatchObject({ phase: 'curious', exposure: 0.75 });
  peek.setUrgent(true, 5500);
  expect(peek.sample(5740)).toMatchObject({ phase: 'urgent', exposure: 1 });
  peek.setUrgent(false, 5800);
  expect(peek.sample(6040)).toMatchObject({ phase: 'curious', exposure: 0.75 });
  peek.setHovered(false, 6050);
  expect(peek.sample(6290)).toMatchObject({ phase: 'tucked', exposure: 0 });
});

it('惊吓脉冲短暂向内和向上探出，连续呼吸沿用同一份命中参考', () => {
  const peek = new EdgePeek(() => 0);
  peek.setState({ side: 'left', dragging: false }, 0);
  const tucked = peek.sample(280)!;
  const next = peek.sample(320)!;
  expect(tucked.breath).not.toBe(next.breath);
  expect(edgeMaskReference(tucked)).toEqual(edgeMaskReference(next));

  peek.startle(350);
  const pulse = peek.sample(440)!;
  const bounce = edgeTransform(pulse, 240, 160);
  const rest = edgeTransform(tucked, 240, 160);
  expect(bounce.offsetX).toBeGreaterThan(rest.offsetX);
  expect(bounce.offsetY).toBeLessThan(rest.offsetY);
  expect(edgeMaskReference(pulse).key).not.toBe(edgeMaskReference(tucked).key);
  expect(edgeMaskReference(peek.sample(770)!)).toEqual(edgeMaskReference(tucked));
});
