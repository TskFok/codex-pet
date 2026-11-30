import type { EdgePeekState } from '../types';
import type { SpriteTransform } from './idle-actions';

export const EDGE_TRANSITION_MS = 240;
const STARTLE_MS = 420;
const GLANCES = [4, 3, 2, 3, 4, 5, 6, 5];

type Transition = { from: number; to: number; at: number };
type Phase = 'tucked' | 'peeking' | 'preview' | 'curious' | 'urgent';
type Geometry = { dock: number; exposure: number; lift: number; breath: number };
export type EdgePeekPose = Geometry & { phase: Phase; lookDirectionIndex?: number };

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function easeOut(t: number): number {
  return 1 - (1 - clamp01(t)) ** 3;
}

function interpolate(transition: Transition, now: number): number {
  const progress = easeOut((now - transition.at) / EDGE_TRANSITION_MS);
  return transition.from + (transition.to - transition.from) * progress;
}

function retarget(transition: Transition, to: number, now: number): Transition {
  return transition.to === to ? transition : { from: interpolate(transition, now), to, at: now };
}

export class EdgePeek {
  private state: EdgePeekState = { side: null, dragging: false };
  private dock: Transition = { from: 0, to: 0, at: 0 };
  private exposure: Transition = { from: 0, to: 0, at: 0 };
  private peekAt = Infinity;
  private peekUntil = Infinity;
  private hovered = false;
  private urgent = false;
  private startledAt = -Infinity;

  constructor(private readonly random: () => number = Math.random) {}

  get side(): EdgePeekState['side'] { return this.state.side; }

  isActive(now: number): boolean {
    return this.side !== null || interpolate(this.dock, now) !== 0;
  }

  setState(state: EdgePeekState, now: number): void {
    if (this.state.side === state.side && this.state.dragging === state.dragging) return;
    this.state = state;
    this.hovered = false;
    if (state.side) this.startledAt = -Infinity;
    this.dock = retarget(this.dock, state.side === 'left' ? -1 : state.side === 'right' ? 1 : 0, now);
    if (state.side && !state.dragging) this.schedulePeek(now);
    this.updateExposure(now);
  }

  setUrgent(urgent: boolean, now: number): void {
    this.urgent = urgent;
    this.updateExposure(now);
  }

  setHovered(hovered: boolean, now: number): void {
    this.hovered = hovered;
    this.updateExposure(now);
  }

  startle(now: number): void {
    if (this.side && !this.state.dragging) this.startledAt = now;
  }

  sample(now: number): EdgePeekPose | undefined {
    if (this.side && !this.state.dragging && now >= this.peekUntil) this.schedulePeek(now);
    const dock = interpolate(this.dock, now);
    if (!this.side && dock === 0) return undefined;
    const phase = this.updateExposure(now);
    const progress = (now - this.startledAt) / STARTLE_MS;
    const pulse = easeOut(progress / 0.22) * (1 - easeOut((progress - 0.22) / 0.78) ** 2);
    const exposure = interpolate(this.exposure, now);
    const glance = phase === 'peeking'
      ? GLANCES[Math.min(GLANCES.length - 1, Math.floor((now - this.peekAt) / (this.peekUntil - this.peekAt) * GLANCES.length))]
      : phase === 'tucked' ? undefined : 4;
    return {
      phase,
      dock,
      exposure: exposure + (1 - exposure) * 0.45 * pulse,
      lift: pulse,
      breath: phase === 'preview' ? 0 : Math.sin(now / 480),
      lookDirectionIndex: glance === undefined || !this.side ? undefined : this.side === 'left' ? glance : 16 - glance,
    };
  }

  private schedulePeek(now: number): void {
    this.peekAt = now + 3000 + this.random() * 3000;
    this.peekUntil = this.peekAt + 1500 + this.random() * 1300;
  }

  private updateExposure(now: number): Phase {
    // 离开边缘时维持当前探出幅度，只让靠墙位移与倾斜回到初始值。
    if (!this.side) return 'tucked';
    const phase = this.urgent ? 'urgent' : this.state.dragging ? 'preview' : this.hovered ? 'curious'
      : now >= this.peekAt && now < this.peekUntil ? 'peeking' : 'tucked';
    this.exposure = retarget(this.exposure, { tucked: 0, peeking: 0.5, preview: 0.125, curious: 0.75, urgent: 1 }[phase], now);
    return phase;
  }
}

/** 偏移以精灵宽高为单位，旋转以脚下为支点，让头朝屏幕内侧倾。 */
export function edgeTransform(pose: Geometry, canvasWidth: number, spriteWidth: number): SpriteTransform {
  const strength = Math.abs(pose.dock);
  return {
    offsetX: pose.dock * (canvasWidth / (2 * spriteWidth) + 0.125 - 0.48 * pose.exposure),
    offsetY: strength * (0.006 * pose.breath - 0.053 * pose.lift),
    rotation: -pose.dock * (0.14 - 0.06 * pose.exposure),
    scaleX: 1,
    scaleY: 1 + strength * (0.012 * pose.breath + 0.025 * pose.lift),
  };
}

/** 稳定姿态共用缓存，进出边缘的大位移用更多分档，避免热区落在窗口中央。 */
export function edgeMaskReference(pose: EdgePeekPose): { key: string; geometry: Geometry } {
  const dock = Math.round(pose.dock * 16);
  const exposure = Math.round(pose.exposure * 8);
  const lift = Math.round(pose.lift * 2);
  return {
    key: `${dock}:${exposure}:${lift}`,
    geometry: { dock: dock / 16, exposure: exposure / 8, lift: lift / 2, breath: 0 },
  };
}
