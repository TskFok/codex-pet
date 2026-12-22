import type { FrameRect, PetExpressionId } from '../types';
import { IDENTITY_TRANSFORM, type SpriteTransform } from './idle-actions';

export const EXPRESSION_IDS: readonly PetExpressionId[] = [
  'happy',
  'excited',
  'confused',
  'angry',
  'sad',
  'shy',
  'sleepy',
  'surprised',
  'dizzy',
  'smug',
  'wink',
];

export const EXPRESSION_LABELS: Readonly<Record<PetExpressionId, string>> = {
  happy: '开心',
  excited: '兴奋',
  confused: '疑惑',
  angry: '生气',
  sad: '失落',
  shy: '害羞',
  sleepy: '困倦',
  surprised: '惊讶',
  dizzy: '晕乎',
  smug: '得意',
  wink: '眨眼',
};

export const EXPRESSION_QUIPS: Readonly<Record<PetExpressionId, string>> = {
  happy: '嘿嘿，今天心情超好呀~',
  excited: '哇塞！闪闪发光，干劲满满 ✨',
  confused: '嗯…？让我歪着头仔细想想~',
  angry: '哼！再这样我可要鼓起脸生气啦！',
  sad: '唉… 我先缓一缓。',
  shy: '唔… 突然这么看着人家会害羞的啦…',
  sleepy: '呼噜… 有点困了，稍微眯一小会儿…',
  surprised: '呜哇！吓了我一大跳！',
  dizzy: '天旋地转… 眼前全是小星星…',
  smug: '嘿嘿，这波隐身技巧是不是天衣无缝~',
  wink: '被你发现啦 ♪ 算你眼力厉害！',
};

export const DEFAULT_EXPRESSION_DURATIONS: Readonly<Record<PetExpressionId, number>> = {
  happy: 2200,
  excited: 2400,
  confused: 2000,
  angry: 2200,
  sad: 2800,
  shy: 2300,
  sleepy: 3000,
  surprised: 1600,
  dizzy: 2600,
  smug: 2200,
  wink: 2000,
};

const EXPRESSION_SET = new Set<string>(EXPRESSION_IDS);

export function isPetExpressionId(value: unknown): value is PetExpressionId {
  return typeof value === 'string' && EXPRESSION_SET.has(value);
}

export interface ExpressionOptions {
  durationMs?: number;
  priority?: number;
}

export interface ExpressionSample {
  id: PetExpressionId;
  elapsedMs: number;
  durationMs: number;
  progress: number;
  alpha: number;
  priority: number;
}

interface ActiveExpression {
  id: PetExpressionId;
  startedAt: number;
  durationMs: number;
  priority: number;
}

const TAU = Math.PI * 2;
const FADE_IN_MS = 120;
const FADE_OUT_MS = 220;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function easeOutBack(t: number): number {
  const u = clamp01(t) - 1;
  return 1 + 2.7 * u * u * u + 1.7 * u * u;
}

function smoothstep(t: number): number {
  const u = clamp01(t);
  return u * u * (3 - 2 * u);
}

export class PetExpressionController {
  private active?: ActiveExpression;

  get currentId(): PetExpressionId | undefined {
    return this.active?.id;
  }

  trigger(id: PetExpressionId, nowMs: number, options?: ExpressionOptions): boolean {
    const priority = options?.priority ?? 2;
    const current = this.active;
    if (current && nowMs < current.startedAt + current.durationMs && priority < current.priority) {
      return false;
    }
    const rawDuration = options?.durationMs;
    const durationMs =
      rawDuration !== undefined && Number.isFinite(rawDuration) && rawDuration > 0
        ? rawDuration
        : DEFAULT_EXPRESSION_DURATIONS[id];
    this.active = {
      id,
      startedAt: nowMs,
      durationMs,
      priority,
    };
    return true;
  }

