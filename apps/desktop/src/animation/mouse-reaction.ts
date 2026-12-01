import type { PetExpressionId, PetPointerEvent, PetSoundCue } from '../types';
import type { PetHitZone } from '../components/pet-interactions';
import type { InteractionEffect } from './effects';
import { segmentAlphaHit, type AlphaMask } from './hit-mask';
import { composeTransforms, IDENTITY_TRANSFORM, type SpriteTransform } from './idle-actions';

const SECTOR = 360 / 16;
const HYSTERESIS = 6;
const ATTENTION_RANGE = 560;
const ATTENTION_MS = 2050;
const TURN_MS = 120;
const RETURN_MS = 320;
const HEAD_REVERSAL_DISTANCE = 9;
const HEAD_STROKE_MS = 240;
const HEAD_RUB_MS = 950;

type Vector = { x: number; y: number };
type Aim = { from: Vector; to: Vector; startedAt: number; expiresAt: number };
type Gesture = 'enter' | 'rub' | 'swipe' | 'outside-click' | 'pet-click' | 'feet' | 'side';
type Pulse = { gesture: Gesture; startedAt: number; duration: number; direction: Vector };
type Feedback = {
  effect?: InteractionEffect;
  sound?: PetSoundCue;
  expression?: PetExpressionId;
  expressionDurationMs?: number;
};
type PointerFrame = { active: boolean; transform: SpriteTransform; lookDirectionIndex?: number };
type Cooldown = 'enter' | 'rub' | 'swipe' | 'outside-click' | 'sound';

const CENTER: Vector = { x: 0, y: 0 };
const REST: PointerFrame = { active: false, transform: IDENTITY_TRANSFORM };

export function lookDirection(dx: number, dy: number, previous?: number): number | undefined {
  if (dx === 0 && dy === 0) return undefined;
  const degrees = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
  if (previous !== undefined) {
    const fromCenter = (degrees - previous * SECTOR + 540) % 360 - 180;
    if (Math.abs(fromCenter) <= SECTOR / 2 + HYSTERESIS) return previous;
  }
  return Math.round(degrees / SECTOR) % 16;
}

function smooth(t: number): number {
  const u = Math.max(0, Math.min(t, 1));
  return u * u * (3 - 2 * u);
}

function direction(dx: number, dy: number, minLength: number): Vector {
  const length = Math.max(minLength, Math.hypot(dx, dy));
  return { x: dx / length, y: dy / length };
}

function aimStrength(aim: Aim, now: number): number {
  return smooth((aim.expiresAt + RETURN_MS - now) / RETURN_MS);
}

function aimAt(aim: Aim, now: number): Vector {
  const blend = smooth((now - aim.startedAt) / TURN_MS);
  const strength = aimStrength(aim, now);
  return {
    x: (aim.from.x + (aim.to.x - aim.from.x) * blend) * strength,
    y: (aim.from.y + (aim.to.y - aim.from.y) * blend) * strength,
  };
}

function pulsePose(pulse: Pulse | undefined, now: number): SpriteTransform {
  if (!pulse) return IDENTITY_TRANSFORM;
  const t = Math.max(0, (now - pulse.startedAt) / pulse.duration);
  const amplitude = smooth(t / 0.24) * smooth((1 - t) / 0.76);
  const x = pulse.direction.x;
  const y = pulse.direction.y;
  const pose = (offsetX: number, offsetY: number, rotation: number, stretch: number): SpriteTransform => ({
    offsetX: offsetX * amplitude,
    offsetY: offsetY * amplitude,
    rotation: rotation * amplitude,
    scaleX: 1 - stretch * amplitude * 0.5,
    scaleY: 1 + stretch * amplitude,
  });
  switch (pulse.gesture) {
    case 'enter': return pose(0.009 * x, -0.022, 0.025 * x, 0.036);
    case 'rub': return pose(0.018 * Math.sin(t * 5 * Math.PI), -0.022, 0.10 * Math.sin(t * 5 * Math.PI), 0.026);
    case 'swipe': {
      const recoil = Math.cos(t * 4);
      return pose(0.077 * x * recoil, -0.019 + 0.025 * y * recoil, 0.17 * x * recoil, 0.03);
    }
    case 'outside-click': return pose(0.037 * x, -0.043 + 0.012 * y, 0.095 * x, 0.06);
    case 'pet-click': return pose(0.018 * x, -0.012, 0.039 * x, 0.021);
    case 'feet': return pose(0, -0.042, 0.046 * Math.sin(t * 7 * Math.PI), 0.039);
    case 'side': return pose(0.029 * x, -0.009, 0.075 * x, 0.013);
  }
}

