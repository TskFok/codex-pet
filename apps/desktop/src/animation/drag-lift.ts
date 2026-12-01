import type { FrameRect, PetExpressionId, PetManifest } from '../types';
import type { SpriteTransform } from './idle-actions';

export const DRAG_LIFT_ENTER_MS = 140;
export const DRAG_LIFT_EXIT_MS = 135;
/** 提起时的支点位于脑后偏右上的后颈衣领捏起处，避开头顶饰物并将整只手置于角色脑后提溜。 */
export const DRAG_PINCH_PIVOT_X = 0.59;
export const DRAG_PINCH_PIVOT_Y = 0.08;
/** 悬空基准倾角（负角在 Canvas 坐标系中使角色自然微倾垂吊）。 */
const BASE_DANGLE_RAD = -0.13;
/** 显著向上提起离地（约 24% 精灵高度），与脚下远距离阴影拉开清晰悬空感。 */
const LIFT_HEIGHT_RATIO = 0.24;
const MAX_SWING_RAD = 0.48;
const MAX_ANGULAR_VEL = 6.5;
const MAX_VERTICAL_OFFSET = 0.05;
const MAX_DT_SEC = 0.05;
const SPRING_K = 92;
const SPRING_C = 6.2;
const VERT_K = 140;
const VERT_C = 13.5;
const OUTLINE = '#2a2442';
const HALO = 'rgba(255, 255, 255, 0.78)';
const TAU = Math.PI * 2;

type Context = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;

export interface DragLiftPose {
  /** 当前仍处于拖拽提起中；松手后的收手过渡期为 false。 */
  active: boolean;
  /** 提起与手部显现进度 [0, 1]。 */
  entrance: number;
  /** 手指捏合程度 [0, 1]，提起时捏紧后领，松手时微微张开。 */
  pinch: number;
  /** 以精灵高度为单位的纵向抬升偏移（负值表示向上提起离地）。 */
  liftOffsetY: number;
  /** 围绕后颈提溜支点的钟摆摆角（弧度，含基准倾角、惯性摆动与挣扎扭动）。 */
  swingAngle: number;
  scaleX: number;
  scaleY: number;
  /** 虚拟手随拖拽方向产生的轻微腕部倾角（弧度）。 */
  handTilt: number;
  /** 手部入场下落 / 退场上移的额外偏移（逻辑手部单位）。 */
  handLift: number;
  /** 当前本次提起已持续的时间（毫秒）。 */
  heldMs: number;
  /** 摆动强度 [0, 1]，用于增强扑腾弧线表现。 */
  speed: number;
  /** 惊叹放射块与挥手挣扎弧线的显隐强度 [0, 1]。 */
  accentAlpha: number;
  /** 当前挥手挣扎相位 [-1, 1]，负值偏左侧挥手、正值偏右侧挥手。 */
  strugglePhase: number;
  /** 挥手挣扎节奏步进（0 或 1），用于同步精灵挥手帧与左右手部动感弧线。 */
  waveStep: 0 | 1;
}

export interface DragLiftGeometry {
  pinchX: number;
  pinchY: number;
  scale: number;
  groundY: number;
  shadowX: number;
}

export interface DragHandStyle {
  petId?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

function easeInOutQuad(t: number): number {
  const u = clamp01(t);
  return u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
}

export class DragLift {
  private dragging = false;
  private transition = { from: 0, to: 0, at: 0, durationMs: DRAG_LIFT_ENTER_MS };
  private startedAt = 0;
  private lastSampleAt?: number;
  private angle = 0;
  private angularVelocity = 0;
  private verticalOffset = 0;
  private verticalVelocity = 0;
  private handTilt = 0;
  private targetHandTilt = 0;

  get isDragging(): boolean {
    return this.dragging;
  }

  isActive(nowMs: number): boolean {
    return this.dragging || this.entranceAt(nowMs) > 0;
  }

  setDragging(dragging: boolean, nowMs: number): void {
    if (this.dragging === dragging) return;
    const current = this.entranceAt(nowMs);
    this.dragging = dragging;
    this.transition = {
      from: current,
      to: dragging ? 1 : 0,
      at: nowMs,
      durationMs: dragging ? DRAG_LIFT_ENTER_MS : DRAG_LIFT_EXIT_MS,
    };
    if (dragging) {
      if (current === 0) {
        this.startedAt = nowMs;
        this.angle = 0;
        this.verticalOffset = 0;
      }
      // 提溜瞬间给一个轻快的回摆与上提弹性。
      this.angularVelocity = clamp(this.angularVelocity - 0.8, -MAX_ANGULAR_VEL, MAX_ANGULAR_VEL);
      this.verticalVelocity = clamp(this.verticalVelocity + 0.35, -1.6, 1.6);
      this.lastSampleAt = nowMs;
    } else {
      this.targetHandTilt = 0;
    }
  }

