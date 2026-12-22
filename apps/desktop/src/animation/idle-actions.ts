import type { VrmClipId } from '../assets/animations';
import type { IdleActionId, PetExpressionId } from '../types';
import type { InteractionEffect } from './effects';

export interface SpriteTransform {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
}

export const IDENTITY_TRANSFORM: Readonly<SpriteTransform> = Object.freeze({
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
});

export function isIdentityTransform(t: SpriteTransform): boolean {
  return t.offsetX === 0 && t.offsetY === 0 && t.scaleX === 1 && t.scaleY === 1 && t.rotation === 0;
}

export function composeTransforms(a: SpriteTransform, b: SpriteTransform): SpriteTransform {
  return {
    offsetX: a.offsetX + b.offsetX,
    offsetY: a.offsetY + b.offsetY,
    scaleX: a.scaleX * b.scaleX,
    scaleY: a.scaleY * b.scaleY,
    rotation: a.rotation + b.rotation,
  };
}

interface IdleChoreographyOptions {
  enabled: boolean;
  hasLookDirections: boolean;
  availableStates: ReadonlySet<string>;
  petId?: string;
}

export interface IdleChoreographyFrame {
  transform: SpriteTransform;
  spriteState?: string;
  clipId?: VrmClipId;
  yawRad?: number;
  lookX?: number;
  lookY?: number;
  inertiaX?: number;
  inertiaY?: number;
  lookDirectionIndex?: number;
  expression?: PetExpressionId;
  effect?: IdleEffect;
  additionalEffects?: readonly IdleEffect[];
  activeAction?: IdleActionId;
  progress?: number;
}

type ActionPose = Pick<
  IdleChoreographyFrame,
  | 'transform'
  | 'lookDirectionIndex'
  | 'spriteState'
  | 'clipId'
  | 'yawRad'
  | 'lookX'
  | 'lookY'
  | 'expression'
  | 'inertiaX'
  | 'inertiaY'
>;
type ActionContext = Omit<IdleChoreographyOptions, 'enabled'> & { side: number };
type Keyframe = readonly [progress: number, pose?: Partial<SpriteTransform>];
type IdleEffect = InteractionEffect & { anchor?: 'face' | 'rightHand' };
type EffectPulse = { at: number; effect: IdleEffect };

interface IdleAction {
  label: string;
  durationMs: number;
  weight: number;
  lookWeight?: number;
  onlyPets?: readonly string[];
  pose: (t: number, context: ActionContext) => ActionPose;
  pulses: readonly EffectPulse[];
}

const TAU = Math.PI * 2;
const MIN_REST_MS = 3800;
const MAX_REST_MS = 8200;
const BASELINE_FADE_MS = 480;
const RECENT_ACTIONS = 3;
const REST_FRAME: IdleChoreographyFrame = { transform: IDENTITY_TRANSFORM };
const DEEP_ONLY = ['deep-3d'] as const;
const MIO_ONLY = ['mio-3d'] as const;