export class MouseReaction {
  private aim?: Aim;
  private lookIndex?: number;
  private gesture?: Pulse;
  private zonePulse?: Pulse;
  private last?: { event: PetPointerEvent; zone?: PetHitZone };
  private lastMovedAt = -Infinity;
  private rub?: { direction: number; anchor: number; extreme: number; reversals: number; startedAt: number };
  private rubCount = 0;
  private cooldowns: Partial<Record<Cooldown, number>> = {};

  handlePointer(event: PetPointerEvent, zone: PetHitZone | undefined, now: number, mask?: AlphaMask): Feedback | undefined {
    if (event.hoveringBubble || !event.hoveringPet || event.pressed) zone = undefined;
    const previous = this.last;
    this.last = { event, zone };
    const mx = event.dx - (previous?.event.dx ?? event.dx);
    const my = event.dy - (previous?.event.dy ?? event.dy);
    const distance = Math.hypot(mx, my);
    const moved = previous === undefined || distance >= 0.75;
    const elapsed = now - this.lastMovedAt;
    if (moved) this.lastMovedAt = now;

    const range = Math.hypot(event.dx, event.dy);
    if (event.click && !event.hoveringPet && !event.hoveringBubble) {
      this.rub = undefined;
      this.startAim(event.dx, event.dy, now, 680);
      this.gesture = { gesture: 'outside-click', startedAt: now, duration: 410, direction: direction(event.dx, event.dy, 75) };
      if (range <= 260 && this.cooled('outside-click', now, 1300)) {
        return {
          effect: { kind: 'question', x: 0.5 + 0.16 * Math.sign(event.dx), y: 0.66, count: 1, bounce: 0 },
          expression: 'confused',
          expressionDurationMs: 1300,
        };
      }
      return;
    }

    if (moved && !event.pressed) {
      if (range <= ATTENTION_RANGE) this.startAim(event.dx, event.dy, now, ATTENTION_MS);
      else if (this.aim && now < this.aim.expiresAt) {
        const current = aimAt(this.aim, now);
        this.aim = { from: current, to: current, startedAt: now, expiresAt: now };
      }
    }

    if (zone !== 'head' || previous?.zone !== 'head' || elapsed > HEAD_STROKE_MS) this.rub = undefined;
    if (!moved || event.hoveringBubble || event.pressed || previous?.event.pressed) return;

    if (zone === 'head' && previous?.zone === 'head' && elapsed <= HEAD_STROKE_MS && this.stroke(previous.event.dx, event.dx, now)) {
      if (this.cooled('rub', now, 1100)) {
        this.gesture = { gesture: 'rub', startedAt: now, duration: 560, direction: CENTER };
        const expression: PetExpressionId = this.rubCount++ % 2 === 0 ? 'shy' : 'happy';
        return {
          effect: { kind: 'heart', x: event.x, y: event.y, count: 3, bounce: 0 },
          expression,
          expressionDurationMs: 1600,
          ...(this.cooled('sound', now, 7500) ? { sound: 'pet_head' } : {}),
        };
      }
    }

    const wasOverPet = previous?.event.hoveringPet && !previous.event.hoveringBubble;
    const overPet = event.hoveringPet;
    if (previous && !previous.event.hoveringBubble && elapsed <= 160 && distance >= Math.max(36, elapsed * 0.85)) {
      const hit = overPet ? event : wasOverPet ? previous.event : mask && segmentAlphaHit(mask, previous.event, event);
      if (hit) {
        if (!this.cooled('swipe', now, 680)) return;
        this.gesture = { gesture: 'swipe', startedAt: now, duration: 360, direction: direction(mx, my, 1) };
        return {
          effect: { kind: 'note', x: hit.x, y: hit.y, count: 2, bounce: 0 },
          expression: 'surprised',
          expressionDurationMs: 1100,
        };
      }
    }

    if (zone !== previous?.zone) {
      if (zone === 'feet') this.zonePulse = { gesture: 'feet', startedAt: now, duration: 280, direction: CENTER };
      if (zone === 'body-left' || zone === 'body-right') {
        this.zonePulse = { gesture: 'side', startedAt: now, duration: 300, direction: { x: zone === 'body-left' ? 1 : -1, y: 0 } };
      }
    }
    if (overPet && !wasOverPet && this.cooled('enter', now, 900)) {
      this.gesture = { gesture: 'enter', startedAt: now, duration: 290, direction: direction(event.dx, event.dy, 88) };
      return {
        effect: { kind: 'sparkle', x: event.x, y: Math.min(event.y, 0.76), count: 2, bounce: 0 },
        expression: 'happy',
        expressionDurationMs: 1000,
      };
    }
  }