  sample(nowMs: number): ExpressionSample | undefined {
    const active = this.active;
    if (!active) return undefined;
    const elapsedMs = nowMs - active.startedAt;
    if (elapsedMs < 0) return undefined;
    if (elapsedMs >= active.durationMs) {
      this.active = undefined;
      return undefined;
    }
    const progress = clamp01(elapsedMs / active.durationMs);
    const fadeIn = smoothstep(elapsedMs / Math.min(FADE_IN_MS, active.durationMs * 0.35));
    const fadeOut = smoothstep(
      (active.durationMs - elapsedMs) / Math.min(FADE_OUT_MS, active.durationMs * 0.35),
    );
    return {
      id: active.id,
      elapsedMs,
      durationMs: active.durationMs,
      progress,
      alpha: fadeIn * fadeOut,
      priority: active.priority,
    };
  }

  clear(): void {
    this.active = undefined;
  }
}

/** 表情期间附带的轻盈身体微动，与精灵表情或无表情素材的默认动作自然融合。 */
export function expressionTransform(sample: ExpressionSample): SpriteTransform {
  const sec = sample.elapsedMs / 1000;
  const env = sample.alpha;
  if (env <= 0) return IDENTITY_TRANSFORM;
  switch (sample.id) {
    case 'happy': {
      const bob = Math.sin(sec * 7.2) * env;
      return {
        offsetX: 0,
        offsetY: -0.016 * Math.abs(bob),
        scaleX: 1 + 0.02 * bob,
        scaleY: 1 - 0.018 * bob,
        rotation: 0.036 * Math.sin(sec * 4.5) * env,
      };
    }
    case 'excited': {
      const hop = Math.abs(Math.sin(sec * 9.5)) * env;
      return {
        offsetX: 0,
        offsetY: -0.036 * hop,
        scaleX: 1 - 0.026 * hop,
        scaleY: 1 + 0.042 * hop,
        rotation: 0.045 * Math.sin(sec * 9.5) * env,
      };
    }
    case 'confused': {
      const hold = smoothstep(sample.elapsedMs / 240) * env;
      return {
        offsetX: 0.012 * hold,
        offsetY: -0.006 * hold,
        scaleX: 1,
        scaleY: 1 + 0.012 * hold,
        rotation: 0.088 * hold + 0.012 * Math.sin(sec * 3.1) * env,
      };
    }
    case 'angry': {
      const shiver = Math.sin(sec * 34) * env * (1 - sample.progress * 0.45);
      const puff = smoothstep(sample.elapsedMs / 160) * env;
      return {
        offsetX: 0.013 * shiver,
        offsetY: 0.008 * puff,
        scaleX: 1 + 0.032 * puff,
        scaleY: 1 - 0.024 * puff,
        rotation: -0.028 * puff + 0.02 * shiver,
      };
    }
    case 'sad': {
      const slump = smoothstep(sample.elapsedMs / 320) * env;
      const tremble = Math.sin(sec * 13) * slump;
      return {
        offsetX: 0.004 * tremble,
        offsetY: slump * 0.018 + tremble * 0.003,
        scaleX: 1 + 0.008 * slump,
        scaleY: 1 - 0.025 * slump,
        rotation: 0.016 * slump + 0.006 * tremble,
      };
    }
    case 'shy': {
      const sway = Math.sin(sec * 4.8) * env;
      const squish = smoothstep(sample.elapsedMs / 200) * env;
      return {
        offsetX: 0.01 * sway,
        offsetY: 0.009 * squish,
        scaleX: 1 + 0.018 * squish,
        scaleY: 1 - 0.026 * squish,
        rotation: 0.042 * sway,
      };
    }
    case 'sleepy': {
      const nod = Math.sin(sec * 2.3) * env;
      return {
        offsetX: 0,
        offsetY: 0.012 * env + 0.006 * nod,
        scaleX: 1 + 0.014 * env,
        scaleY: 1 - 0.022 * env - 0.008 * nod,
        rotation: 0.055 * env + 0.024 * nod,
      };
    }
    case 'surprised': {
      const jolt = Math.exp(-sec * 6.5) * Math.sin(sec * 18);
      const pop = smoothstep(sample.elapsedMs / 75) * Math.exp(-sec * 2.4);
      return {
        offsetX: 0,
        offsetY: -0.052 * pop,
        scaleX: 1 - 0.036 * pop + 0.02 * jolt,
        scaleY: 1 + 0.056 * pop - 0.02 * jolt,
        rotation: 0.035 * jolt,
      };
    }
    case 'dizzy': {
      const wobble = Math.sin(sec * 6.4) * env;
      return {
        offsetX: 0.022 * wobble,
        offsetY: 0.008 * Math.cos(sec * 6.4) * env,
        scaleX: 1 + 0.015 * Math.cos(sec * 8) * env,
        scaleY: 1 - 0.015 * Math.cos(sec * 8) * env,
        rotation: 0.092 * wobble,
      };
    }
    case 'smug': {
      const sway = Math.sin(sec * 4.2) * env;
      return {
        offsetX: 0.008 * sway,
        offsetY: -0.008 * env,
        scaleX: 1 + 0.012 * env,
        scaleY: 1 + 0.014 * env,
        rotation: 0.05 * sway,
      };
    }
    case 'wink': {
      const tilt = smoothstep(sample.elapsedMs / 180) * env;
      return {
        offsetX: 0.01 * tilt,
        offsetY: -0.014 * tilt,
        scaleX: 1 - 0.01 * tilt,
        scaleY: 1 + 0.02 * tilt,
        rotation: -0.068 * tilt + 0.016 * Math.sin(sec * 6) * env,
      };
    }
  }
}

