import { expect, it } from 'vitest';
import { DragLift, DRAG_LIFT_EXIT_MS } from './drag-lift';
import { raiseMask } from './hit-mask';
import { PetRise } from './pet-rise';

const FULL = 1 / 440;
/** 提起动作 1 模型单位约合 160 点。 */
const toRise = (offsetY: number) => offsetY * 160 * FULL;
const last = (values: number[]) => values[values.length - 1]!;

function harness() {
  const rise = new PetRise();
  const lift = new DragLift();
  let now = 0;
  const draw = () => {
    const height = toRise(lift.sample(now)?.offsetY ?? 0);
    rise.update(now, height);
    return rise.offset + height;
  };
  return {
    rise,
    lift,
    /** 逐帧推进，返回每帧看到的高度。 */
    run(ms: number) {
      const seen: number[] = [];
      for (const end = now + ms; now < end;) {
        now += 16;
        seen.push(draw());
      }
      return seen;
    },
    set(dragging: boolean, value: number, rest = value) {
      if (dragging && !lift.isDragging) lift.setGrip({ x: 0, y: 0.3 });
      lift.setDragging(dragging, now);
      rise.setState({ side: null, dragging, rise: value, restRise: rest }, dragging, now);
    },
  };
}

it('拖动后松手，姿态落下的部分由画面抬高补上，看到的高度不变', () => {
  const pet = harness();
  pet.set(true, 0);
  const held = last(pet.run(600));
  const lifted = toRise(pet.lift.liftHeight);
  expect(Math.abs(held - lifted)).toBeLessThan(5 * FULL);

  pet.set(false, lifted, 0);
  // 只有提起时的轻微晃动会收敛，全程不会先跳起或掉落。
  for (const seen of pet.run(DRAG_LIFT_EXIT_MS + 100)) {
    expect(Math.abs(seen - lifted)).toBeLessThan(5 * FULL);
  }
  expect(pet.rise.isSteady).toBe(true);
  expect(pet.rise.offset).toBeCloseTo(lifted, 6);
  expect(pet.rise.rest).toBe(0);

  // 随后窗口滑过去，抬高量立即跟上。
  pet.set(false, lifted / 2, 0);
  expect(pet.rise.offset).toBeCloseTo(lifted / 2, 6);
  pet.set(false, 0);
  expect(pet.rise.offset).toBe(0);
});

it('原地提起又放下多次，仍回到原来的高度', () => {
  const pet = harness();
  const base = 100 * FULL;
  pet.set(false, base);
  for (let i = 0; i < 4; i++) {
    pet.set(true, base);
    expect(last(pet.run(500))).toBeGreaterThan(base + 30 * FULL);
    pet.set(false, base);
    pet.run(DRAG_LIFT_EXIT_MS + 50);
    expect(pet.rise.offset).toBeCloseTo(base, 6);
  }
});

it('窗口顶住屏幕上缘后画面继续跟随鼠标，但不越过窗口上缘', () => {
  const pet = harness();
  pet.set(true, 0);
  pet.run(700);
  pet.set(true, 80 * FULL);
  expect(pet.rise.offset).toBeCloseTo(80 * FULL, 6);
  pet.set(true, 1);
  expect(last(pet.run(100))).toBeCloseTo(270 * FULL, 6);
});

it('过高的桌宠按比例少抬，内置尺寸不受影响', () => {
  const rise = new PetRise();
  rise.setState({ side: 'left', dragging: false, rise: 236 * FULL }, false, 0);
  rise.setPetTop(250 * FULL);
  expect(rise.offset).toBeCloseTo(236 * FULL, 6);
  rise.setPetTop(126 * FULL);
  expect(rise.offset).toBeCloseTo(118 * FULL, 6);
  expect(rise.rest).toBeCloseTo(118 * FULL, 6);
});

it('掩码随画面上移并去掉移出窗口的行', () => {
  const mask = {
    width: 4,
    height: 10,
    runs: [
      [2, 0, 1],
      [6, 1, 3],
      [9, 0, 4],
    ] as [number, number, number][],
  };
  expect(raiseMask(mask, 0)).toBe(mask);
  expect(raiseMask(mask, 0.5)).toEqual({
    width: 4,
    height: 10,
    runs: [
      [1, 1, 3],
      [4, 0, 4],
    ],
  });
});
