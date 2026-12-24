import type { PetExpressionId } from '../types';
import { DragShake } from './drag-shake';

export const DRAG_LIFT_ENTER_MS = 140;
export const DRAG_LIFT_EXIT_MS = 220;
/** 提起时侧身的朝向（弧度，负值面向屏幕左侧），让腰部弯折与垂落的四肢从正面可见。 */
export const DRAG_FACING_YAW = -0.78;
/** 不知道抓取位置时腰部上提的高度。模型高度约为 1。 */
const DEFAULT_LIFT = 0.24;
/** 抓得再低也要让双脚离地；抓得再高也不让头顶越过窗口上缘。 */
const MIN_LIFT = 0.2;
const MAX_LIFT = 0.6;
/** 窗口较窄，腰部只能小幅左右对位，否则头或尾巴会被裁掉。 */
const MAX_SHIFT_X = 0.14;
const MAX_SWING_RAD = 0.36;
const MAX_ANGULAR_VEL = 5;
const MAX_VERTICAL_OFFSET = 0.05;
const MAX_DT_SEC = 0.05;
const SPRING_K = 92;
const SPRING_C = 6.2;
const VERT_K = 140;
const VERT_C = 13.5;
/** 晃晕与缓过来时，扑腾力度的过渡速率（每秒）。 */
const DIZZY_BLEND_RATE = 9;
const OUTLINE = '#2a2442';
const HALO = 'rgba(255, 255, 255, 0.78)';
/** 放射块离腰部中心的距离，避开裙摆与后背。 */
const WEDGE_DISTANCE = 26;

type Context = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;

interface Point {
  x: number;
  y: number;
}

export interface DragLiftPose {
  /** 当前仍处于拖拽提起中；松手后的落地过渡期为 false。 */
  active: boolean;
  /** 提起进度 [0, 1]。 */
  entrance: number;
  /** 腰部相对站立位置的位移（模型世界单位，向右、向上为正）。 */
  offsetX: number;
  offsetY: number;
  /** 以腰部为支点的摆角（弧度，沿 Canvas 方向，顺时针为正）。 */
  swingAngle: number;
  scaleX: number;
  scaleY: number;
  /** 当前本次提起已持续的时间（毫秒）。 */
  heldMs: number;
  /** 摆动强度 [0, 1]，用于增强扑腾弧线表现。 */
  speed: number;
  /** 惊叹放射块与扑腾弧线的显隐强度 [0, 1]。 */
  accentAlpha: number;
  /** 扑腾相位 [-1, 1]。 */
  strugglePhase: number;
  /** 扑腾节奏步进（0 或 1），手脚两侧的动感弧线据此交替增强。 */
  waveStep: 0 | 1;
  /** 被晃晕后已持续的时间（毫秒），清醒时省略。 */
  dizzyMs?: number;
  /** 晕得没力气扑腾的程度 [0, 1]。 */
  limpness: number;
}

/** 动感点缀的锚点（画布像素），由骨骼实时投影得到。 */
export interface DragAccentAnchors {
  waist: Point;
  hands: Point;
  feet: Point;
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
  private grip = { x: 0, y: DEFAULT_LIFT };
  private readonly shake = new DragShake();
  private limpness = 0;

  get isDragging(): boolean {
    return this.dragging;
  }