type Context = CanvasRenderingContext2D;

function canDrawAccent(ctx: Context): boolean {
  return (
    typeof ctx.save === 'function' &&
    typeof ctx.restore === 'function' &&
    typeof ctx.translate === 'function' &&
    typeof ctx.rotate === 'function' &&
    typeof ctx.scale === 'function' &&
    typeof ctx.beginPath === 'function' &&
    typeof ctx.moveTo === 'function' &&
    typeof ctx.lineTo === 'function' &&
    typeof ctx.stroke === 'function' &&
    typeof ctx.fill === 'function'
  );
}

function drawFourPointStar(
  ctx: Context,
  x: number,
  y: number,
  r: number,
  fill: string,
  stroke: string,
): void {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + r * 0.2, y - r * 0.2, x + r * 0.85, y);
  ctx.quadraticCurveTo(x + r * 0.2, y + r * 0.2, x, y + r);
  ctx.quadraticCurveTo(x - r * 0.2, y + r * 0.2, x - r * 0.85, y);
  ctx.quadraticCurveTo(x - r * 0.2, y - r * 0.2, x, y - r);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(0.9, r * 0.16);
  ctx.stroke();
}

function drawAngerMark(ctx: Context, x: number, y: number, size: number): void {
  const arms: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    [-size * 0.9, -size * 0.26, -size * 0.24, -size * 0.24, -size * 0.26, -size * 0.9],
    [size * 0.26, -size * 0.9, size * 0.24, -size * 0.24, size * 0.9, -size * 0.26],
    [size * 0.9, size * 0.26, size * 0.24, size * 0.24, size * 0.26, size * 0.9],
    [-size * 0.26, size * 0.9, -size * 0.24, size * 0.24, -size * 0.9, size * 0.26],
  ];
  ctx.save();
  ctx.translate(x, y);
  const trace = () => {
    ctx.beginPath();
    for (const arm of arms) {
      ctx.moveTo(arm[0], arm[1]);
      ctx.quadraticCurveTo(arm[2], arm[3], arm[4], arm[5]);
    }
  };
  trace();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = size * 0.56;
  ctx.stroke();
  trace();
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = size * 0.28;
  ctx.stroke();
  ctx.restore();
}