function smoothstep(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

function envelope(t: number, fadeIn: number, fadeOut = fadeIn): number {
  return smoothstep(t / fadeIn) * smoothstep((1 - t) / fadeOut);
}

function interpolate(t: number, frames: readonly Keyframe[], side = 1): SpriteTransform {
  const next = frames.findIndex((frame) => t < frame[0]);
  if (next < 1) return IDENTITY_TRANSFORM;
  const start = frames[next - 1]!;
  const end = frames[next]!;
  const mix = smoothstep((t - start[0]) / (end[0] - start[0]));
  const value = (key: keyof SpriteTransform) => {
    const from = start[1]?.[key] ?? IDENTITY_TRANSFORM[key];
    const to = end[1]?.[key] ?? IDENTITY_TRANSFORM[key];
    return from + (to - from) * mix;
  };
  return {
    offsetX: side * value('offsetX'),
    offsetY: value('offsetY'),
    scaleX: value('scaleX'),
    scaleY: value('scaleY'),
    rotation: side * value('rotation'),
  };
}

function state(context: ActionContext, ...candidates: string[]): string {
  return candidates.find((candidate) => context.availableStates.has(candidate)) ?? 'idle';
}

function direction(index: number): number {
  return (index + 16) % 16;
}

function pulse(
  at: number,
  kind: InteractionEffect['kind'],
  count = 1,
  x = 0.5,
  y = 0.66,
  anchor?: IdleEffect['anchor'],
): EffectPulse {
  return { at, effect: { kind, count, x, y, bounce: 0, ...(anchor && { anchor }) } };
}

const GLANCE_POSES: readonly Keyframe[] = [
  [0],
  [0.18, { offsetX: -0.028, rotation: -0.09 }],
  [0.38, { offsetY: -0.016, scaleY: 1.023, rotation: -0.025 }],
  [0.68, { offsetX: 0.036, rotation: 0.09 }],
  [0.86, { offsetX: 0.018, offsetY: -0.009, rotation: 0.03 }],
  [1],
];
const GLANCE_DIRECTIONS = [-4, -4, -3, -2, -1, 0, 1, 2, 3, 4, 4, 3, 2, 1, 0];

const STRETCH_POSES: readonly Keyframe[] = [
  [0],
  [0.2, { scaleX: 1.07, scaleY: 0.91 }],
  [0.42, { scaleX: 0.92, scaleY: 1.11, offsetY: -0.025, rotation: -0.028 }],
  [0.56, { scaleX: 0.93, scaleY: 1.105, offsetY: -0.024, rotation: 0.024 }],
  [0.64, { scaleX: 0.93, scaleY: 1.105, offsetY: -0.024, rotation: 0.024 }],
  [0.85, { scaleX: 1.023, scaleY: 0.976 }],
  [1],
];

const DOZE_POSES: readonly Keyframe[] = [
  [0],
  [0.23, { rotation: 0.075, scaleY: 0.982 }],
  [0.32, { rotation: 0.04 }],
  [0.46, { rotation: 0.113, scaleY: 0.967 }],
  [0.55, { rotation: 0.086, scaleY: 0.984 }],
  [0.73, { rotation: 0.153, scaleY: 0.953 }],
  [0.81, { rotation: 0.151, scaleY: 0.953 }],
  [0.86, { offsetY: -0.032, rotation: -0.049, scaleY: 1.045 }],
  [0.92, { rotation: 0.029, scaleX: 1.027, scaleY: 0.974 }],
  [1],
];

const HOP_POSES: readonly Keyframe[] = [
  [0],
  [0.13, { scaleX: 1.08, scaleY: 0.912 }],
  [0.28, { offsetX: 0.024, offsetY: -0.11, scaleY: 1.055, rotation: 0.07 }],
  [0.45, { offsetX: 0.018, scaleX: 1.095, scaleY: 0.9 }],
  [0.63, { offsetX: -0.019, offsetY: -0.085, scaleY: 1.04, rotation: -0.07 }],
  [0.81, { scaleX: 1.075, scaleY: 0.925 }],
  [0.91, { scaleX: 0.988, scaleY: 1.02, offsetY: -0.008 }],
  [1],
];

const PACE_POSES: readonly Keyframe[] = [
  [0],
  [0.26, { offsetX: 0.1 }],
  [0.42, { offsetX: 0.1 }],
  [0.77, { offsetX: -0.07 }],
  [0.82, { offsetX: -0.07 }],
  [0.97],
  [1],
];
const PACE_LEGS = [
  { start: 0, end: 0.26, steps: 2, heading: 1, sprite: 'running-right' },
  { start: 0.42, end: 0.77, steps: 3, heading: -1, sprite: 'running-left' },
  { start: 0.82, end: 0.97, steps: 1, heading: 1, sprite: 'running-right' },
];

const PEEK_POSES: readonly Keyframe[] = [
  [0],
  [0.31, { rotation: 0.15, offsetX: 0.032, scaleX: 1.05, scaleY: 1.05 }],
  [0.55, { rotation: 0.15, offsetX: 0.032, scaleX: 1.05, scaleY: 1.05 }],
  [0.76, { rotation: -0.12, offsetX: -0.028, scaleX: 1.035, scaleY: 1.035 }],
  [1],
];

const TURN_POSES: readonly Keyframe[] = [
  [0],
  [0.29, { offsetX: 0.074, rotation: 0.087 }],
  [0.5, { offsetY: -0.077, scaleY: 1.057, rotation: -0.042 }],
  [0.74, { offsetX: -0.045, scaleX: 1.044, scaleY: 0.96, rotation: -0.074 }],
  [1],
];

export const IDLE_ACTIONS: Readonly<Record<IdleActionId, IdleAction>> = {
  'glance-around': {
    label: '好奇张望',
    durationMs: 2900,
    weight: 10,
    lookWeight: 1.35,
    pose: (t, ctx) => {
      const transform = interpolate(t, GLANCE_POSES, ctx.side);
      const lookX = Math.sin(t * Math.PI * 2) * 0.85 * ctx.side;
      const lookY = -0.15 * Math.sin(t * Math.PI);
      if (ctx.hasLookDirections) {
        transform.rotation *= 0.6;
        if (t < 0.08 || t >= 0.96) return { transform, clipId: 'idle', lookX, lookY };
        const step = Math.floor(((t - 0.08) / 0.88) * GLANCE_DIRECTIONS.length);
        return {
          transform,
          clipId: 'idle',
          lookX,
          lookY,
          lookDirectionIndex: direction(GLANCE_DIRECTIONS[step]! * ctx.side),
        };
      }
      return {
        transform,
        clipId: 'review',
        lookX,
        lookY,
        spriteState: t >= 0.08 && t < 0.94 ? state(ctx, 'review') : undefined,
      };
    },
    pulses: [pulse(0.52, 'sparkle', 2)],
  },
  stretch: {
    label: '伸懒腰',
    durationMs: 2400,
    weight: 12,
    pose: (t, ctx) => ({
      transform: interpolate(t, STRETCH_POSES, ctx.side),
      clipId: 'stretch',
      expression: t >= 0.14 && t < 0.56 ? 'sleepy' : t >= 0.56 && t < 0.9 ? 'happy' : undefined,
    }),
    pulses: [pulse(0.56, 'sparkle', 2)],
  },
  doze: {
    label: '打盹小憩',
    durationMs: 4400,
    weight: 9,
    pose: (t, ctx) => {
      const transform = interpolate(t, DOZE_POSES, ctx.side);
      transform.scaleY += 0.008 * Math.sin(2 * TAU * t) * envelope(t, 0.2, 0.22);
      const clipId: VrmClipId = t < 0.12 ? 'sit-enter' : t < 0.88 ? 'sit-doze' : 'sit-exit';
      return {
        transform,
        clipId,
        spriteState: t >= 0.1 && t < 0.86 ? state(ctx, 'waiting') : undefined,
        expression:
          t >= 0.1 && t < 0.84 ? 'sleepy' : t >= 0.84 && t < 0.95 ? 'surprised' : undefined,
      };
    },
    pulses: [pulse(0.25, 'zzz', 1, 0.59), pulse(0.46, 'zzz', 1, 0.55), pulse(0.69, 'zzz', 1, 0.61)],
  },
  'sit-rest': {
    label: '坐下晃脚',
    durationMs: 4600,
    weight: 15,
    pose: (t, ctx) => {
      const clipId: VrmClipId = t < 0.12 ? 'sit-enter' : t < 0.88 ? 'sit-idle' : 'sit-exit';
      const lookX = Math.sin(t * TAU) * 0.4 * ctx.side;
      return {
        transform: IDENTITY_TRANSFORM,
        clipId,
        lookX,
        lookY: -0.08,
        expression: t >= 0.18 && t < 0.84 ? 'happy' : undefined,
      };
    },
    pulses: [pulse(0.45, 'note', 1, 0.56, 0.58)],
  },
  'sit-doze': {
    label: '坐着打盹',
    durationMs: 4800,
    weight: 11,
    pose: (t) => {
      const clipId: VrmClipId = t < 0.11 ? 'sit-enter' : t < 0.89 ? 'sit-doze' : 'sit-exit';
      return {
        transform: IDENTITY_TRANSFORM,
        clipId,
        expression:
          t >= 0.12 && t < 0.82 ? 'sleepy' : t >= 0.82 && t < 0.94 ? 'surprised' : undefined,
      };
    },
    pulses: [pulse(0.28, 'zzz', 1, 0.58, 0.56), pulse(0.55, 'zzz', 1, 0.54, 0.56)],
  },
  nap: {
    label: '蜷缩打盹',
    durationMs: 5200,
    weight: 9,
    pose: (t) => {
      const clipId: VrmClipId = t < 0.1 ? 'sit-enter' : t < 0.9 ? 'sleep-curl' : 'sit-exit';
      return {
        transform: IDENTITY_TRANSFORM,
        clipId,
        expression: t >= 0.1 && t < 0.88 ? 'sleepy' : undefined,
      };
    },
    pulses: [
      pulse(0.24, 'zzz', 1, 0.56, 0.62),
      pulse(0.52, 'zzz', 1, 0.52, 0.62),
      pulse(0.76, 'zzz', 1, 0.58, 0.62),
    ],
  },
  'hum-sway': {
    label: '哼歌摇摆',
    durationMs: 3400,
    weight: 10,
    pose: (t, ctx) => {
      const strength = envelope(t, 0.16, 0.22);
      const swing = Math.sin(t * 2.5 * TAU) * strength * ctx.side;
      const beat = Math.sin(t * 5 * Math.PI) ** 2 * strength;
      return {
        transform: {
          rotation: 0.1 * swing,
          offsetX: 0.038 * swing,
          offsetY: -0.018 * beat,
          scaleX: 1 + 0.014 * beat,
          scaleY: 1 - 0.022 * beat,
        },
        clipId: t >= 0.36 && t < 0.66 ? 'waving' : 'waiting',
        yawRad: 0.22 * swing,
        spriteState: t >= 0.36 && t < 0.66 ? state(ctx, 'waving') : undefined,
        expression: t >= 0.1 && t < 0.9 ? 'happy' : undefined,
      };
    },
    pulses: [pulse(0.2, 'note', 1, 0.42), pulse(0.4, 'note', 1, 0.58), pulse(0.6, 'note', 1, 0.48)],
  },
  'mini-hop': {
    label: '原地轻蹦',
    durationMs: 1800,
    weight: 8,
    pose: (t, ctx) => ({
      transform: interpolate(t, HOP_POSES, ctx.side),
      clipId: 'jumping',
      spriteState: t >= 0.13 && t < 0.83 ? state(ctx, 'jumping') : undefined,
      expression: t >= 0.1 && t < 0.92 ? 'excited' : undefined,
    }),
    pulses: [pulse(0.16, 'star', 2, 0.56, 0.78), pulse(0.48, 'sparkle', 1, 0.44, 0.78)],
  },
  pacing: {
    label: '原地小踱步',
    durationMs: 3200,
    weight: 8,
    pose: (t, ctx) => {
      const transform = interpolate(t, PACE_POSES);
      if (t === 0) return { transform, clipId: 'idle' };
      const leg = PACE_LEGS.find((phase) => phase.start <= t && t < phase.end);
      if (leg) {
        const progress = (t - leg.start) / (leg.end - leg.start);
        const strength = envelope(progress, 0.22);
        transform.offsetY = -0.014 * Math.sin(progress * leg.steps * Math.PI) ** 2 * strength;
        transform.rotation = 0.047 * leg.heading * strength;
        return {
          transform,
          clipId: leg.sprite as VrmClipId,
          spriteState: state(ctx, leg.sprite, 'running'),
        };
      }
      if (ctx.hasLookDirections && t >= 0.26 && t < 0.42)
        return { transform, clipId: 'idle', lookX: 0.7, lookDirectionIndex: 4 };
      return { transform, clipId: 'idle', spriteState: state(ctx, 'idle') };
    },
    pulses: [],
  },
  'curious-peek': {
    label: '歪头观察',
    durationMs: 2800,
    weight: 11,
    lookWeight: 1.25,
    pose: (t, ctx) => {
      const transform = interpolate(t, PEEK_POSES, ctx.side);
      if (t < 0.11 || t >= 0.9) return { transform, clipId: 'idle' };
      const expression: PetExpressionId | undefined = t >= 0.22 && t < 0.8 ? 'confused' : undefined;
      const lookX = (t < 0.64 ? 0.55 : -0.55) * ctx.side;
      return ctx.hasLookDirections
        ? {
            transform,
            clipId: 'review',
            lookX,
            lookY: -0.1,
            lookDirectionIndex: direction((t < 0.64 ? 2 : -2) * ctx.side),
            expression,
          }
        : {
            transform,
            clipId: 'review',
            lookX,
            lookY: -0.1,
            spriteState: state(ctx, 'review'),
            expression,
          };
    },
    pulses: [pulse(0.33, 'question', 1, 0.61)],
  },
  'happy-wiggle': {
    label: '雀跃扭扭',
    durationMs: 2200,
    weight: 9,
    pose: (t, ctx) => {
      const strength = envelope(t, 0.12, 0.28) * (1 - 0.65 * t);
      const wiggle = strength * Math.sin(6 * TAU * t);
      const jelly = strength * Math.sin(8 * TAU * t);
      const hop = t < 0.72 ? 0 : Math.sin((Math.PI * (t - 0.72)) / 0.28) ** 2;
      return {
        transform: {
          rotation: 0.13 * wiggle * ctx.side,
          offsetX: 0.018 * wiggle * ctx.side,
          offsetY: -0.046 * hop,
          scaleX: 1 + 0.065 * jelly,
          scaleY: 1 - 0.065 * jelly + 0.028 * hop,
        },
        clipId: t >= 0.08 && t < 0.55 ? 'waving' : 'waiting',
        yawRad: 0.28 * wiggle * ctx.side,
        spriteState: t >= 0.08 && t < 0.55 ? state(ctx, 'waving') : undefined,
        expression: t >= 0.06 && t < 0.94 ? 'happy' : undefined,
      };
    },
    pulses: [pulse(0.42, 'heart', 3)],
  },
  'spin-peek': {
    label: '转圈巡视',
    durationMs: 2400,
    weight: 7,
    lookWeight: 1.8,
    pose: (t, ctx) => {
      const lift = Math.sin(Math.PI * t) ** 2;
      const yawRad = smoothstep(t) * TAU * ctx.side;
      if (ctx.hasLookDirections) {
        const elastic = 0.021 * Math.sin(2 * TAU * t) * lift;
        return {
          transform: {
            offsetX: 0,
            offsetY: -0.045 * lift,
            scaleX: 1 + elastic,
            scaleY: 1 - elastic,
            rotation: 0.038 * Math.sin(TAU * t) * lift * ctx.side,
          },
          clipId: 'jumping',
          yawRad,
          lookDirectionIndex:
            t >= 0.08 && t < 0.92
              ? direction(Math.floor(((t - 0.08) * 16) / 0.84) * ctx.side)
              : undefined,
        };
      }
      const first = ctx.side > 0 ? 'running-right' : 'running-left';
      const last = ctx.side > 0 ? 'running-left' : 'running-right';
      return {
        transform: interpolate(t, TURN_POSES, ctx.side),
        clipId: 'idle',
        yawRad,
        spriteState:
          t < 0.08 || t >= 0.93
            ? undefined
            : t < 0.34
              ? state(ctx, first, 'running')
              : t < 0.65
                ? state(ctx, 'jumping')
                : state(ctx, last, 'running'),
      };
    },
    pulses: [pulse(0.5, 'star', 2)],
  },
  daydream: {
    label: '仰望发呆',
    durationMs: 3800,
    weight: 9,
    pose: (t, ctx) => {
      const strength = envelope(t, 0.23, 0.25);
      const transform = {
        ...IDENTITY_TRANSFORM,
        offsetY: (-0.04 + 0.015 * Math.cos(2 * TAU * t)) * strength,
        rotation: 0.05 * Math.sin(TAU * t) * strength * ctx.side,
      };
      if (t < 0.12 || t >= 0.94) return { transform, clipId: 'idle', lookY: -0.45 };
      const expression: PetExpressionId | undefined = t >= 0.42 && t < 0.84 ? 'shy' : undefined;
      return ctx.hasLookDirections
        ? {
            transform,
            clipId: 'waiting',
            lookX: 0.25 * ctx.side,
            lookY: -0.55,
            lookDirectionIndex: direction(
              (t < 0.28 ? -1 : t >= 0.59 && t < 0.78 ? 1 : 0) * ctx.side,
            ),
            expression,
          }
        : {
            transform,
            clipId: 'waiting',
            lookX: 0.25 * ctx.side,
            lookY: -0.55,
            spriteState: state(ctx, 'waiting'),
            expression,
          };
    },
    pulses: [
      pulse(0.25, 'bubble', 2, 0.58),
      pulse(0.48, 'bubble', 1, 0.42),
      pulse(0.68, 'bubble', 2, 0.55),
    ],
  },
  'deep-dance': {
    label: '深海摇摆舞',
    durationMs: 4800,
    weight: 16,
    onlyPets: DEEP_ONLY,
    pose: (t) => {
      const strength = envelope(t, 0.12, 0.16);
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'deep-dance',
        inertiaX: 0.54 * Math.sin(4 * TAU * t) * strength,
        inertiaY: 0.12 * Math.sin(8 * TAU * t) * strength,
        expression: t < 0.48 ? 'happy' : t < 0.84 ? 'excited' : t < 0.96 ? 'wink' : undefined,
      };
    },
    pulses: [
      pulse(0.12, 'note', 2, 0.36, 0.45),
      pulse(0.42, 'sparkle', 3, 0.62, 0.42),
      pulse(0.68, 'note', 2, 0.61, 0.3),
      pulse(0.86, 'heart', 2, 0.43, 0.35),
    ],
  },
  'deep-bubble-blow': {
    label: '吹深海泡泡',
    durationMs: 4200,
    weight: 15,
    onlyPets: DEEP_ONLY,
    pose: (t) => {
      const follow = smoothstep((t - 0.24) / 0.39) * smoothstep((1 - t) / 0.22);
      const pop = Math.max(0, (t - 0.7) / 0.3);
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'deep-bubble-blow',
        lookX: 0.24 * Math.sin(TAU * (t - 0.4)) * follow,
        lookY: -0.65 * follow,
        inertiaY: 0.16 * Math.sin(TAU * pop) * envelope(pop, 0.22, 0.42),
        expression:
          t < 0.19
            ? 'shy'
            : t < 0.53
              ? 'surprised'
              : t < 0.8
                ? 'excited'
                : t < 0.97
                  ? 'happy'
                  : undefined,
      };
    },
    pulses: [
      pulse(0.22, 'bubble', 2, 0.5, 0.38, 'face'),
      pulse(0.35, 'bubble', 2, 0.5, 0.38, 'face'),
      pulse(0.49, 'bubble', 3, 0.5, 0.38, 'face'),
      pulse(0.76, 'sparkle', 3, 0.38, 0.28, 'rightHand'),
    ],
  },
  'deep-think-eureka': {
    label: '深度思考顿悟',
    durationMs: 4600,
    weight: 14,
    onlyPets: DEEP_ONLY,
    pose: (t) => {
      const insight = smoothstep((t - 0.5) / 0.07) * smoothstep((0.73 - t) / 0.13);
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'deep-think-eureka',
        lookY:
          0.24 * envelope(t, 0.18, 0.42) * (1 - smoothstep((t - 0.43) / 0.12)) - 0.34 * insight,
        inertiaY: 0.23 * insight,
        expression:
          t < 0.51
            ? 'confused'
            : t < 0.58
              ? 'surprised'
              : t < 0.76
                ? 'excited'
                : t < 0.96
                  ? 'smug'
                  : undefined,
      };
    },
    pulses: [
      pulse(0.18, 'question', 1, 0.62, 0.36),
      pulse(0.39, 'code', 3, 0.41, 0.34),
      pulse(0.56, 'sparkle', 3, 0.38, 0.26, 'rightHand'),
      pulse(0.56, 'star', 2, 0.61, 0.28),
    ],
  },
  'deep-maid-curtsy': {
    label: '鲸尾女仆礼',
    durationMs: 3800,
    weight: 13,
    onlyPets: DEEP_ONLY,
    pose: (t) => ({
      transform: IDENTITY_TRANSFORM,
      clipId: 'deep-maid-curtsy',
      inertiaX: 0.42 * Math.sin(TAU * (t - 0.45)) * envelope(t, 0.25, 0.22),
      expression: t < 0.59 ? 'happy' : t < 0.79 ? 'wink' : t < 0.97 ? 'shy' : undefined,
    }),
    pulses: [pulse(0.3, 'sparkle', 2, 0.62, 0.63), pulse(0.76, 'heart', 2, 0.43, 0.4)],
  },
  'deep-tail-boogie': {
    label: '鲸尾律动摇',
    durationMs: 4000,
    weight: 15,
    onlyPets: DEEP_ONLY,
    pose: (t) => {
      const strength = envelope(t, 0.14, 0.2);
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'deep-tail-boogie',
        inertiaX: 0.7 * Math.sin(2.75 * TAU * t - 0.65) * strength,
        inertiaY: 0.14 * Math.sin(5.5 * TAU * t - 0.6) * strength,
        expression: t < 0.39 ? 'smug' : t < 0.75 ? 'excited' : t < 0.97 ? 'happy' : undefined,
      };
    },
    pulses: [
      pulse(0.18, 'bubble', 2, 0.63, 0.61),
      pulse(0.48, 'note', 2, 0.37, 0.42),
      pulse(0.76, 'sparkle', 3, 0.57, 0.6),
    ],
  },
  'mio-zephyr-dance': {
    label: '疾风跃动舞',
    durationMs: 4800,
    weight: 16,
    onlyPets: MIO_ONLY,
    pose: (t) => {
      const strength = envelope(t, 0.12, 0.16);
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'mio-zephyr-dance',
        inertiaX: 0.56 * Math.sin(2 * TAU * t - 0.4) * strength,
        inertiaY: 0.16 * Math.sin(4 * TAU * t - 0.4) * strength,
        expression: t < 0.49 ? 'happy' : t < 0.81 ? 'excited' : t < 0.97 ? 'wink' : undefined,
      };
    },
    pulses: [
      pulse(0.15, 'note', 2),
      pulse(0.41, 'sparkle', 3, 0.65, 0.46),
      pulse(0.63, 'star', 3, 0.48, 0.36),
      pulse(0.87, 'heart', 2, 0.42, 0.34),
    ],
  },
  'mio-flute-serenade': {
    label: '送行之笛',
    durationMs: 5000,
    weight: 16,
    onlyPets: MIO_ONLY,
    pose: (t) => ({
      transform: IDENTITY_TRANSFORM,
      clipId: 'mio-flute-serenade',
      inertiaX: 0.24 * Math.sin(3 * TAU * t - 0.5) * envelope(t, 0.24, 0.28),
      expression: t < 0.71 ? 'shy' : t < 0.94 ? 'happy' : undefined,
    }),
    pulses: [
      pulse(0.25, 'note', 2, 0.55, 0.37, 'face'),
      pulse(0.38, 'sparkle', 2, 0.62, 0.36),
      pulse(0.57, 'note', 2, 0.55, 0.37, 'face'),
      pulse(0.77, 'sparkle', 3, 0.58, 0.26),
    ],
  },
  'mio-ring-flourish': {
    label: '双环演武',
    durationMs: 4400,
    weight: 15,
    onlyPets: MIO_ONLY,
    pose: (t) => {
      const dodge = envelope((t - 0.13) / 0.36, 0.35, 0.34);
      const landing = envelope((t - 0.46) / 0.31, 0.37, 0.42);
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'mio-ring-flourish',
        inertiaX: -0.66 * dodge + 0.47 * landing,
        inertiaY: 0.21 * dodge - 0.24 * landing,
        expression:
          t < 0.25
            ? 'confused'
            : t < 0.65
              ? 'excited'
              : t < 0.84
                ? 'smug'
                : t < 0.97
                  ? 'wink'
                  : undefined,
      };
    },
    pulses: [
      pulse(0.19, 'sparkle', 2, 0.4, 0.55, 'rightHand'),
      pulse(0.36, 'star', 3, 0.6, 0.51),
      pulse(0.51, 'sparkle', 3, 0.39, 0.4),
      pulse(0.79, 'star', 2, 0.6, 0.42),
    ],
  },
  'mio-ear-twitch': {
    label: '猫耳雷达',
    durationMs: 4000,
    weight: 14,
    onlyPets: MIO_ONLY,
    pose: (t) => {
      const flick = (t - 0.42) / 0.36;
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'mio-ear-twitch',
        inertiaX:
          0.43 * Math.sin(2 * TAU * flick) * envelope(flick, 0.23, 0.28) +
          0.21 * Math.sin(TAU * t) * envelope(t, 0.18, 0.23),
        expression:
          t < 0.17
            ? 'surprised'
            : t < 0.64
              ? 'confused'
              : t < 0.82
                ? 'shy'
                : t < 0.97
                  ? 'happy'
                  : undefined,
      };
    },
    pulses: [
      pulse(0.14, 'question'),
      pulse(0.59, 'sparkle', 2, 0.62, 0.34),
      pulse(0.84, 'heart', 2, 0.43, 0.39),
    ],
  },
  'mio-diary-jot': {
    label: '写进日记',
    durationMs: 4600,
    weight: 14,
    onlyPets: MIO_ONLY,
    pose: (t) => {
      const settle = envelope(t, 0.24, 0.24);
      return {
        transform: IDENTITY_TRANSFORM,
        clipId: 'mio-diary-jot',
        inertiaX: 0.22 * Math.sin(TAU * t) * settle,
        inertiaY: 0.1 * Math.sin(2 * TAU * t) * settle,
        expression: t < 0.28 ? 'confused' : t < 0.71 ? 'shy' : t < 0.94 ? 'happy' : undefined,
      };
    },
    pulses: [
      pulse(0.18, 'question'),
      pulse(0.42, 'sparkle', 2, 0.44, 0.55, 'rightHand'),
      pulse(0.6, 'note', 2, 0.53, 0.42, 'rightHand'),
      pulse(0.83, 'heart', 2, 0.55, 0.35),
    ],
  },
};