  /** 腰部要抬到的高度（模型世界单位），不含晃动。 */
  get liftHeight(): number {
    return this.grip.y;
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
      this.shake.reset();
      if (current === 0) {
        this.startedAt = nowMs;
        this.angle = 0;
        this.verticalOffset = 0;
      }
      // 提起瞬间给一个轻快的回摆与上提弹性。
      this.angularVelocity = clamp(this.angularVelocity - 0.8, -MAX_ANGULAR_VEL, MAX_ANGULAR_VEL);
      this.verticalVelocity = clamp(this.verticalVelocity + 0.35, -1.6, 1.6);
      this.lastSampleAt = nowMs;
    }
  }

  /**
   * 设置腰部要对准的抓取点（相对站立时腰部的位移，向右、向上为正）。
   * 省略时按默认高度提起。
   */
  setGrip(grip?: Point): void {
    this.grip =
      grip && Number.isFinite(grip.x) && Number.isFinite(grip.y)
        ? {
            x: clamp(grip.x, -MAX_SHIFT_X, MAX_SHIFT_X),
            y: clamp(grip.y, MIN_LIFT, MAX_LIFT),
          }
        : { x: 0, y: DEFAULT_LIFT };
  }

  /** 记录拖拽位移，返回桌宠是否恰好在这一刻被晃晕。 */
  pushMotion(dx: number, dy: number, nowMs: number): boolean {
    if (!this.dragging || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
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
    this.verticalVelocity = clamp(this.verticalVelocity - clampedDy * 0.009, -1.8, 1.8);
    return this.shake.push(dx, dy, nowMs);
  }

  /** 松手时取走眩晕状态，同一次眩晕只结算一次落地反应。 */
  takeDizzy(nowMs: number): boolean {
    const dizzy = this.shake.isDizzy(nowMs);
    this.shake.reset();
    return dizzy;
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
    }

    const dizzyMs = this.dragging ? this.shake.dizzyMs(nowMs) : undefined;
    this.limpness +=
      ((dizzyMs === undefined ? 0 : 1) - this.limpness) * (1 - Math.exp(-DIZZY_BLEND_RATE * dt));

    const heldMs = Math.max(0, nowMs - this.startedAt);
    const heldSec = heldMs / 1000;
    const dynamicSwing = Math.abs(this.angle);
    const speed = clamp01((dynamicSwing - 0.1) / 0.24 + Math.abs(this.angularVelocity) * 0.08);

    // 悬空扑腾节律：手脚交替划动，身体随之小幅扭动。
    const struggleWeight = this.dragging ? easeInOutQuad(entrance) * (1 - 0.8 * this.limpness) : 0;
    const burstEnvelope = 0.65 + 0.35 * Math.sin(heldSec * 2.6);
    const wavePeriodMs = 125;
    const waveStep: 0 | 1 = (Math.floor(heldMs / wavePeriodMs) % 2) as 0 | 1;
    const strugglePhase = Math.sin((heldMs / wavePeriodMs) * Math.PI);
    const struggleAngle =
      struggleWeight * burstEnvelope * (0.022 * strugglePhase + 0.04 * Math.sin(heldSec * 5.1));
    const floatBobY =
      struggleWeight *
      (0.014 * Math.sin(heldSec * 4.2) + 0.009 * Math.abs(strugglePhase) * burstEnvelope);
    const stretchPulse = struggleWeight * 0.015 * Math.sin(heldSec * 8.4 + 0.4);

    const swingAngle = clamp(
      (this.angle + struggleAngle) * entrance,
      -MAX_SWING_RAD,
      MAX_SWING_RAD,
    );
    const gravityStretch =
      (0.048 + clamp(this.verticalOffset * 0.55, -0.025, 0.032) + stretchPulse) * entrance;
    const offsetY = (this.grip.y - this.verticalOffset * 0.6 - floatBobY) * entrance;
    const accentAlpha = this.dragging ? easeOutCubic(Math.min(1, entrance * 1.35)) : entrance * 0.5;

    return {
      active: this.dragging,
      entrance,
      offsetX: this.grip.x * entrance,
      offsetY,
      swingAngle,
      scaleX: 1 - gravityStretch * 0.68,
      scaleY: 1 + gravityStretch,
      heldMs,
      speed,
      accentAlpha,
      strugglePhase,
      waveStep,
      dizzyMs,
      limpness: this.limpness,
    };
  }

  reset(): void {
    this.dragging = false;
    this.transition = { from: 0, to: 0, at: 0, durationMs: DRAG_LIFT_ENTER_MS };
    this.startedAt = 0;
    this.setGrip();
    this.shake.reset();
    this.resetPhysics();
  }

  private resetPhysics(): void {
    this.lastSampleAt = undefined;
    this.angle = 0;
    this.angularVelocity = 0;
    this.verticalOffset = 0;
    this.verticalVelocity = 0;
    this.limpness = 0;
  }

  private entranceAt(nowMs: number): number {
    const transition = this.transition;
    if (transition.from === transition.to) return transition.to;
    const progress = easeOutCubic((nowMs - transition.at) / transition.durationMs);
    return transition.from + (transition.to - transition.from) * progress;
  }
}

/** 被提起悬空初期露惊讶表情，长时间悬空则鼓嘴生气；被晃晕时先顾着晕。 */
export function dragLiftExpression(pose: DragLiftPose): PetExpressionId | undefined {
  if (!pose.active) return undefined;
  if (pose.dizzyMs !== undefined) return 'dizzy';
  return pose.heldMs >= 2200 ? 'angry' : 'surprised';
}