function drawHaloText(
  ctx: Context,
  text: string,
  x: number,
  y: number,
  fontSize: number,
  fill: string,
): void {
  if (typeof ctx.fillText !== 'function' || typeof ctx.strokeText !== 'function') return;
  ctx.font = `900 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.lineWidth = Math.max(2.6, fontSize * 0.24);
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function drawSmallHeart(ctx: Context, x: number, y: number, r: number, fill: string): void {
  if (typeof ctx.bezierCurveTo !== 'function') return;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, r * 0.85);
  ctx.bezierCurveTo(-r * 1.15, r * 0.15, -r * 1.05, -r * 0.9, 0, -r * 0.25);
  ctx.bezierCurveTo(r * 1.05, -r * 0.9, r * 1.15, r * 0.15, 0, r * 0.85);
  ctx.closePath();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = Math.max(1.2, r * 0.32);
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function drawCheekGlow(
  ctx: Context,
  cx: number,
  cy: number,
  spread: number,
  radius: number,
  alpha: number,
): void {
  if (typeof ctx.createRadialGradient !== 'function' || typeof ctx.ellipse !== 'function') return;
  for (const side of [-1, 1]) {
    const x = cx + side * spread;
    const grad = ctx.createRadialGradient(x, cy, 0, x, cy, radius);
    grad.addColorStop(0, `rgba(255, 138, 174, ${alpha})`);
    grad.addColorStop(1, 'rgba(255, 138, 174, 0)');
    ctx.beginPath();
    ctx.ellipse(x, cy, radius * 1.25, radius * 0.82, 0, 0, TAU);
    ctx.fillStyle = grad;
    ctx.fill();
  }
}

/**
 * 跟随精灵变换绘制日系动漫头顶/脸颊表情符号（参考 deepseek.png：✨、?、💢、Z、!、腮红与晕圈）。
 * 有专属表情图集时以清脆头顶动效点缀，无专属表情图集时补充柔和脸颊光晕与符号增强情绪表现力。
 */
export function drawExpressionAccent(
  ctx: Context,
  bounds: FrameRect,
  pose: SpriteTransform,
  sample: ExpressionSample,
  hasSpriteExpression: boolean,
  pivotX = 0.5,
  pivotY = 1,
  accentSide: 'left' | 'right' = 'right',
): void {
  if (sample.alpha <= 0 || !canDrawAccent(ctx)) return;
  const w = bounds.width;
  const h = bounds.height;
  if (!(w > 0 && h > 0)) return;
  const sec = sample.elapsedMs / 1000;
  const pop = easeOutBack(Math.min(1, sample.elapsedMs / 200));
  const unit = Math.min(w, h);

  const anchorX = bounds.x + w * (pivotX + pose.offsetX);
  const anchorY = bounds.y + h * (pivotY + pose.offsetY);

  ctx.save();
  ctx.translate(anchorX, anchorY);
  ctx.rotate(pose.rotation);
  ctx.scale(pose.scaleX, pose.scaleY);
  ctx.translate(-w * pivotX, -h * pivotY);
  ctx.globalAlpha *= clamp01(sample.alpha);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 根据边缘位置将头顶符号放在屏幕内侧，避免躲在右边缘时符号被画布裁切
  const dir = accentSide === 'left' ? -1 : 1;
  const topRightX = accentSide === 'left' ? w * 0.17 : w * 0.83;
  const topLeftX = accentSide === 'left' ? w * 0.82 : w * 0.18;
  const topRightY = h * 0.16;

  switch (sample.id) {
    case 'happy': {
      if (!hasSpriteExpression) {
        drawCheekGlow(ctx, w * 0.5, h * 0.44, w * 0.13, unit * 0.08, 0.42);
      }
      if (typeof ctx.quadraticCurveTo === 'function') {
        const pulse = 0.85 + 0.15 * Math.sin(sec * 8);
        drawFourPointStar(
          ctx,
          topRightX,
          topRightY + Math.sin(sec * 5) * unit * 0.015,
          unit * 0.068 * pop * pulse,
          '#fff3ba',
          '#eab308',
        );
        drawSmallHeart(
          ctx,
          topLeftX,
          h * 0.21 - Math.sin(sec * 4.2) * unit * 0.015,
          unit * 0.044 * pop,
          '#ff7aa2',
        );
      }
      break;
    }
    case 'excited': {
      if (typeof ctx.quadraticCurveTo === 'function') {
        const p1 = 0.86 + 0.2 * Math.sin(sec * 10);
        const p2 = 0.86 + 0.2 * Math.cos(sec * 10);
        drawFourPointStar(
          ctx,
          topRightX + dir * unit * 0.02,
          topRightY,
          unit * 0.095 * pop * p1,
          '#fbd77e',
          '#d97706',
        );
        drawFourPointStar(ctx, topLeftX, h * 0.19, unit * 0.062 * pop * p2, '#fff5cc', '#f59e0b');
        drawFourPointStar(
          ctx,
          topRightX - dir * unit * 0.07,
          topRightY + unit * 0.1,
          unit * 0.044 * pop * p2,
          '#90c8ff',
          '#3b82f6',
        );
      }
      break;
    }
    case 'confused': {
      const tilt = dir * (0.12 + 0.1 * Math.sin(sec * 5.2));
      ctx.save();
      ctx.translate(topRightX + dir * unit * 0.02, topRightY + unit * 0.01);
      ctx.rotate(tilt);
      ctx.scale(pop, pop);
      drawHaloText(ctx, '?', 0, 0, unit * 0.21, '#2a3578');
      ctx.restore();
      break;
    }
    case 'sad': {
      if (typeof ctx.quadraticCurveTo === 'function') {
        const y = topRightY + unit * (0.04 + 0.014 * Math.sin(sec * 3));
        const r = unit * 0.052 * pop;
        const x = topRightX - dir * unit * 0.04;
        ctx.beginPath();
        ctx.moveTo(x, y - r);
        ctx.quadraticCurveTo(x + r * 1.6, y + r, x, y + r);
        ctx.quadraticCurveTo(x - r * 1.6, y + r, x, y - r);
        ctx.closePath();
        ctx.fillStyle = '#a4b9d3';
        ctx.fill();
        ctx.strokeStyle = '#657da0';
        ctx.lineWidth = Math.max(1, r * 0.18);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + dir * r * 1.3, y + r * 1.2);
        ctx.quadraticCurveTo(x + dir * r * 2.7, y + r * 0.5, x + dir * r * 3.6, y + r * 1.3);
        ctx.stroke();
      }
      break;
    }
    case 'angry': {
      if (!hasSpriteExpression) {
        drawCheekGlow(ctx, w * 0.5, h * 0.44, w * 0.13, unit * 0.085, 0.52);
      }
      if (typeof ctx.quadraticCurveTo === 'function') {
        const throb = 0.92 + 0.14 * Math.sin(sec * 15);
        drawAngerMark(ctx, topRightX, topRightY + unit * 0.03, unit * 0.082 * pop * throb);
      }
      break;
    }
    case 'shy': {
      drawCheekGlow(
        ctx,
        w * 0.5,
        h * 0.44,
        w * 0.135,
        unit * (hasSpriteExpression ? 0.072 : 0.095),
        hasSpriteExpression ? 0.26 : 0.55,
      );
      const drift = Math.sin(sec * 4.2) * unit * 0.018;
      drawSmallHeart(
        ctx,
        topRightX,
        topRightY + unit * 0.02 - Math.abs(drift),
        unit * 0.056 * pop,
        '#ff7ca8',
      );
      drawSmallHeart(
        ctx,
        topRightX - dir * unit * 0.07,
        topRightY + unit * 0.1 - drift * 0.7,
        unit * 0.036 * pop,
        '#ffa3c1',
      );
      break;
    }
    case 'sleepy': {
      const cycle1 = (sec * 0.65) % 1;
      const cycle2 = (sec * 0.65 + 0.5) % 1;
      const waves: ReadonlyArray<readonly [number, number, number]> = [
        [cycle1, 0.15, 0],
        [cycle2, 0.105, -0.05 * dir],
      ];
      for (const wave of waves) {
        const cycle = wave[0];
        const sizeMul = wave[1];
        const xShift = wave[2];
        const a = Math.sin(cycle * Math.PI);
        ctx.save();
        ctx.globalAlpha *= a;
        const zx = topRightX + (xShift + Math.sin(cycle * TAU) * 0.02) * unit;
        const zy = topRightY + (0.09 - cycle * 0.15) * unit;
        drawHaloText(ctx, 'Z', zx, zy, unit * sizeMul, '#2a3578');
        ctx.restore();
      }
      break;
    }
    case 'surprised': {
      const bounce = 1 + 0.08 * Math.sin(sec * 14);
      ctx.save();
      ctx.translate(topRightX + dir * unit * 0.02, topRightY + unit * 0.01);
      ctx.rotate(dir * 0.14);
      ctx.scale(pop * bounce, pop * bounce);
      drawHaloText(ctx, '!', 0, 0, unit * 0.22, '#ef4444');
      ctx.restore();
      break;
    }
    case 'smug': {
      if (typeof ctx.quadraticCurveTo === 'function') {
        const pulse = 0.84 + 0.18 * Math.sin(sec * 7.5);
        drawFourPointStar(
          ctx,
          topRightX,
          topRightY + Math.sin(sec * 4.5) * unit * 0.012,
          unit * 0.064 * pop * pulse,
          '#d8f3ff',
          '#38bdf8',
        );
        drawFourPointStar(
          ctx,
          topRightX - dir * unit * 0.08,
          topRightY + unit * 0.09,
          unit * 0.036 * pop,
          '#fff3ba',
          '#eab308',
        );
      }
      break;
    }
    case 'wink': {
      if (typeof ctx.quadraticCurveTo === 'function') {
        const pulse = 0.86 + 0.16 * Math.sin(sec * 8.5);
        drawFourPointStar(
          ctx,
          topRightX,
          topRightY,
          unit * 0.072 * pop * pulse,
          '#fff3ba',
          '#f59e0b',
        );
        drawSmallHeart(
          ctx,
          topRightX - dir * unit * 0.075,
          topRightY + unit * 0.095 - Math.abs(Math.sin(sec * 4)) * unit * 0.014,
          unit * 0.045 * pop,
          '#ff7aa2',
        );
      }
      break;
    }
    case 'dizzy': {
      const orbitY = h * 0.06;
      const orbitRx = w * 0.22;
      const orbitRy = h * 0.038;
      if (typeof ctx.ellipse === 'function') {
        ctx.beginPath();
        ctx.ellipse(w * 0.5, orbitY, orbitRx, orbitRy, 0, 0, TAU);
        ctx.strokeStyle = 'rgba(167, 139, 250, 0.55)';
        ctx.lineWidth = Math.max(1.2, unit * 0.012);
        ctx.stroke();
      }
      if (typeof ctx.quadraticCurveTo === 'function') {
        for (let i = 0; i < 3; i++) {
          const angle = sec * 5.2 + (i * TAU) / 3;
          const sx = w * 0.5 + Math.cos(angle) * orbitRx;
          const sy = orbitY + Math.sin(angle) * orbitRy;
          const depth = 0.72 + 0.28 * Math.sin(angle);
          drawFourPointStar(
            ctx,
            sx,
            sy,
            unit * 0.052 * pop * depth,
            i % 2 === 0 ? '#fbd77e' : '#c4b5fd',
            i % 2 === 0 ? '#d97706' : '#7c3aed',
          );
        }
      }
      break;
    }
  }

  ctx.restore();
}
