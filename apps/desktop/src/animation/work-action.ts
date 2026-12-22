import type { PetExpressionId } from '../types';
import type { InteractionEffect } from './effects';
import { IDENTITY_TRANSFORM, type SpriteTransform } from './idle-actions';

export type WorkPhase = 'enter' | 'typing' | 'sprint' | 'thinking' | 'confirm' | 'exit';
export type WorkLookTarget = 'screen' | 'thought' | 'keyboard' | 'user';
export type WorkEffectAnchor = 'screen' | 'thought' | 'keyboard' | 'head';
export type WorkExitState = 'idle' | 'failed' | 'interrupted' | 'waiting' | 'review' | 'waving';

export interface WorkEffect extends InteractionEffect {
  anchor: WorkEffectAnchor;
}

interface WorkOptions {
  hasLookDirections: boolean;
  availableStates: ReadonlySet<string>;
}

interface WorkPulse {
  at: number;
  effect: WorkEffect;
}

export interface WorkFrame {
  phase: WorkPhase;
  phaseMs: number;
  spriteMs: number;
  elapsedMs: number;
  cycle: number;
  entrance: number;
  transform: SpriteTransform;
  spriteState?: string;
  lookDirectionIndex?: number;
  lookTarget: WorkLookTarget;
  expression?: PetExpressionId;
  expressionWeight?: number;
  scroll: number;
  keyIndex: number;
  keyGlow: number;
  completion: number;
  effects: readonly WorkEffect[];
  exitState?: WorkExitState;
}

export const WORK_ENTER_MS = 450;
export const WORK_TYPING_MS = 3400;
export const WORK_SPRINT_MS = 2200;
export const WORK_THINKING_MS = 2400;
export const WORK_CONFIRM_MS = 1100;
export const WORK_EXIT_MS = 380;

const SPRINT_AT = WORK_TYPING_MS;
const THINKING_AT = SPRINT_AT + WORK_SPRINT_MS;
const CONFIRM_AT = THINKING_AT + WORK_THINKING_MS;
export const WORK_CYCLE_MS = CONFIRM_AT + WORK_CONFIRM_MS;

const PULSE_GRACE_MS = 180;
const SCREEN_GLANCES = [11, 12, 11, 10];
const TYPING_LOOK_SEQUENCE: readonly WorkLookTarget[] = ['screen', 'screen', 'keyboard', 'screen'];

// 语义化 3D 发射锚点 + 贴近 3D 下半舞台的兜底坐标
const PULSES: readonly WorkPulse[] = [
  {
    at: 820,
    effect: { anchor: 'keyboard', kind: 'sparkle', x: 0.52, y: 0.81, count: 1, bounce: 0 },
  },
  {
    at: SPRINT_AT + 380,
    effect: { anchor: 'screen', kind: 'code', x: 0.27, y: 0.69, count: 2, bounce: 0 },
  },
  {
    at: SPRINT_AT + 960,
    effect: { anchor: 'head', kind: 'sweat', x: 0.69, y: 0.66, count: 1, bounce: 0 },
  },
  {
    at: THINKING_AT + 480,
    effect: { anchor: 'thought', kind: 'bubble', x: 0.29, y: 0.61, count: 1, bounce: 0 },
  },
  {
    at: THINKING_AT + 1940,
    effect: { anchor: 'thought', kind: 'sparkle', x: 0.3, y: 0.61, count: 1, bounce: 0 },
  },
  {
    at: CONFIRM_AT + 160,
    effect: { anchor: 'keyboard', kind: 'sparkle', x: 0.52, y: 0.8, count: 2, bounce: 0 },
  },
  {
    at: CONFIRM_AT + 320,
    effect: { anchor: 'screen', kind: 'code', x: 0.27, y: 0.69, count: 1, bounce: 0 },
  },
];

const NO_EFFECTS: readonly WorkEffect[] = [];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

export class WorkChoreographer {
  private startedAt?: number;
  private lastElapsed = -1;
  private lastCycleElapsed = -1;
  private lastScroll = 0;
  private lastEntrance = 0;
  private lastCycle = 0;
  private exitStartedAt?: number;
  private exitFromEntrance = 0;
  private exitState?: WorkExitState;

  get isExiting(): boolean {
    return this.exitStartedAt !== undefined;
  }

  get isActive(): boolean {
    return this.startedAt !== undefined || this.exitStartedAt !== undefined;
  }

  start(nowMs: number): void {
    this.startedAt = nowMs;
    this.lastElapsed = -1;
    this.lastCycleElapsed = -1;
    this.lastScroll = 0;
    this.lastEntrance = 0;
    this.lastCycle = 0;
    this.exitStartedAt = undefined;
    this.exitFromEntrance = 0;
    this.exitState = undefined;
  }

  /** 启动优雅收工过渡（work-exit），让全息工位折叠淡出、角色从高脚凳平稳起身。 */
  beginExit(nowMs: number, state: WorkExitState = 'idle'): boolean {
    this.exitState = state;
    if (this.exitStartedAt !== undefined) return true;
    if (this.startedAt === undefined || this.lastEntrance <= 0.01) {
      this.reset();
      return false;
    }
    this.exitStartedAt = nowMs;
    this.exitFromEntrance = this.lastEntrance;
    this.startedAt = undefined;
    return true;
  }