const ACTION_IDS = Object.keys(IDLE_ACTIONS) as IdleActionId[];

export function isIdleActionAvailable(id: string, petId?: string): id is IdleActionId {
  if (!Object.prototype.hasOwnProperty.call(IDLE_ACTIONS, id)) return false;
  const { onlyPets } = IDLE_ACTIONS[id as IdleActionId];
  return onlyPets === undefined || (petId !== undefined && onlyPets.includes(petId));
}

export function availableIdleActions(petId?: string): IdleActionId[] {
  return ACTION_IDS.filter((id) => isIdleActionAvailable(id, petId));
}

export function petExclusiveIdleActions(petId: string): IdleActionId[] {
  return ACTION_IDS.filter((id) => IDLE_ACTIONS[id].onlyPets?.includes(petId));
}

function livingIdle(elapsedMs: number, remainingMs: number): SpriteTransform {
  const strength =
    smoothstep(elapsedMs / BASELINE_FADE_MS) * smoothstep(remainingMs / BASELINE_FADE_MS);
  if (strength === 0) return IDENTITY_TRANSFORM;
  const breath = Math.sin((elapsedMs * TAU) / 3200) * strength;
  return {
    offsetX: 0,
    offsetY: -0.003 * (1 - Math.cos((elapsedMs * TAU) / 4300)) * strength,
    scaleX: 1 - 0.01 * breath,
    scaleY: 1 + 0.014 * breath,
    rotation: 0.018 * Math.sin((elapsedMs * TAU) / 5100) * strength,
  };
}

