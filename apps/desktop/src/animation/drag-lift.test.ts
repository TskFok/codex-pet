import { expect, it, vi } from 'vitest';
import {
  DRAG_LIFT_ENTER_MS,
  DRAG_LIFT_EXIT_MS,
  DragLift,
  dragLiftExpression,
  drawDragAccents,
} from './drag-lift';

it('提起和松手按平滑过渡进出，松手完成后释放状态机', () => {
  const lift = new DragLift();
  expect(lift.sample(0)).toBeUndefined();
  expect(lift.isActive(0)).toBe(false);

  lift.setDragging(true, 100);
  expect(lift.isDragging).toBe(true);
  expect(lift.isActive(100)).toBe(true);

  const mid = lift.sample(100 + DRAG_LIFT_ENTER_MS / 2)!;
  expect(mid.active).toBe(true);
  expect(mid.entrance).toBeGreaterThan(0.5);
  expect(mid.entrance).toBeLessThan(1);
  expect(mid.offsetY).toBeGreaterThan(0);

  const full = lift.sample(100 + DRAG_LIFT_ENTER_MS)!;
  expect(full.entrance).toBe(1);
  expect(full.scaleY).toBeGreaterThan(1);
  expect(full.scaleX).toBeLessThan(1);

  // 提起后浮现惊叹放射块与扑腾弧线，静止时只有小幅扭动
  const held = lift.sample(650)!;
  expect(held.accentAlpha).toBeGreaterThan(0.8);
  expect(Math.abs(held.swingAngle)).toBeLessThan(0.2);

  // 松手后平滑收手，并在过渡结束后彻底退出
  lift.setDragging(false, 700);
  expect(lift.isDragging).toBe(false);
  const exiting = lift.sample(700 + DRAG_LIFT_EXIT_MS / 2)!;
  expect(exiting.active).toBe(false);
  expect(exiting.entrance).toBeGreaterThan(0);
  expect(exiting.entrance).toBeLessThan(1);
  expect(exiting.offsetY).toBeLessThan(held.offsetY);
  expect(exiting.accentAlpha).toBeLessThan(held.accentAlpha);

  expect(lift.sample(700 + DRAG_LIFT_EXIT_MS + 10)).toBeUndefined();
  expect(lift.isActive(700 + DRAG_LIFT_EXIT_MS + 10)).toBe(false);
});

it('拖拽位移驱动阻尼钟摆惯性摆动，方向正确且对极端跃变有上限保护', () => {
  const calm = new DragLift();
  const lift = new DragLift();
  calm.setDragging(true, 0);
  lift.setDragging(true, 0);
  for (let t = 20; t <= 400; t += 20) {
    calm.sample(t);
    lift.sample(t);
  }
  const calmAt435 = calm.sample(435)!.swingAngle;

  // 向右拖动（dx > 0），悬吊底部应因惯性向左甩（同一时刻摆角明显大于静止悬吊）
  lift.pushMotion(45, 0, 400);
  const rightDrag = lift.sample(435)!;
  expect(rightDrag.swingAngle).toBeGreaterThan(calmAt435 + 0.05);

  // 重置并向左急拖（dx < 0），悬吊底部应向右甩（同一时刻摆角明显小于静止悬吊）
  lift.reset();
  lift.setDragging(true, 0);
  for (let t = 20; t <= 400; t += 20) lift.sample(t);
  lift.pushMotion(-50, 0, 400);
  const leftDrag = lift.sample(435)!;
  expect(leftDrag.swingAngle).toBeLessThan(calmAt435 - 0.05);

  // 极端位移被严格钳制，不出现无限翻转或 NaN
  lift.pushMotion(9999, -9999, 450);
  const extreme = lift.sample(480)!;
  expect(Number.isFinite(extreme.swingAngle)).toBe(true);
  expect(Math.abs(extreme.swingAngle)).toBeLessThanOrEqual(0.36);
  expect(extreme.offsetY).toBeGreaterThan(0.15);
  expect(extreme.offsetY).toBeLessThan(0.35);

  // 停手悬停后阻尼衰减回到水平附近（含小幅挣扎扭动）
  for (let t = 500; t <= 2200; t += 25) lift.sample(t);
  const settled = lift.sample(2225)!;
  expect(Math.abs(settled.swingAngle)).toBeLessThan(0.14);
});