  reset(): void {
    this.startedAt = undefined;
    this.lastElapsed = -1;
    this.lastCycleElapsed = -1;
    this.lastScroll = 0;
    this.lastEntrance = 0;
    this.lastCycle = 0;
    this.exitStartedAt = undefined;
    this.exitFromEntrance = 0;
    this.exitState = undefined;
  }

  /** 采样收工阶段帧；收工播完后自动清理并返回 undefined。 */
  sampleExit(nowMs: number): WorkFrame | undefined {
    if (this.exitStartedAt === undefined) return undefined;
    const phaseMs = Math.max(0, nowMs - this.exitStartedAt);
    if (phaseMs >= WORK_EXIT_MS) {
      this.reset();
      return undefined;
    }
    const progress = smoothstep(phaseMs / WORK_EXIT_MS);
    const entrance = this.exitFromEntrance * (1 - progress);
    const expression =
      this.exitState === 'failed'
        ? 'sad'
        : this.exitState === 'interrupted'
          ? 'surprised'
          : this.exitState === 'waiting' || this.exitState === 'review'
            ? 'confused'
            : 'happy';
    this.lastEntrance = entrance;
    return {
      phase: 'exit',
      phaseMs,
      spriteMs: phaseMs,
      elapsedMs: Math.max(0, this.lastElapsed) + phaseMs,
      cycle: this.lastCycle,
      entrance,
      transform: { ...IDENTITY_TRANSFORM },
      lookTarget: 'user',
      expression: entrance > 0.15 ? expression : undefined,
      expressionWeight: entrance * 0.5,
      scroll: this.lastScroll,
      keyIndex: -1,
      keyGlow: 0,
      completion: 0,
      effects: NO_EFFECTS,
      exitState: this.exitState,
    };
  }