export class IdleChoreographer {
  private rest?: { startedAt: number; endsAt: number };
  private playing?: {
    id: IdleActionId;
    startedAt: number;
    durationMs: number;
    side: number;
    nextPulse: number;
  };
  private recent: IdleActionId[] = [];

  constructor(private readonly random: () => number = Math.random) {}

  get activeAction(): IdleActionId | undefined {
    return this.playing?.id;
  }

  update(nowMs: number, options: IdleChoreographyOptions): IdleChoreographyFrame {
    if (!options.enabled) {
      if (this.playing || this.rest) this.interrupt();
      return REST_FRAME;
    }

    if (
      this.playing &&
      (nowMs - this.playing.startedAt >= this.playing.durationMs ||
        !isIdleActionAvailable(this.playing.id, options.petId))
    )
      this.interrupt(nowMs);
    if (!this.playing) {
      if (!this.rest) this.startRest(nowMs);
      const rest = this.rest!;
      if (nowMs < rest.endsAt)
        return { transform: livingIdle(nowMs - rest.startedAt, rest.endsAt - nowMs) };
      this.triggerAction(this.chooseAction(options.hasLookDirections, options.petId), nowMs);
    }

    const playing = this.playing!;
    const action = IDLE_ACTIONS[playing.id];
    const t = Math.max(0, (nowMs - playing.startedAt) / playing.durationMs);
    let effect: IdleEffect | undefined;
    let additionalEffects: IdleEffect[] | undefined;
    let pulseTime: number | undefined;
    // 掉帧时只发射最新时点的脉冲，同一时点的粒子一起发射。
    while (playing.nextPulse < action.pulses.length && action.pulses[playing.nextPulse]!.at <= t) {
      const pulse = action.pulses[playing.nextPulse++]!;
      if ((t - pulse.at) * playing.durationMs > 180) continue;
      if (pulseTime === pulse.at) {
        (additionalEffects ??= []).push(pulse.effect);
      } else {
        pulseTime = pulse.at;
        effect = pulse.effect;
        additionalEffects = undefined;
      }
    }
    return {
      ...action.pose(t, { ...options, side: playing.side }),
      effect,
      additionalEffects,
      activeAction: playing.id,
      progress: t,
    };
  }