  petClick(dx: number, dy: number, now: number): void {
    this.rub = undefined;
    this.startAim(dx, dy, now, 480);
    this.gesture = { gesture: 'pet-click', startedAt: now, duration: 280, direction: direction(dx, dy, 55) };
  }

  sample(now: number, hasLookDirections: boolean): PointerFrame {
    if (this.aim && now >= this.aim.expiresAt + RETURN_MS) {
      this.aim = undefined;
      this.lookIndex = undefined;
    }
    if (this.gesture && now >= this.gesture.startedAt + this.gesture.duration) this.gesture = undefined;
    if (this.zonePulse && now >= this.zonePulse.startedAt + this.zonePulse.duration) this.zonePulse = undefined;
    if (!this.aim && !this.gesture && !this.zonePulse) return REST;

    const aim = this.aim ? aimAt(this.aim, now) : CENTER;
    const x = aim.x;
    const y = aim.y;
    const lean = hasLookDirections ? 0.48 : 1;
    const transform = composeTransforms(
      { offsetX: 0.058 * x * lean, offsetY: 0.032 * y * lean, rotation: 0.13 * x * lean,
        scaleX: 1 + 0.019 * y * lean, scaleY: 1 - 0.058 * y * lean },
      composeTransforms(pulsePose(this.gesture, now), pulsePose(this.zonePulse, now)),
    );
    const lookDirectionIndex = hasLookDirections && this.aim && aimStrength(this.aim, now) > 0.32 ? this.lookIndex : undefined;
    return { active: true, transform, lookDirectionIndex };
  }

  clear(): void {
    this.aim = undefined;
    this.lookIndex = undefined;
    this.gesture = undefined;
    this.zonePulse = undefined;
    this.last = undefined;
    this.rub = undefined;
    this.lastMovedAt = -Infinity;
  }

  reset(): void {
    this.clear();
    this.cooldowns = {};
  }

  private startAim(dx: number, dy: number, now: number, hold: number): void {
    const active = this.aim && now < this.aim.expiresAt + RETURN_MS ? this.aim : undefined;
    this.aim = { from: active ? aimAt(active, now) : CENTER, to: direction(dx, dy, 88), startedAt: now, expiresAt: now + hold };
    this.lookIndex = Math.hypot(dx, dy) >= 3 ? lookDirection(dx, dy, active ? this.lookIndex : undefined) : undefined;
  }

  private stroke(from: number, to: number, now: number): boolean {
    if (from === to) return false;
    const rub = this.rub;
    if (!rub || now - rub.startedAt > HEAD_RUB_MS) {
      this.rub = { direction: Math.sign(to - from), anchor: from, extreme: to, reversals: 0, startedAt: now };
      return false;
    }
    const backtrack = (rub.extreme - to) * rub.direction;
    if (backtrack <= 0) {
      rub.extreme = to;
      return false;
    }
    if (backtrack < HEAD_REVERSAL_DISTANCE) return false;
    rub.reversals = Math.abs(rub.extreme - rub.anchor) >= HEAD_REVERSAL_DISTANCE ? rub.reversals + 1 : 0;
    rub.direction = -rub.direction;
    rub.anchor = rub.extreme;
    rub.extreme = to;
    if (rub.reversals < 2) return false;
    this.rub = undefined;
    return true;
  }

  private cooled(kind: Cooldown, now: number, wait: number): boolean {
    if (now - (this.cooldowns[kind] ?? -Infinity) < wait) return false;
    this.cooldowns[kind] = now;
    return true;
  }
}