  update(nowMs: number, options: WorkOptions): WorkFrame {
    this.exitStartedAt = undefined;
    this.startedAt ??= nowMs;
    const elapsedMs = Math.max(this.lastElapsed, nowMs - this.startedAt, 0);
    const transform = { ...IDENTITY_TRANSFORM };
    const spriteState = ['idle', 'waiting', 'review', 'running'].find((state) =>
      options.availableStates.has(state),
    );

    // 阶段 1：work-enter（0 ~ 450ms），轻跃落座并展开全息屏与悬浮键带
    if (elapsedMs < WORK_ENTER_MS) {
      const t = clamp01(elapsedMs / WORK_ENTER_MS);
      const entrance = 1 - (1 - t) ** 3;
      this.lastElapsed = elapsedMs;
      this.lastEntrance = entrance;
      return {
        phase: 'enter',
        phaseMs: elapsedMs,
        spriteMs: elapsedMs,
        elapsedMs,
        cycle: 0,
        entrance,
        transform,
        spriteState,
        lookDirectionIndex: options.hasLookDirections ? 11 : undefined,
        lookTarget: elapsedMs < 200 ? 'user' : 'screen',
        expression: 'happy',
        expressionWeight: 0.55 * entrance,
        scroll: 0,
        keyIndex: -1,
        keyGlow: 0,
        completion: 0,
        effects: NO_EFFECTS,
      };
    }

    // 阶段 2~5 循环：typing -> sprint -> thinking -> confirm
    const workMs = elapsedMs - WORK_ENTER_MS;
    const cycle = Math.floor(workMs / WORK_CYCLE_MS);
    const time = workMs % WORK_CYCLE_MS;
    const phase: WorkPhase =
      time < SPRINT_AT
        ? 'typing'
        : time < THINKING_AT
          ? 'sprint'
          : time < CONFIRM_AT
            ? 'thinking'
            : 'confirm';
    const phaseMs =
      time -
      (phase === 'typing'
        ? 0
        : phase === 'sprint'
          ? SPRINT_AT
          : phase === 'thinking'
            ? THINKING_AT
            : CONFIRM_AT);
    const sprint = phase === 'sprint';
    const typing = phase === 'typing' || sprint;
    const entrance = 1;
    const scroll =
      cycle * (WORK_TYPING_MS * 0.009 + WORK_SPRINT_MS * 0.025) +
      Math.min(time, WORK_TYPING_MS) * 0.009 +
      Math.min(WORK_SPRINT_MS, Math.max(0, time - SPRINT_AT)) * 0.025;

    const spriteMs = phaseMs;
    let keyIndex = -1;
    let keyGlow = 0;
    let completion = 0;
    let lookDirectionIndex: number | undefined;
    let lookTarget: WorkLookTarget;
    let expression: PetExpressionId | undefined;
    let expressionWeight: number | undefined;
    let resolvedSpriteState = spriteState;

    if (typing) {
      const rhythm = phaseMs / (sprint ? 108 : 196) + 0.14 * Math.sin(workMs / 240);
      const beat = Math.max(0, rhythm);
      const stroke = 1 - smoothstep((beat % 1) / 0.76);
      const sway = Math.sin(beat * Math.PI);
      const phaseDuration = sprint ? WORK_SPRINT_MS : WORK_TYPING_MS;
      const strength = smoothstep(phaseMs / 130) * smoothstep((phaseDuration - phaseMs) / 160);
      if (strength > 0) {
        const breath = Math.sin(workMs / 355);
        transform.offsetX = strength * (-0.012 + sway * (sprint ? 0.01 : 0.006));
        transform.offsetY = strength * (sprint ? -0.014 * stroke : 0.008 * stroke);
        transform.rotation = strength * (-0.024 + sway * (sprint ? 0.016 : 0.01));
        transform.scaleX += strength * (stroke * 0.012 + breath * 0.005);
        transform.scaleY -= strength * ((sprint ? 0.015 : 0.02) + stroke * 0.014 + breath * 0.007);
      }
      keyIndex = (Math.floor(beat) * 7 + cycle * 3) % 24;
      keyGlow = stroke * strength;
      if (sprint) {
        lookTarget = phaseMs > 800 && phaseMs < 1180 ? 'keyboard' : 'screen';
        if (phaseMs < 1320) {
          expression = 'confused';
          expressionWeight = 0.72;
        } else {
          expression = 'excited';
          expressionWeight = 0.45;
        }
      } else {
        lookTarget = TYPING_LOOK_SEQUENCE[Math.floor(phaseMs / 650) % TYPING_LOOK_SEQUENCE.length]!;
      }
      if (options.hasLookDirections) {
        lookDirectionIndex =
          SCREEN_GLANCES[Math.floor(phaseMs / (sprint ? 300 : 440)) % SCREEN_GLANCES.length];
      }
    } else if (phase === 'thinking') {
      const strength = smoothstep(phaseMs / 250) * smoothstep((WORK_THINKING_MS - phaseMs) / 220);
      transform.rotation = strength * (0.032 - 0.012 * Math.sin(phaseMs / 290));
      transform.offsetX = strength * 0.01;
      transform.offsetY = -strength * 0.008;
      transform.scaleY += strength * 0.016;
      const review = options.availableStates.has('review');
      if (review) resolvedSpriteState = 'review';

      // 前 80% 专注看 R1 思维链副卡认真抿嘴，后 20% 灵光一现眼神一亮转回主屏
      if (phaseMs < 1920) {
        lookTarget = 'thought';
        expression = 'confused';
        expressionWeight = 0.88;
      } else {
        lookTarget = 'screen';
        expression = 'surprised';
        expressionWeight = 0.45;
      }
      if (options.hasLookDirections) {
        lookDirectionIndex = phaseMs < 1920 ? 13 : 12;
      }
    } else {
      const nod = Math.sin(Math.PI * clamp01(phaseMs / 240));
      const hop = Math.sin(Math.PI * clamp01((phaseMs - 200) / 560));
      transform.rotation = -0.03 * nod + 0.014 * hop;
      transform.offsetY = 0.007 * nod - 0.012 * hop;
      transform.scaleX += 0.022 * nod - 0.01 * hop;
      transform.scaleY += 0.01 * hop - 0.024 * nod;
      keyIndex = 23;
      keyGlow = smoothstep(phaseMs / 85) * (1 - smoothstep((phaseMs - 200) / 300));
      completion = smoothstep((phaseMs - 90) / 130) * (1 - smoothstep((phaseMs - 540) / 520));
      if (phaseMs < 260) {
        lookTarget = 'keyboard';
      } else if (phaseMs < 880) {
        lookTarget = 'user';
      } else {
        lookTarget = 'screen';
      }
      if (phaseMs >= 140) {
        if (phaseMs >= 840 && cycle % 2 === 0) {
          expression = 'wink';
          expressionWeight = 0.95;
        } else {
          expression = cycle % 2 === 0 ? 'smug' : 'excited';
          expressionWeight = 0.92;
        }
      }
      if (options.hasLookDirections) {
        lookDirectionIndex = 11;
      } else if (phaseMs < 215 && options.availableStates.has('running')) {
        resolvedSpriteState = 'running';
      }
    }

    // 仅触发处于当前节拍窗口内的粒子，跳过卡顿期间的过期脉冲
    let effects: WorkEffect[] | undefined;
    for (const pulse of PULSES) {
      const at = cycle * WORK_CYCLE_MS + pulse.at;
      if (at > this.lastCycleElapsed && at <= workMs && workMs - at <= PULSE_GRACE_MS) {
        (effects ??= []).push(pulse.effect);
      }
    }
    this.lastElapsed = elapsedMs;
    this.lastCycleElapsed = workMs;
    this.lastScroll = scroll;
    this.lastEntrance = entrance;
    this.lastCycle = cycle;

    return {
      phase,
      phaseMs,
      spriteMs,
      elapsedMs,
      cycle,
      entrance,
      transform,
      spriteState: resolvedSpriteState,
      lookDirectionIndex,
      lookTarget,
      expression,
      expressionWeight,
      scroll,
      keyIndex,
      keyGlow,
      completion,
      effects: effects ?? NO_EFFECTS,
    };
  }
}