function canDrawAccents(ctx: Context): boolean {
  return (
    typeof ctx.save === 'function' &&
    typeof ctx.restore === 'function' &&
    typeof ctx.translate === 'function' &&
    typeof ctx.scale === 'function' &&
    typeof ctx.rotate === 'function' &&
    typeof ctx.beginPath === 'function' &&
    typeof ctx.moveTo === 'function' &&
    typeof ctx.lineTo === 'function' &&
    typeof ctx.quadraticCurveTo === 'function' &&
    typeof ctx.closePath === 'function' &&
    typeof ctx.fill === 'function' &&
    typeof ctx.stroke === 'function' &&
    typeof ctx.createLinearGradient === 'function'
  );
}

function linear(
  ctx: Context,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  ...colors: string[]
): CanvasGradient {
  const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
  colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
  return gradient;
}

function fillAndStroke(
  ctx: Context,
  fill: Paint,
  outline = OUTLINE,
  width = 1.45,
  halo = false,
): void {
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

/** 腰部上方的惊叹放射块，指明受力提起的位置。 */
function drawLiftWedges(ctx: Context, alpha: number, heldMs: number): void {
  const pop =
    heldMs < 240
      ? 0.72 + 0.34 * Math.sin((heldMs / 240) * Math.PI * 0.75)
      : 1 + 0.04 * Math.sin(heldMs / 260);
  ctx.save();
  ctx.globalAlpha *= alpha;
  for (const [angle, len, width] of [
    [-1.45, 11.8, 4.6],
    [-1.02, 14.2, 5.4],
    [-0.58, 11.8, 4.6],
  ] as const) {
    const length = len * pop;
    const halfW = width * 0.5 * pop;
    ctx.save();
    ctx.rotate(angle);
    ctx.translate(WEDGE_DISTANCE, 0);
    ctx.beginPath();
    ctx.moveTo(0, -halfW * 0.52);
    ctx.lineTo(length, -halfW);
    ctx.quadraticCurveTo(length + 1.6, 0, length, halfW);
    ctx.lineTo(0, halfW * 0.52);
    ctx.quadraticCurveTo(-1.1, 0, 0, -halfW * 0.52);
    ctx.closePath();
    fillAndStroke(
      ctx,
      linear(ctx, 0, -halfW, length, halfW, '#ffef9b', '#ffd558', '#f8b93a'),
      '#b86d24',
      1.35,
      true,
    );
    ctx.restore();
  }
  ctx.restore();
}

/** 手脚末端外侧的一对扑腾弧线，dir 为弧线凸出的水平方向。 */
function drawFlailArcs(ctx: Context, dir: 1 | -1, size: number, alpha: number): void {
  ctx.save();
  ctx.globalAlpha *= clamp01(alpha);
  for (const [distance, length] of [
    [0, size],
    [6.5, size * 0.7],
  ] as const) {
    const x = dir * distance;
    ctx.beginPath();
    ctx.moveTo(x - dir * 1.4, -length * 0.55);
    ctx.quadraticCurveTo(x + dir * 5, 0, x - dir * 0.8, length * 0.55);
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 3.8;
    ctx.stroke();
    ctx.strokeStyle = '#3353b0';
    ctx.lineWidth = 1.95;
    ctx.stroke();
  }
  ctx.restore();
}

/** 前层动感点缀：腰部的惊叹放射块，以及跟随手脚的扑腾弧线。scale 为每逻辑单位的像素数。 */
export function drawDragAccents(
  ctx: Context,
  anchors: DragAccentAnchors,
  scale: number,
  pose: DragLiftPose,
): void {
  // 晕过去后不再扑腾，惊叹与弧线让位给头顶打转的星星。
  const alpha = pose.accentAlpha * (1 - pose.limpness);
  if (alpha <= 0.01 || !canDrawAccents(ctx)) return;
  const at = (point: Point, draw: () => void) => {
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    draw();
    ctx.restore();
  };
  const boost = 1 + pose.speed * 0.22;
  const shift = pose.strugglePhase * 3 * scale;
  const { waist, hands, feet } = anchors;
  at(waist, () => drawLiftWedges(ctx, alpha, pose.heldMs));
  // 角色面向左侧，手在左、脚在右，弧线分列身体两端并随节奏交替增强。
  at({ x: hands.x - 13 * scale, y: hands.y + shift }, () =>
    drawFlailArcs(ctx, -1, 13 * boost, alpha * (pose.waveStep === 0 ? 1 : 0.62)),
  );
  at({ x: feet.x + 13 * scale, y: feet.y - shift }, () =>
    drawFlailArcs(ctx, 1, 12 * boost, alpha * (pose.waveStep === 1 ? 1 : 0.62)),
  );
}
