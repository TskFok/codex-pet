import type { PetExpressionId } from '../types';
import type { InteractionEffect } from './effects';
import { IDENTITY_TRANSFORM, type SpriteTransform } from './idle-actions';

type WorkPhase = 'typing' | 'sprint' | 'thinking' | 'confirm';

interface WorkOptions {
  hasLookDirections: boolean;
  availableStates: ReadonlySet<string>;
}

interface WorkPulse {
  at: number;
  effect: InteractionEffect;
}

export interface WorkFrame {
  phase: WorkPhase;
  phaseMs: number;
  spriteMs: number;
  elapsedMs: number;
  entrance: number;
  transform: SpriteTransform;
  spriteState?: string;
  lookDirectionIndex?: number;
  expression?: PetExpressionId;
  scroll: number;
  keyIndex: number;
  keyGlow: number;
  completion: number;
  effects: readonly InteractionEffect[];
}

const TYPING_MS = 3200;
const SPRINT_MS = 2000;
const THINKING_MS = 1800;
const CONFIRM_MS = 900;
const SPRINT_AT = TYPING_MS;
const THINKING_AT = SPRINT_AT + SPRINT_MS;
const CONFIRM_AT = THINKING_AT + THINKING_MS;
const CYCLE_MS = CONFIRM_AT + CONFIRM_MS;
const ENTRANCE_MS = 220;
const REVIEW_AT = 560;
const REVIEW_END = 1160;
const PULSE_GRACE_MS = 180;
// 247.5°、270°、225°依次对应左侧屏幕、平视和左下键盘。
const SCREEN_GLANCES = [11, 12, 11, 10];