it('提起挣扎初期触发惊讶表情，长时间悬空切换生气表情并维持交替挥手节律', () => {
  const lift = new DragLift();
  lift.setDragging(true, 0);
  const p0 = lift.sample(20)!;
  const p1 = lift.sample(150)!;
  const p2 = lift.sample(270)!;
  expect(p0.waveStep).toBe(0);
  expect(p1.waveStep).toBe(1);
  expect(p2.waveStep).toBe(0);
  expect(dragLiftExpression(p0)).toBe('surprised');
  const heldLong = lift.sample(2500)!;
  expect(dragLiftExpression(heldLong)).toBe('angry');

  lift.setDragging(false, 2600);
  const releasing = lift.sample(2640)!;
  expect(dragLiftExpression(releasing)).toBeUndefined();
});

it('腰部移向抓取点，抓得过低、过偏时仍保证双脚离地且不出窗口', () => {
  const liftedTo = (grip?: { x: number; y: number }) => {
    const lift = new DragLift();
    lift.setGrip(grip);
    lift.setDragging(true, 0);
    return lift.sample(DRAG_LIFT_ENTER_MS)!;
  };
  const aimed = liftedTo({ x: 0.1, y: 0.45 });
  expect(aimed.offsetX).toBeCloseTo(0.1);
  expect(Math.abs(aimed.offsetY - 0.45)).toBeLessThan(0.05);

  const low = liftedTo({ x: -5, y: -1 });
  expect(low.offsetX).toBeCloseTo(-0.14);
  expect(low.offsetY).toBeGreaterThan(0.15);
  expect(liftedTo({ x: 0, y: 9 }).offsetY).toBeLessThan(0.65);

  const fallback = liftedTo();
  expect(fallback.offsetX).toBe(0);
  expect(liftedTo({ x: Number.NaN, y: 0.4 })).toEqual(fallback);
});

it('精简绘图上下文安全忽略动感点缀', () => {
  const lift = new DragLift();
  lift.setDragging(true, 0);
  const pose = lift.sample(200)!;
  const minimalCtx = { clearRect: vi.fn() } as unknown as CanvasRenderingContext2D;
  const point = { x: 120, y: 300 };
  expect(() =>
    drawDragAccents(minimalCtx, { waist: point, hands: point, feet: point }, 1, pose),
  ).not.toThrow();
});

it('来回晃动后转为眩晕并停止扑腾，停手后缓过来，松手只结算一次', () => {
  const shakeFrom = (lift: DragLift, startMs: number) => {
    let triggered = 0;
    for (let i = 0; i < 10; i++) {
      const at = startMs + i * 100;
      if (lift.pushMotion(i % 2 ? 80 : -80, 0, at)) triggered++;
      lift.sample(at);
    }
    return triggered;
  };
  const lift = new DragLift();
  // 没提起时的位移不计入。
  expect(shakeFrom(lift, 0)).toBe(0);

  lift.setDragging(true, 1000);
  expect(shakeFrom(lift, 1000)).toBe(1);
  let pose = lift.sample(1950)!;
  for (let t = 2000; t <= 2600; t += 30) pose = lift.sample(t)!;
  expect(dragLiftExpression(pose)).toBe('dizzy');
  expect(pose.limpness).toBeGreaterThan(0.95);

  for (let t = 2630; t <= 6000; t += 30) pose = lift.sample(t)!;
  expect(pose.dizzyMs).toBeUndefined();
  expect(pose.limpness).toBeLessThan(0.05);
  expect(dragLiftExpression(pose)).toBe('angry');
  expect(lift.takeDizzy(6000)).toBe(false);

  // 原生端先更新拖拽状态、后通知松手，松手后仍能取到眩晕。
  shakeFrom(lift, 6100);
  lift.setDragging(false, 7100);
  expect(lift.takeDizzy(7110)).toBe(true);
  expect(lift.takeDizzy(7120)).toBe(false);

  // 重新提起时从清醒开始。
  lift.setDragging(true, 8000);
  shakeFrom(lift, 8000);
  lift.setDragging(false, 9000);
  lift.setDragging(true, 9050);
  expect(lift.sample(9100)!.dizzyMs).toBeUndefined();
});
