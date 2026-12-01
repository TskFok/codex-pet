import { expect, it, vi } from 'vitest';
import type { PetManifest } from '../types';
import {
  DRAG_LIFT_ENTER_MS,
  DRAG_LIFT_EXIT_MS,
  DragLift,
  dragLiftMaskBounds,
  dragLiftSpriteFrame,
  dragLiftTransform,
  drawDragGroundShadow,
  drawDragHandBack,
  drawDragHandFront,
} from './drag-lift';

const manifest: PetManifest = {
  version: 1,
  id: 'test-pet',
  name: '测试桌宠',
  atlas: { path: 'atlas.webp', width: 50, height: 30, cellWidth: 10, cellHeight: 10 },
  animations: {
    idle: { loopStart: 0, frames: [{ rect: { x: 0, y: 0, width: 10, height: 10 }, durationMs: 200 }] },
    waving: {
      frames: [
        { rect: { x: 0, y: 20, width: 10, height: 10 }, durationMs: 140 },
        { rect: { x: 10, y: 20, width: 10, height: 10 }, durationMs: 140 },
        { rect: { x: 20, y: 20, width: 10, height: 10 }, durationMs: 140 },
        { rect: { x: 30, y: 20, width: 10, height: 10 }, durationMs: 280 },
      ],
    },
    jumping: {
      frames: [
        { rect: { x: 0, y: 10, width: 10, height: 10 }, durationMs: 140 },
        { rect: { x: 10, y: 10, width: 10, height: 10 }, durationMs: 140 },
        { rect: { x: 20, y: 10, width: 10, height: 10 }, durationMs: 140 },
        { rect: { x: 30, y: 10, width: 10, height: 10 }, durationMs: 140 },
        { rect: { x: 40, y: 10, width: 10, height: 10 }, durationMs: 280 },
      ],
    },
  },
};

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
  expect(mid.liftOffsetY).toBeLessThan(0);

  const full = lift.sample(100 + DRAG_LIFT_ENTER_MS)!;
  expect(full.entrance).toBe(1);
  expect(full.pinch).toBe(1);
  expect(full.handLift).toBe(0);
  expect(full.scaleY).toBeGreaterThan(1);
  expect(full.scaleX).toBeLessThan(1);

  // 提起后浮现惊叹放射块与扑腾弧线，且保持略向左倾斜的悬吊基准姿势
  const held = lift.sample(650)!;
  expect(held.accentAlpha).toBeGreaterThan(0.8);
  expect(held.swingAngle).toBeLessThan(0);

  // 松手后平滑收手，并在过渡结束后彻底退出
  lift.setDragging(false, 700);
  expect(lift.isDragging).toBe(false);
  const exiting = lift.sample(700 + DRAG_LIFT_EXIT_MS / 2)!;
  expect(exiting.active).toBe(false);
  expect(exiting.entrance).toBeGreaterThan(0);
  expect(exiting.entrance).toBeLessThan(1);
  expect(exiting.handLift).toBeGreaterThan(0);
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
  expect(rightDrag.handTilt).toBeGreaterThan(0);

  // 重置并向左急拖（dx < 0），悬吊底部应向右甩（同一时刻摆角明显小于静止悬吊）
  lift.reset();
  lift.setDragging(true, 0);
  for (let t = 20; t <= 400; t += 20) lift.sample(t);
  lift.pushMotion(-50, 0, 400);
  const leftDrag = lift.sample(435)!;
  expect(leftDrag.swingAngle).toBeLessThan(calmAt435 - 0.05);
  expect(leftDrag.handTilt).toBeLessThan(0);

  // 极端位移被严格钳制，不出现无限翻转或 NaN
  lift.pushMotion(9999, -9999, 450);
  const extreme = lift.sample(480)!;
  expect(Number.isFinite(extreme.swingAngle)).toBe(true);
  expect(Math.abs(extreme.swingAngle)).toBeLessThanOrEqual(0.48);
  expect(extreme.liftOffsetY).toBeLessThan(-0.15);
  expect(extreme.liftOffsetY).toBeGreaterThan(-0.35);

  // 停手悬停后阻尼衰减回到基准斜悬角度附近（含小幅挣扎扭动）
  for (let t = 500; t <= 2200; t += 25) lift.sample(t);
  const settled = lift.sample(2225)!;
  expect(Math.abs(settled.swingAngle - (-0.13))).toBeLessThan(0.14);
});

it('提起挣扎时优先交替播放 waving 挥手帧，缺少时回退到 jumping 腾空帧或默认动作', () => {
  const lift = new DragLift();
  lift.setDragging(true, 0);
  const p0 = lift.sample(20)!;
  const p1 = lift.sample(150)!;
  const p2 = lift.sample(270)!;
  expect(p0.waveStep).toBe(0);
  expect(p1.waveStep).toBe(1);
  expect(p2.waveStep).toBe(0);
  expect(dragLiftSpriteFrame(p0, manifest)).toEqual(manifest.animations.waving.frames[1].rect);
  expect(dragLiftSpriteFrame(p1, manifest)).toEqual(manifest.animations.waving.frames[2].rect);
  expect(dragLiftSpriteFrame(p2, manifest)).toEqual(manifest.animations.waving.frames[1].rect);

  // 无 waving 动画时回退到 jumping 悬脚帧
  const jumpingOnly: PetManifest = {
    ...manifest,
    animations: { idle: manifest.animations.idle, jumping: manifest.animations.jumping },
  };
  expect(dragLiftSpriteFrame(p0, jumpingOnly)).toEqual(manifest.animations.jumping.frames[1].rect);
  expect(dragLiftSpriteFrame(p1, jumpingOnly)).toEqual(manifest.animations.jumping.frames[2].rect);

  // 两者都缺少时回退为 undefined
  const idleOnly: PetManifest = { ...manifest, animations: { idle: manifest.animations.idle } };
  expect(dragLiftSpriteFrame(p1, idleOnly)).toBeUndefined();

  // 松手退出过渡期不再接管帧选择，避免与落地跳动作冲突
  lift.setDragging(false, 600);
  const releasing = lift.sample(640)!;
  expect(dragLiftSpriteFrame(releasing, manifest)).toBeUndefined();
});

it('掩码包络向上覆盖虚拟手并钳制在画布内，精简绘图上下文不报错', () => {
  const bounds = { x: 40, y: 263, width: 160, height: 173 };
  const maskRect = dragLiftMaskBounds(bounds, 240, 440);
  expect(maskRect.x).toBe(0);
  expect(maskRect.y).toBeLessThan(210);
  expect(maskRect.x + maskRect.width).toBe(240);
  expect(maskRect.y + maskRect.height).toBe(440);

  const lift = new DragLift();
  lift.setDragging(true, 0);
  const pose = lift.sample(200)!;
  const transform = dragLiftTransform(pose);
  expect(transform.offsetX).toBe(0);
  expect(transform.offsetY).toBe(pose.liftOffsetY);

  // 仅包含 clearRect/drawImage 的精简上下文应安全忽略虚拟手绘制
  const minimalCtx = { clearRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
  expect(() => drawDragGroundShadow(minimalCtx, bounds, pose)).not.toThrow();
  expect(() => drawDragHandBack(minimalCtx, bounds, pose)).not.toThrow();
  expect(() => drawDragHandFront(minimalCtx, bounds, pose)).not.toThrow();
});