// 发射点以舞台宽高归一化。
const PULSES: readonly WorkPulse[] = [
  { at: 460, effect: { kind: 'sparkle', x: 0.416, y: 0.36, count: 1, bounce: 0 } },
  { at: SPRINT_AT + 410, effect: { kind: 'code', x: 0.30, y: 0.235, count: 2, bounce: 0 } },
  { at: SPRINT_AT + 790, effect: { kind: 'sweat', x: 0.906, y: 0.43, count: 1, bounce: 0 } },
  { at: CONFIRM_AT + 135, effect: { kind: 'sparkle', x: 0.416, y: 0.40, count: 2, bounce: 0 } },
  { at: CONFIRM_AT + 255, effect: { kind: 'code', x: 0.32, y: 0.30, count: 1, bounce: 0 } },
];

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

  start(nowMs: number): void {
    this.startedAt = nowMs;
    this.lastElapsed = -1;
  }

  reset(): void {
    this.startedAt = undefined;
    this.lastElapsed = -1;
  }

  update(nowMs: number, options: WorkOptions): WorkFrame {
    this.startedAt ??= nowMs;
    const elapsedMs = Math.max(this.lastElapsed, nowMs - this.startedAt, 0);
    const cycle = Math.floor(elapsedMs / CYCLE_MS);
    const time = elapsedMs % CYCLE_MS;
    const phase = time < SPRINT_AT ? 'typing' : time < THINKING_AT ? 'sprint' : time < CONFIRM_AT ? 'thinking' : 'confirm';
    const phaseMs = time - (phase === 'typing' ? 0 : phase === 'sprint' ? SPRINT_AT : phase === 'thinking' ? THINKING_AT : CONFIRM_AT);
    const sprint = phase === 'sprint';
    const typing = phase === 'typing' || sprint;
    const entrance = 1 - (1 - clamp01(elapsedMs / ENTRANCE_MS)) ** 3;
    const scroll = cycle * (TYPING_MS * 0.009 + SPRINT_MS * 0.025)
      + Math.min(time, TYPING_MS) * 0.009 + Math.min(SPRINT_MS, Math.max(0, time - SPRINT_AT)) * 0.025;
    const transform = { ...IDENTITY_TRANSFORM };
    let spriteMs = phaseMs;
    let keyIndex = -1;
    let keyGlow = 0;
    let completion = 0;
    let lookDirectionIndex: number | undefined;
    let expression: PetExpressionId | undefined;
    let spriteState = ['idle', 'waiting', 'review', 'running'].find((state) => options.availableStates.has(state));

    if (typing) {
      // 疏密变化和交替重拍共用同一节拍，让身体、按键和敲击线彼此同步。
      const rhythm = phaseMs / (sprint ? 112 : 194) + 0.16 * Math.sin(elapsedMs / 240);
      const beat = Math.max(0, rhythm);
      const stroke = 1 - smoothstep((beat % 1) / 0.76);
      const sway = Math.sin(beat * Math.PI);
      const strength = smoothstep(phaseMs / 130) * smoothstep(((sprint ? SPRINT_MS : TYPING_MS) - phaseMs) / 160);
      if (strength > 0) {
        const breath = Math.sin(elapsedMs / 355);
        transform.offsetX = strength * (-0.012 + sway * (sprint ? 0.01 : 0.006));
        transform.offsetY = strength * (sprint ? -0.015 * stroke : 0.009 * stroke);
        transform.rotation = strength * (-0.028 + sway * (sprint ? 0.019 : 0.012));
        transform.scaleX += strength * (stroke * 0.012 + breath * 0.005);
        transform.scaleY -= strength * ((sprint ? 0.016 : 0.022) + stroke * 0.016 + breath * 0.007);
      }
      keyIndex = (Math.floor(beat) * 7 + cycle * 3) % 12;
      keyGlow = stroke * strength;
      if (options.hasLookDirections) {
        lookDirectionIndex = SCREEN_GLANCES[Math.floor(phaseMs / (sprint ? 300 : 440)) % SCREEN_GLANCES.length];
      }
    } else if (phase === 'thinking') {
      const strength = smoothstep(phaseMs / 250) * smoothstep((THINKING_MS - phaseMs) / 220);
      transform.rotation = strength * (0.036 - 0.014 * Math.sin(phaseMs / 290));
      transform.offsetX = strength * 0.012;
      transform.offsetY = -strength * 0.009;
      transform.scaleY += strength * 0.018;
      const review = options.availableStates.has('review');
      if (review) spriteState = 'review';
      // 进入审视动作前后各扫一遍屏幕。
      if (options.hasLookDirections) {
        if (!review || phaseMs < REVIEW_AT) {
          lookDirectionIndex = Math.floor(phaseMs / 300) % 2 === 0 ? 12 : 13;
        } else if (phaseMs < REVIEW_END) {
          spriteMs -= REVIEW_AT;
          expression = 'confused';
        } else {
          lookDirectionIndex = phaseMs < 1460 ? 13 : 12;
        }
      } else if (phaseMs >= REVIEW_AT && phaseMs < REVIEW_END) {
        expression = 'confused';
      }
    } else {
      const nod = Math.sin(Math.PI * clamp01(phaseMs / 200));
      const hop = Math.sin(Math.PI * clamp01((phaseMs - 100) / 440));
      transform.rotation = -0.035 * nod + 0.015 * hop;
      transform.offsetY = 0.008 * nod - 0.014 * hop;
      transform.scaleX += 0.026 * nod - 0.013 * hop;
      transform.scaleY += 0.012 * hop - 0.029 * nod;
      keyIndex = 11;
      keyGlow = smoothstep(phaseMs / 85) * (1 - smoothstep((phaseMs - 175) / 310));
      completion = smoothstep((phaseMs - 75) / 115) * (1 - smoothstep((phaseMs - 390) / 490));
      if (phaseMs >= 60) expression = 'excited';
      if (options.hasLookDirections) lookDirectionIndex = 11;
      else if (phaseMs < 215 && options.availableStates.has('running')) spriteState = 'running';
    }

    // 卡顿后只补播仍贴近当前节拍的粒子，跨周期时也不会累积历史发射。
    let effects: InteractionEffect[] | undefined;
    for (const pulse of PULSES) {
      const at = cycle * CYCLE_MS + pulse.at;
      if (at > this.lastElapsed && at <= elapsedMs && elapsedMs - at <= PULSE_GRACE_MS) {
        (effects ??= []).push(pulse.effect);
      }
    }
    this.lastElapsed = elapsedMs;
    return {
      phase, phaseMs, spriteMs, elapsedMs, entrance, transform, spriteState, lookDirectionIndex, expression,
      scroll, keyIndex, keyGlow, completion, effects: effects ?? NO_EFFECTS,
    };
  }
}

const NO_EFFECTS: readonly InteractionEffect[] = [];