  pushMotion(dx: number, dy: number, nowMs: number): void {
    if (!this.dragging || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (this.lastSampleAt === undefined) this.lastSampleAt = nowMs;
    const clampedDx = clamp(dx, -70, 70);
    const clampedDy = clamp(dy, -70, 70);
    // 向右拖动时（dx > 0），悬吊的下身因惯性向左甩，Canvas 正旋转角使底部偏向左侧。
    this.angularVelocity = clamp(
      this.angularVelocity + clampedDx * 0.058,
      -MAX_ANGULAR_VEL,
      MAX_ANGULAR_VEL,
    );
    // 向上快提时身体略微下坠拉长，向下快移时略微上浮减压。
    this.verticalVelocity = clamp(
      this.verticalVelocity - clampedDy * 0.009,
      -1.8,
      1.8,
    );
    this.targetHandTilt = clamp(clampedDx * 0.006, -0.14, 0.14);
  }

  sample(nowMs: number): DragLiftPose | undefined {
    const entrance = this.entranceAt(nowMs);
    if (!this.dragging && entrance <= 0) {
      this.resetPhysics();
      return undefined;
    }
    const rawDt = this.lastSampleAt === undefined ? 0 : (nowMs - this.lastSampleAt) / 1000;
    const dt = clamp(rawDt, 0, MAX_DT_SEC);
    this.lastSampleAt = nowMs;

    if (dt > 0) {
      const angularAcc = -SPRING_K * this.angle - SPRING_C * this.angularVelocity;
      this.angularVelocity = clamp(
        this.angularVelocity + angularAcc * dt,
        -MAX_ANGULAR_VEL,
        MAX_ANGULAR_VEL,
      );
      this.angle = clamp(this.angle + this.angularVelocity * dt, -MAX_SWING_RAD, MAX_SWING_RAD);

      const vertAcc = -VERT_K * this.verticalOffset - VERT_C * this.verticalVelocity;
      this.verticalVelocity = clamp(this.verticalVelocity + vertAcc * dt, -2.0, 2.0);
      this.verticalOffset = clamp(
        this.verticalOffset + this.verticalVelocity * dt,
        -MAX_VERTICAL_OFFSET,
        MAX_VERTICAL_OFFSET,
      );

      const tiltBlend = 1 - Math.exp(-12 * dt);
      this.handTilt += (this.targetHandTilt - this.handTilt) * tiltBlend;
      this.targetHandTilt *= Math.exp(-9 * dt);
    }

    const heldMs = Math.max(0, nowMs - this.startedAt);
    const heldSec = heldMs / 1000;
    const dynamicSwing = Math.abs(this.angle);
    const speed = clamp01((dynamicSwing - 0.1) / 0.24 + Math.abs(this.angularVelocity) * 0.08);

    // 悬空挥手挣扎节律：有节奏地左右扑腾扭动，拖动加快时扑腾更起劲。
    const struggleWeight = this.dragging ? easeInOutQuad(entrance) : 0;
    const burstEnvelope = 0.65 + 0.35 * Math.sin(heldSec * 2.6);
    const wavePeriodMs = 125;
    const waveStep: 0 | 1 = (Math.floor(heldMs / wavePeriodMs) % 2) as 0 | 1;
    const strugglePhase = Math.sin((heldMs / wavePeriodMs) * Math.PI);
    const struggleAngle = struggleWeight * burstEnvelope * (
      0.068 * strugglePhase + 0.024 * Math.sin(heldSec * 5.1)
    );
    const floatBobY = struggleWeight * (
      0.014 * Math.sin(heldSec * 4.2) + 0.009 * Math.abs(strugglePhase) * burstEnvelope
    );
    const stretchPulse = struggleWeight * 0.015 * Math.sin(heldSec * 8.4 + 0.4);

    const swingAngle = clamp(
      (BASE_DANGLE_RAD + this.angle + struggleAngle) * entrance,
      -MAX_SWING_RAD,
      MAX_SWING_RAD,
    );
    const gravityStretch = (0.048 + clamp(this.verticalOffset * 0.55, -0.025, 0.032) + stretchPulse) * entrance;
    const liftOffsetY = (-LIFT_HEIGHT_RATIO + this.verticalOffset * 0.65 + floatBobY) * entrance;
    const pinch = this.dragging ? easeOutCubic(Math.min(1, entrance * 1.25)) : Math.max(0, entrance * 0.72);
    const handLift = (1 - entrance) * 20;
    const accentAlpha = this.dragging ? easeOutCubic(Math.min(1, entrance * 1.35)) : entrance * 0.5;

    return {
      active: this.dragging,
      entrance,
      pinch,
      liftOffsetY,
      swingAngle,
      scaleX: 1 - gravityStretch * 0.68,
      scaleY: 1 + gravityStretch,
      handTilt: this.handTilt * entrance,
      handLift,
      heldMs,
      speed,
      accentAlpha,
      strugglePhase,
      waveStep,
    };
  }

  reset(): void {
    this.dragging = false;
    this.transition = { from: 0, to: 0, at: 0, durationMs: DRAG_LIFT_ENTER_MS };
    this.startedAt = 0;
    this.resetPhysics();
  }

  private resetPhysics(): void {
    this.lastSampleAt = undefined;
    this.angle = 0;
    this.angularVelocity = 0;
    this.verticalOffset = 0;
    this.verticalVelocity = 0;
    this.handTilt = 0;
    this.targetHandTilt = 0;
  }

  private entranceAt(nowMs: number): number {
    const transition = this.transition;
    if (transition.from === transition.to) return transition.to;
    const progress = easeOutCubic((nowMs - transition.at) / transition.durationMs);
    return transition.from + (transition.to - transition.from) * progress;
  }
}

export function dragLiftTransform(pose: DragLiftPose): SpriteTransform {
  return {
    offsetX: 0,
    offsetY: pose.liftOffsetY,
    scaleX: pose.scaleX,
    scaleY: pose.scaleY,
    rotation: pose.swingAngle,
  };
}

/** 被提溜悬空初期露惊讶表情，长时间悬空则鼓嘴生气。 */
export function dragLiftExpression(pose: DragLiftPose): PetExpressionId | undefined {
  if (!pose.active) return undefined;
  return pose.heldMs >= 2200 ? 'angry' : 'surprised';
}

/** 提起挣扎时优先交替播放 waving 的左右抬手挥动帧，缺少时回退到 jumping 腾空悬脚帧。 */
export function dragLiftSpriteFrame(pose: DragLiftPose, manifest: PetManifest): FrameRect | undefined {
  if (!pose.active) return undefined;
  const waving = manifest.animations.waving?.frames;
  if (waving && waving.length >= 3) {
    return waving[pose.waveStep === 0 ? 1 : 2].rect;
  }
  const jumping = manifest.animations.jumping?.frames;
  if (!jumping || jumping.length < 3) return undefined;
  const airIndices = jumping.length >= 4 ? [1, 2, 3, 2] : [1, 2];
  const step = Math.floor(pose.heldMs / 145) % airIndices.length;
  return jumping[airIndices[step]].rect;
}

export function dragLiftGeometry(bounds: FrameRect, pose: DragLiftPose): DragLiftGeometry {
  const scale = bounds.width / 160;
  const pinchX = bounds.x + bounds.width * DRAG_PINCH_PIVOT_X;
  const pinchY = bounds.y + bounds.height * (DRAG_PINCH_PIVOT_Y + pose.liftOffsetY);
  const bodyLen = bounds.height * (1 - DRAG_PINCH_PIVOT_Y) * pose.scaleY;
  const centerX = bounds.x + bounds.width * 0.5;
  return {
    pinchX,
    pinchY,
    scale,
    groundY: bounds.y + bounds.height * 0.97,
    shadowX: centerX - Math.sin(pose.swingAngle) * bodyLen * 0.42,
  };
}

/** 拖拽提起期命中区域包含高位虚拟手、左上惊叹块与左右摆动包络，确保 Windows 异形裁剪不截断。 */
export function dragLiftMaskBounds(bounds: FrameRect, canvasWidth: number, canvasHeight: number): FrameRect {
  const scale = bounds.width / 160;
  const left = Math.max(0, Math.floor(bounds.x - bounds.width * 0.4));
  const right = Math.min(canvasWidth, Math.ceil(bounds.x + bounds.width * 1.48));
  const top = Math.max(0, Math.floor(bounds.y - bounds.height * 0.28 - 54 * scale));
  const bottom = Math.min(canvasHeight, Math.ceil(bounds.y + bounds.height * 1.04));
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function canDrawDragHand(ctx: Context): boolean {
  return typeof ctx.save === 'function' && typeof ctx.restore === 'function' &&
    typeof ctx.translate === 'function' && typeof ctx.scale === 'function' &&
    typeof ctx.rotate === 'function' && typeof ctx.beginPath === 'function' &&
    typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function' &&
    typeof ctx.quadraticCurveTo === 'function' && typeof ctx.bezierCurveTo === 'function' &&
    typeof ctx.closePath === 'function' && typeof ctx.fill === 'function' &&
    typeof ctx.stroke === 'function' && typeof ctx.ellipse === 'function' &&
    typeof ctx.createLinearGradient === 'function' && typeof ctx.createRadialGradient === 'function';
}

function linear(ctx: Context, x0: number, y0: number, x1: number, y1: number, ...colors: string[]): CanvasGradient {
  const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
  colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
  return gradient;
}

function radial(ctx: Context, x: number, y: number, radius: number, center: string, edge: string): CanvasGradient {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, center);
  gradient.addColorStop(1, edge);
  return gradient;
}

function fillAndStroke(ctx: Context, fill: Paint, outline = OUTLINE, width = 1.45, halo = false): void {
  if (halo) {
    ctx.strokeStyle = HALO;
    ctx.lineWidth = width + 2.2;
    ctx.stroke();
  }
  ctx.fillStyle = fill;
  ctx.fill();
  if (outline) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function beginHandSpace(ctx: Context, bounds: FrameRect, pose: DragLiftPose): boolean {
  if (pose.entrance <= 0 || !canDrawDragHand(ctx)) return false;
  const geom = dragLiftGeometry(bounds, pose);
  ctx.save();
  ctx.globalAlpha *= clamp01(pose.entrance * 2.8);
  ctx.translate(geom.pinchX, geom.pinchY - pose.handLift * geom.scale);
  ctx.scale(geom.scale, geom.scale);
  ctx.rotate(pose.handTilt);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  return true;
}

/** 远距离离地投影：位于悬空双脚正下方较远处，小而柔和，强化明显悬空感。 */
export function drawDragGroundShadow(ctx: Context, bounds: FrameRect, pose: DragLiftPose): void {
  if (pose.entrance <= 0 || !canDrawDragHand(ctx)) return;
  const geom = dragLiftGeometry(bounds, pose);
  const rx = bounds.width * (0.28 - 0.08 * pose.entrance);
  const ry = bounds.height * (0.042 - 0.012 * pose.entrance);
  const alpha = 0.3 * pose.entrance;
  ctx.save();
  ctx.translate(geom.shadowX, geom.groundY);
  ctx.scale(rx, ry);
  ctx.beginPath();
  ctx.ellipse(0, 0, 1, 1, 0, 0, TAU);
  ctx.fillStyle = radial(ctx, 0, 0, 1, `rgba(74, 88, 152, ${alpha})`, 'rgba(74, 88, 152, 0)');
  ctx.fill();
  ctx.restore();
}

function drawSleeveWhaleIcon(ctx: Context): void {
  ctx.save();
  ctx.translate(6.5, -1.2);
  ctx.rotate(-0.18);
  ctx.beginPath();
  ctx.moveTo(-5.8, 0.8);
  ctx.bezierCurveTo(-5.6, -2.8, -1.2, -4.4, 2.4, -3.2);
  ctx.bezierCurveTo(4.6, -2.4, 5.2, -0.2, 6.2, -1.6);
  ctx.quadraticCurveTo(7.4, -0.4, 6.4, 1.2);
  ctx.quadraticCurveTo(5.0, 2.2, 3.6, 1.6);
  ctx.bezierCurveTo(1.2, 3.4, -4.4, 3.6, -5.8, 0.8);
  ctx.closePath();
  ctx.fillStyle = '#edf3ff';
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(-1.2, 1.6, 3.2, 1.15, -0.05, 0, TAU);
  ctx.fillStyle = '#c4d5f7';
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(-2.9, 0.2, 0.65, 0.65, 0, 0, TAU);
  ctx.fillStyle = '#2d3b6b';
  ctx.fill();
  ctx.restore();
}

/** 被提溜绷紧的后颈衣领/兜帽褶皱：位于宠物脑袋之后，从后颈肩背向上绷直伸入指尖夹捏处。 */
function drawLiftedBackCollar(ctx: Context, pose: DragLiftPose, style?: DragHandStyle): void {
  const isWhale = !style?.petId || style.petId === 'deepseek-whale-maid';
  const isYueying = style?.petId === 'yueying-cape-dancer';

  ctx.save();
  // 后领随宠物钟摆角度一起摆动，上端固定在指尖捏合点，下端隐入脑后颈肩处
  ctx.rotate(-pose.handTilt + pose.swingAngle);

  // 1. 绷紧的衣领/斗篷外褶主体（紧致斜向后颈收拢，不侵入头顶光环区）
  ctx.beginPath();
  ctx.moveTo(-2.4, -1.2);
  ctx.quadraticCurveTo(0.2, -3.6, 3.0, -1.0);
  ctx.bezierCurveTo(6.5, 9.5, 11.5, 28.0, 14.2, 54.0);
  ctx.quadraticCurveTo(-5.0, 62.0, -24.5, 54.0);
  ctx.bezierCurveTo(-18.8, 28.0, -7.8, 9.5, -2.4, -1.2);
  ctx.closePath();

  if (isYueying) {
    fillAndStroke(ctx, linear(ctx, -18, 4, 14, 54, '#393746', '#21202b', '#17161e'), OUTLINE, 1.45, true);
    // 夏乌拉斗篷内侧橘金色衬里与金扣饰边
    ctx.beginPath();
    ctx.moveTo(-1.2, 3.0);
    ctx.bezierCurveTo(-6.2, 16.0, -11.5, 34.0, -14.8, 52.0);
    ctx.quadraticCurveTo(-2, 56.0, 8.2, 52.0);
    ctx.bezierCurveTo(6.2, 34.0, 4.0, 16.0, 1.4, 3.0);
    ctx.closePath();
    ctx.fillStyle = linear(ctx, -12, 8, 8, 50, '#f6a838', '#d9761c');
    ctx.fill();
  } else if (isWhale) {
    fillAndStroke(ctx, linear(ctx, -18, 4, 14, 54, '#3b4e8f', '#2a3769', '#1f2850'), OUTLINE, 1.45, true);
    // DeepSeek娘女仆后领白色荷叶边折痕
    ctx.beginPath();
    ctx.moveTo(-1.8, 0.8);
    ctx.quadraticCurveTo(0.4, -1.2, 2.4, 1.0);
    ctx.bezierCurveTo(4.6, 11.5, 7.6, 26.0, 8.8, 44.0);
    ctx.quadraticCurveTo(-3.2, 48.0, -15.6, 44.0);
    ctx.bezierCurveTo(-12.2, 26.0, -5.6, 11.5, -1.8, 0.8);
    ctx.closePath();
    ctx.fillStyle = linear(ctx, -12, 2, 8, 42, '#ffffff', '#e6efff');
    ctx.fill();
  } else {
    fillAndStroke(ctx, linear(ctx, -18, 4, 14, 54, '#586996', '#3d4c75', '#2c3759'), OUTLINE, 1.45, true);
  }

  // 2. 捏起顶端的绷紧布料小皱褶线，强化“从后领提溜起来”的受力感
  ctx.beginPath();
  ctx.moveTo(-1.4, 4.2);
  ctx.quadraticCurveTo(-4.2, 14.0, -7.2, 23.8);
  ctx.moveTo(1.2, 4.2);
  ctx.quadraticCurveTo(2.4, 14.0, 3.6, 23.8);
  ctx.strokeStyle = isYueying ? 'rgba(255, 224, 152, 0.65)' : 'rgba(60, 82, 138, 0.45)';
  ctx.lineWidth = 1.15;
  ctx.stroke();

  ctx.restore();
}

/**
 * 后层虚拟手与后颈衣领：整体绘制在桌宠精灵之后。
 * 手从右上方伸到脑后，拇指与食指夹住向上拉起的后颈衣领，角色脑袋与五官完整露在前侧不被遮挡。
 */
export function drawDragHandBack(
  ctx: Context,
  bounds: FrameRect,
  pose: DragLiftPose,
  style?: DragHandStyle,
): void {
  if (!beginHandSpace(ctx, bounds, pose)) return;
  const open = (1 - pose.pinch) * 4.5;

  // 1. 最底层：后侧夹捏食指（位于被提起的后领之后）
  ctx.beginPath();
  ctx.moveTo(8.5, -24.5);
  ctx.bezierCurveTo(0.8 - open * 0.4, -22.8, -7.2 - open * 0.7, -14.2, -7.8 - open * 0.8, -4.2);
  ctx.bezierCurveTo(-8.0 - open * 0.8, 1.8, -4.2 - open * 0.6, 6.2, 0.2 - open * 0.45, 5.4);
  ctx.bezierCurveTo(3.8 - open * 0.3, 4.6, 5.2 - open * 0.2, -2.4, 7.6, -9.8);
  ctx.quadraticCurveTo(9.8, -17.0, 8.5, -24.5);
  ctx.closePath();
  fillAndStroke(ctx, linear(ctx, -7 - open, -18, 8, 5, '#ffe8d8', '#f5c7b0', '#e6b19a'), OUTLINE, 1.45, true);

  // 2. 掌底微露的蜷曲中指边缘
  ctx.beginPath();
  ctx.moveTo(10.5, -8.5);
  ctx.bezierCurveTo(15.2, -6.4, 15.8, -0.5, 11.4, 3.2);
  ctx.bezierCurveTo(8.2, 5.6, 3.6, 4.4, 3.0, 0.8);
  ctx.quadraticCurveTo(4.2, -5.2, 10.5, -8.5);
  ctx.closePath();
  fillAndStroke(ctx, linear(ctx, 4, -6, 15, 4, '#f7ccb6', '#e7b198'), OUTLINE, 1.38, true);

  // 3. 被提溜绷紧的后颈衣领/兜帽褶皱（夹在后侧食指与前侧拇指之间，下端隐于脑后颈肩）
  drawLiftedBackCollar(ctx, pose, style);

  // 4. 右上斜向伸下的手背与手腕主体
  ctx.beginPath();
  ctx.moveTo(29.5, -36.5);
  ctx.bezierCurveTo(21.5, -35.8, 12.8, -32.4, 6.2, -25.4);
  ctx.bezierCurveTo(1.8, -20.8, 1.5, -14.0, 6.4, -9.4);
  ctx.bezierCurveTo(11.8, -4.6, 21.8, -6.2, 29.8, -12.6);
  ctx.bezierCurveTo(34.6, -16.4, 38.4, -20.5, 41.2, -23.8);
  ctx.lineTo(29.5, -36.5);
  ctx.closePath();
  fillAndStroke(ctx, linear(ctx, 6, -32, 38, -14, '#fff6ee', '#ffe2ce', '#f3c1aa'), OUTLINE, 1.48, true);

  // 腕侧暖影
  ctx.beginPath();
  ctx.moveTo(24.5, -12.8);
  ctx.quadraticCurveTo(32.5, -16.2, 38.2, -22.5);
  ctx.lineTo(35.8, -25.4);
  ctx.quadraticCurveTo(29.5, -19.5, 22.8, -15.6);
  ctx.closePath();
  ctx.fillStyle = 'rgba(232, 158, 138, 0.38)';
  ctx.fill();

  // 5. 压住后领前侧的修长拇指（整体仍在宠物脑袋之后，真切呈现“捏着后领提溜”的层次）
  const traceThumbTipEdge = () => {
    ctx.beginPath();
    ctx.moveTo(0.4 + open * 0.35, -10.4);
    ctx.bezierCurveTo(-2.6 + open * 0.52, -4.6, -3.0 + open * 0.65, -0.5, -2.4 + open * 0.65, 2.4);
    ctx.bezierCurveTo(-1.8 + open * 0.68, 6.2, 2.2 + open * 0.72, 7.6, 5.2 + open * 0.65, 4.8);
    ctx.bezierCurveTo(7.4 + open * 0.55, 2.6, 8.6 + open * 0.38, -1.6, 10.6, -5.6);
  };
  const traceThumbOpenContour = () => {
    ctx.beginPath();
    ctx.moveTo(4.6, -16.6);
    ctx.bezierCurveTo(-0.8 + open * 0.25, -13.0, -3.4 + open * 0.52, -5.2, -2.4 + open * 0.65, 2.4);
    ctx.bezierCurveTo(-1.8 + open * 0.68, 6.2, 2.2 + open * 0.72, 7.6, 5.2 + open * 0.65, 4.8);
    ctx.bezierCurveTo(8.0 + open * 0.55, 2.0, 9.2 + open * 0.35, -3.2, 12.6, -7.8);
    ctx.quadraticCurveTo(16.2, -12.4, 21.4, -14.6);
  };

  traceThumbTipEdge();
  ctx.strokeStyle = HALO;
  ctx.lineWidth = 3.2;
  ctx.stroke();

  traceThumbOpenContour();
  ctx.quadraticCurveTo(13.2, -21.2, 4.6, -16.6);
  ctx.closePath();
  ctx.fillStyle = linear(ctx, -2 + open * 0.5, -16, 16, 6, '#fff8f2', '#ffe2ce', '#f2bea7');
  ctx.fill();

  traceThumbOpenContour();
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = 1.45;
  ctx.stroke();

  // 拇指指尖柔红与小指甲细节
  ctx.beginPath();
  ctx.ellipse(1.6 + open * 0.65, 3.0, 3.2, 2.4, -0.18, 0, TAU);
  ctx.fillStyle = radial(ctx, 1.6 + open * 0.65, 3.0, 3.2, 'rgba(244, 150, 140, 0.38)', 'rgba(244, 150, 140, 0)');
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(1.2 + open * 0.65, 3.6, 1.75, 2.25, -0.1, 0, TAU);
  fillAndStroke(ctx, '#fff6f0', 'rgba(182, 122, 108, 0.62)', 0.85);
  ctx.beginPath();
  ctx.moveTo(2.4, -14.8);
  ctx.quadraticCurveTo(4.2, -11.4, 2.8, -8.5);
  ctx.strokeStyle = 'rgba(168, 112, 98, 0.65)';
  ctx.lineWidth = 1.15;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(3.2 + open * 0.25, -10.8);
  ctx.quadraticCurveTo(1.2 + open * 0.45, -5.2, 1.0 + open * 0.58, -0.4);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // 6. 右上方深蓝微喇斜袖口（DeepSeek娘带参考图白色小鲸鱼，其他角色配金边袖扣）
  ctx.save();
  ctx.translate(41.5, -31.5);
  ctx.rotate(-0.28);
  ctx.beginPath();
  ctx.moveTo(-14.2, -9.2);
  ctx.lineTo(14.5, -12.6);
  ctx.quadraticCurveTo(18.2, -12.6, 18.8, -8.8);
  ctx.lineTo(20.6, 5.8);
  ctx.quadraticCurveTo(20.8, 9.6, 16.8, 10.2);
  ctx.lineTo(-10.2, 11.0);
  ctx.quadraticCurveTo(-13.4, 11.0, -14.2, 7.8);
  ctx.lineTo(-17.0, -5.4);
  ctx.quadraticCurveTo(-17.4, -8.6, -14.2, -9.2);
  ctx.closePath();
  fillAndStroke(ctx, linear(ctx, -16, -11, 19, 11, '#445388', '#313d6c', '#242d52'), OUTLINE, 1.5, true);

  ctx.beginPath();
  ctx.moveTo(-13.2, -7.0);
  ctx.lineTo(-10.8, 8.2);
  ctx.strokeStyle = 'rgba(182, 204, 248, 0.34)';
  ctx.lineWidth = 1.1;
  ctx.stroke();

  if (!style?.petId || style.petId === 'deepseek-whale-maid') {
    drawSleeveWhaleIcon(ctx);
  } else {
    ctx.beginPath();
    ctx.moveTo(-10.0, -7.6);
    ctx.lineTo(-7.6, 8.8);
    ctx.strokeStyle = '#ecc56a';
    ctx.lineWidth = 1.45;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(3.0, 1.2, 2.2, 2.2, 0, 0, TAU);
    fillAndStroke(ctx, linear(ctx, 1.3, -0.5, 4.7, 2.9, '#fff4c4', '#f2c55c', '#c68f32'), '#6e4e1f', 0.9);
  }
  ctx.restore();

  ctx.restore();
}

function drawSurpriseWedges(ctx: Context, alpha: number, heldMs: number): void {
  if (alpha <= 0) return;
  const pop = heldMs < 240 ? 0.72 + 0.34 * Math.sin((heldMs / 240) * Math.PI * 0.75) : 1 + 0.04 * Math.sin(heldMs / 260);
  const wedges: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [-64, 16, -2.35, 13.5, 5.2],
    [-70, 30, -2.72, 14.8, 5.5],
    [-66, 44, -3.02, 11.8, 4.6],
  ];
  ctx.save();
  ctx.globalAlpha *= alpha;
  for (const wedge of wedges) {
    const wx = wedge[0];
    const wy = wedge[1];
    const angle = wedge[2];
    const len = wedge[3] * pop;
    const halfW = wedge[4] * 0.5 * pop;
    ctx.save();
    ctx.translate(wx, wy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, -halfW * 0.52);
    ctx.lineTo(len, -halfW);
    ctx.quadraticCurveTo(len + 1.6, 0, len, halfW);
    ctx.lineTo(0, halfW * 0.52);
    ctx.quadraticCurveTo(-1.1, 0, 0, -halfW * 0.52);
    ctx.closePath();
    fillAndStroke(
      ctx,
      linear(ctx, 0, -halfW, len, halfW, '#ffef9b', '#ffd558', '#f8b93a'),
      '#b86d24',
      1.35,
      true,
    );
    ctx.restore();
  }
  ctx.restore();
}

function drawFlailMotionArcs(ctx: Context, pose: DragLiftPose): void {
  if (pose.accentAlpha <= 0) return;
  const boost = 1 + pose.speed * 0.22;
  // 随挥手挣扎节律交替增强左右手部动感弧线，强化“双手挥舞挣扎”的动画感
  const leftEmphasis = pose.waveStep === 0 ? 1 : 0.62;
  const rightEmphasis = pose.waveStep === 1 ? 1 : 0.62;
  const waveShift = pose.strugglePhase * 3.8;

  const drawArcPair = (
    arcs: ReadonlyArray<readonly [number, number, number, number]>,
    alpha: number,
  ) => {
    ctx.save();
    ctx.globalAlpha *= clamp01(pose.accentAlpha * alpha);
    for (const arc of arcs) {
      const ax = arc[0];
      const ay = arc[1];
      const h = arc[2] * boost;
      const dir = arc[3];
      ctx.beginPath();
      ctx.moveTo(ax - dir * 1.4, ay - h * 0.55);
      ctx.quadraticCurveTo(ax + dir * 5.0, ay, ax - dir * 0.8, ay + h * 0.55);
      ctx.strokeStyle = HALO;
      ctx.lineWidth = 3.8;
      ctx.stroke();
      ctx.strokeStyle = '#3353b0';
      ctx.lineWidth = 1.95;
      ctx.stroke();
    }
    ctx.restore();
  };

  // 右侧挥手动感弧线（贴近角色右侧手臂与悬空晃动处）
  drawArcPair(
    [
      [42, 80 + waveShift, 15, 1],
      [49, 86 + waveShift, 10.5, 1],
    ],
    rightEmphasis,
  );

  // 左侧挥手与扑腾动感弧线（贴近角色左侧手臂与悬空踢腿处）
  drawArcPair(
    [
      [-70, 90 - waveShift, 15, -1],
      [-77, 97 - waveShift, 10.5, -1],
    ],
    leftEmphasis,
  );

  // 悬空微幅踢脚弧线（位于左下双脚外侧）
  drawArcPair(
    [
      [-52, 138 + waveShift * 0.5, 11, -1],
      [-58, 143 + waveShift * 0.5, 8, -1],
    ],
    0.76,
  );
}

/** 前层动感点缀：绘制在桌宠精灵之前（仅漫画惊叹放射块与挥手挣扎动感弧线，不遮挡角色头部）。 */
export function drawDragHandFront(ctx: Context, bounds: FrameRect, pose: DragLiftPose): void {
  if (!beginHandSpace(ctx, bounds, pose)) return;
  ctx.save();
  ctx.rotate(-pose.handTilt);
  drawSurpriseWedges(ctx, pose.accentAlpha, pose.heldMs);
  drawFlailMotionArcs(ctx, pose);
  ctx.restore();
  ctx.restore();
}

/** 采样拖拽期热区/窗口区域掩码用的简化实心轮廓（含高位脑后虚拟手、左上惊叹块与左右摆动包络）。 */
export function drawDragMaskSilhouette(ctx: Context, bounds: FrameRect): void {
  const scale = bounds.width / 160;
  const cx = bounds.x + bounds.width * DRAG_PINCH_PIVOT_X;
  const topY = bounds.y - bounds.height * 0.26 - 50 * scale;
  const handW = 92 * scale;
  const handH = 72 * scale;
  const bodyX = bounds.x - bounds.width * 0.34;
  const bodyY = bounds.y - bounds.height * 0.26;
  const bodyW = bounds.width * 1.7;
  const bodyH = bounds.height * 1.28;
  ctx.fillStyle = '#000';
  if (typeof ctx.fillRect === 'function') {
    ctx.fillRect(cx - 22 * scale, topY, handW, handH);
    ctx.fillRect(bodyX, bodyY, bodyW, bodyH);
  }
}