  triggerAction(actionId: IdleActionId, nowMs: number, options?: { durationMs?: number }): void {
    const nominalDuration = IDLE_ACTIONS[actionId].durationMs;
    const durationMs = options?.durationMs;
    this.rest = undefined;
    this.playing = {
      id: actionId,
      startedAt: nowMs,
      durationMs:
        durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0
          ? durationMs
          : nominalDuration,
      side: this.random() < 0.5 ? 1 : -1,
      nextPulse: 0,
    };
    this.recent.push(actionId);
    if (this.recent.length > RECENT_ACTIONS) this.recent.shift();
  }

  interrupt(nowMs?: number): void {
    this.playing = undefined;
    this.rest = undefined;
    if (nowMs !== undefined) this.startRest(nowMs);
  }

  reset(): void {
    this.interrupt();
    this.recent = [];
  }

  private startRest(nowMs: number): void {
    const draw = this.random();
    const cooldown =
      draw < 0.92
        ? MIN_REST_MS + (MAX_REST_MS - MIN_REST_MS) * (draw / 0.92)
        : MAX_REST_MS + 1400 * ((draw - 0.92) / 0.08);
    this.rest = { startedAt: nowMs, endsAt: nowMs + cooldown };
  }

  private chooseAction(hasLookDirections: boolean, petId?: string): IdleActionId {
    const candidates = availableIdleActions(petId).filter((id) => !this.recent.includes(id));
    const weight = (id: IdleActionId) => {
      const action = IDLE_ACTIONS[id];
      return action.weight * (hasLookDirections ? (action.lookWeight ?? 1) : 1);
    };
    let ticket = this.random() * candidates.reduce((total, id) => total + weight(id), 0);
    for (const id of candidates) {
      ticket -= weight(id);
      if (ticket < 0) return id;
    }
    return candidates[candidates.length - 1]!;
  }
}
