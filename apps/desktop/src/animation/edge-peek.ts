import type { EdgePeekState, PetExpressionId } from '../types';
import type { SpriteTransform } from './idle-actions';

export const EDGE_TRANSITION_MS = 240;
type UrgentReminder = 'attention' | 'failed' | 'interrupted';
export type EdgePeekUrgency = boolean | UrgentReminder;
export const EDGE_DUCK_IN_MS = 420;
export const EDGE_RECOIL_MS = 380;
export const EDGE_RECOIL_FAST_MS = 145;
export const EDGE_RECOIL_COOLDOWN_MS = 2200;
export const EDGE_TEASE_DELAY_MS = 900;
export const EDGE_CAUGHT_STARTLE_MS = 760;
export const EDGE_CAUGHT_SURRENDER_MS = 2400;
export const EDGE_CAUGHT_WINDOW_MS = 5500;

const RECON_SHY_MS = 1100;
const RECON_SMUG_MIN_MS = 1400;
const RECON_SMUG_SPAN_MS = 900;
const RECOIL_DIST_PX = 155;
const RECOIL_TOWARD_SPEED = 240;
const RECOIL_HOVER_SPEED = 180;
const TEASE_ENTER_DIST_PX = 72;
const TEASE_EXIT_DIST_PX = 96;
const GLANCES = [4, 3, 2, 3, 4, 5, 6, 5];

type Transition = { from: number; to: number; at: number; durationMs: number };

export type EdgePeekPhase =
  | 'preview'
  | 'duck-in'
  | 'hiding'
  | 'recon-shy'
  | 'recon-smug'
  | 'recoil'
  | 'tease'
  | 'caught-startle'
  | 'caught-surrender'
  | 'urgent';

export type EdgeClipKind = 'hide' | 'peek' | 'recoil' | 'caught';

type Geometry = { dock: number; exposure: number; lift: number; breath: number };

export type EdgePeekPose = Geometry & {
  phase: EdgePeekPhase;
  clipKind: EdgeClipKind;
  expression?: PetExpressionId;
  expressionWeight: number;
  recoilFlash: number;
  lookX: number;
  lookY: number;
  lookDirectionIndex?: number;
};

export interface EdgePointerSample {
  dx: number;
  dy: number;
  hoveringPet: boolean;
  hoveringBubble: boolean;
  pressed: boolean;
}

export interface EdgePointerReaction {
  recoiled: boolean;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function easeOut(t: number): number {
  return 1 - (1 - clamp01(t)) ** 3;
}

function interpolate(transition: Transition, now: number): number {
  if (transition.durationMs <= 0) return transition.to;
  const progress = easeOut((now - transition.at) / transition.durationMs);
  return transition.from + (transition.to - transition.from) * progress;
}

function retarget(
  transition: Transition,
  to: number,
  now: number,
  durationMs = EDGE_TRANSITION_MS,
): Transition {
  if (transition.to === to) return transition;
  return { from: interpolate(transition, now), to, at: now, durationMs };
}

export class EdgePeek {
  private state: EdgePeekState = { side: null, dragging: false };
  private dock: Transition = { from: 0, to: 0, at: 0, durationMs: EDGE_TRANSITION_MS };
  private exposure: Transition = { from: 0, to: 0, at: 0, durationMs: EDGE_TRANSITION_MS };
  private duckInUntil = -Infinity;
  private reconAt = Infinity;
  private reconSmugAt = Infinity;
  private reconUntil = Infinity;
  private recoilAt = -Infinity;
  private recoilUntil = -Infinity;
  private recoilCooldownUntil = -Infinity;
  private hoverSince?: number;
  private teasing = false;
  private urgent: UrgentReminder | false = false;
  private caughtKind?: 'startle' | 'surrender';
  private caughtAt = -Infinity;
  private caughtUntil = -Infinity;
  private lastCaughtAt = -Infinity;
  private lastPointer?: { dx: number; dy: number; at: number };
  private nextHideBubbleAt = Infinity;

  constructor(private readonly random: () => number = Math.random) {}

  get side(): EdgePeekState['side'] {
    return this.state.side;
  }

  isActive(now: number): boolean {
    return this.side !== null || interpolate(this.dock, now) !== 0;
  }

  setState(state: EdgePeekState, now: number): void {
    if (this.state.side === state.side && this.state.dragging === state.dragging) return;
    const prev = this.state;
    this.state = state;
    this.hoverSince = undefined;
    this.teasing = false;
    this.lastPointer = undefined;

    if (state.side) {
      this.caughtKind = undefined;
      this.caughtAt = -Infinity;
      this.caughtUntil = -Infinity;
      this.recoilAt = -Infinity;
      this.recoilUntil = -Infinity;
      if (prev.side !== state.side) {
        this.lastCaughtAt = -Infinity;
        this.recoilCooldownUntil = -Infinity;
      }
    }

    this.dock = retarget(
      this.dock,
      state.side === 'left' ? -1 : state.side === 'right' ? 1 : 0,
      now,
      EDGE_TRANSITION_MS,
    );

    if (state.side && !state.dragging) {
      this.duckInUntil = now + EDGE_DUCK_IN_MS;
      this.scheduleRecon(now + EDGE_DUCK_IN_MS);
      this.scheduleHideBubble(now + EDGE_DUCK_IN_MS);
    } else {
      this.duckInUntil = -Infinity;
      this.reconAt = Infinity;
      this.reconSmugAt = Infinity;
      this.reconUntil = Infinity;
      this.nextHideBubbleAt = Infinity;
    }

    this.resolvePhase(now);
  }

  setUrgent(urgent: EdgePeekUrgency, now: number): void {
    this.urgent = urgent === true ? 'attention' : urgent;
    this.resolvePhase(now);
  }

  setHovered(hovered: boolean, now: number): void {
    if (!hovered) {
      this.hoverSince = undefined;
      this.teasing = false;
    } else if (this.hoverSince === undefined) {
      this.hoverSince = now;
    }
    this.resolvePhase(now);
  }

  /**
   * 处理吸附态下的指针运动：
   * - 探头/逗弄期间若光标朝向边缘高速扑近，触发惊慌秒缩回（recoil）；
   * - 若光标轻停在边缘附近持续引诱，触发按捺不住的好奇拉锯（tease）。
   */
  handlePointer(event: EdgePointerSample, now: number): EdgePointerReaction {
    if (!this.state.side || this.state.dragging || this.urgent) {
      this.lastPointer = { dx: event.dx, dy: event.dy, at: now };
      return { recoiled: false };
    }

    const prev = this.lastPointer;
    this.lastPointer = { dx: event.dx, dy: event.dy, at: now };

    const dist = Math.hypot(event.dx, event.dy);
    const interactive = !event.hoveringBubble && !event.pressed;

    let recoiled = false;
    const phaseBefore = this.currentPhase(now);
    const canRecoil =
      interactive &&
      now >= this.recoilCooldownUntil &&
      (phaseBefore === 'recon-shy' || phaseBefore === 'recon-smug' || phaseBefore === 'tease');

    if (canRecoil && prev && now > prev.at) {
      const dtSec = Math.max(0.016, Math.min(0.25, (now - prev.at) / 1000));
      const ddx = event.dx - prev.dx;
      const ddy = event.dy - prev.dy;
      const speed = Math.hypot(ddx, ddy) / dtSec;
      // 左边缘靠近速度为 -ddx/dt，右边缘靠近速度为 +ddx/dt
      const towardSpeed = (this.state.side === 'left' ? -ddx : ddx) / dtSec;
      if (
        (dist < RECOIL_DIST_PX && towardSpeed > RECOIL_TOWARD_SPEED) ||
        (event.hoveringPet && speed > RECOIL_HOVER_SPEED)
      ) {
        this.triggerRecoil(now);
        recoiled = true;
      }
    }

    if (!recoiled) {
      const enterThreshold = this.teasing ? TEASE_EXIT_DIST_PX : TEASE_ENTER_DIST_PX;
      const nearEdge = interactive && (event.hoveringPet || dist <= enterThreshold);
      if (nearEdge) {
        if (this.hoverSince === undefined) this.hoverSince = now;
        if (
          now - this.hoverSince >= EDGE_TEASE_DELAY_MS &&
          now >= this.recoilUntil &&
          now >= this.caughtUntil &&
          now >= this.duckInUntil
        ) {
          this.teasing = true;
        }
      } else {
        this.hoverSince = undefined;
        this.teasing = false;
      }
    }

    this.resolvePhase(now);
    return { recoiled };
  }

  /**
   * 玩家点击抓包：
   * - 首次点击进入惊跳嘴硬（startle），缩回后准备换高度继续藏；
   * - 5.5 秒内再次点中进入认输招手（surrender），展示 wink 表情。
   */
  triggerCaught(now: number): 'startle' | 'surrender' {
    if (!this.state.side || this.state.dragging) return 'startle';
    this.hoverSince = undefined;
    this.teasing = false;
    this.recoilUntil = -Infinity;

    if (now - this.lastCaughtAt <= EDGE_CAUGHT_WINDOW_MS) {
      this.caughtKind = 'surrender';
      this.caughtAt = now;
      this.caughtUntil = now + EDGE_CAUGHT_SURRENDER_MS;
      this.lastCaughtAt = -Infinity;
      this.scheduleRecon(this.caughtUntil + 1200);
      this.resolvePhase(now);
      return 'surrender';
    }

    this.caughtKind = 'startle';
    this.caughtAt = now;
    this.caughtUntil = now + EDGE_CAUGHT_STARTLE_MS;
    this.lastCaughtAt = now;
    this.scheduleRecon(this.caughtUntil + 2200);
    this.resolvePhase(now);
    return 'startle';
  }

  /** 兼容旧调用入口 */
  startle(now: number): void {
    if (this.state.side && !this.state.dragging) {
      this.triggerCaught(now);
    }
  }

  /** 在深藏阶段按低频节拍触发一颗小鲸鱼换气泡泡线索 */
  consumeHideBubble(now: number): boolean {
    if (!this.state.side || this.state.dragging || this.urgent) return false;
    if (this.currentPhase(now) !== 'hiding') return false;
    if (now < this.nextHideBubbleAt) return false;
    this.scheduleHideBubble(now);
    return true;
  }

  sample(now: number): EdgePeekPose | undefined {
    if (this.state.side && !this.state.dragging && now >= this.reconUntil) {
      this.scheduleRecon(now);
    }
    if (this.caughtKind && now >= this.caughtUntil) {
      this.caughtKind = undefined;
    }

    const dock = interpolate(this.dock, now);
    if (!this.state.side && dock === 0) return undefined;

    const phase = this.resolvePhase(now);

    // 惊跳脉冲（仅在 caught-startle 初期爆发）
    let lift = 0;
    if (phase === 'caught-startle') {
      const p = clamp01((now - this.caughtAt) / 420);
      lift = easeOut(p / 0.22) * (1 - easeOut((p - 0.22) / 0.78) ** 2);
    }

    // 缩回瞬间漫画速度线闪现（180ms 淡出）
    const recoilElapsed = now - this.recoilAt;
    const recoilFlash = recoilElapsed >= 0 && recoilElapsed < 180 ? 1 - recoilElapsed / 180 : 0;

    let exposure = interpolate(this.exposure, now);
    if (phase === 'caught-startle') {
      exposure += (1 - Math.max(0, exposure)) * 0.28 * lift;
    }

    const innerDir = this.state.side === 'left' ? 1 : this.state.side === 'right' ? -1 : 0;
    const { clipKind, expression, expressionWeight, lookX, lookY, glance } = this.describePhase(
      phase,
      now,
      innerDir,
    );

    return {
      phase,
      dock,
      exposure,
      lift,
      breath: phase === 'preview' ? 0 : Math.sin(now / 520),
      clipKind,
      expression,
      expressionWeight,
      recoilFlash,
      lookX,
      lookY,
      lookDirectionIndex:
        glance === undefined || !this.state.side
          ? undefined
          : this.state.side === 'left'
            ? glance
            : 16 - glance,
    };
  }

  private triggerRecoil(now: number): void {
    this.recoilAt = now;
    this.recoilUntil = now + EDGE_RECOIL_MS;
    this.recoilCooldownUntil = now + EDGE_RECOIL_COOLDOWN_MS;
    this.hoverSince = undefined;
    this.teasing = false;
    this.scheduleRecon(now + EDGE_RECOIL_COOLDOWN_MS + 1000);
  }

  private scheduleRecon(baseMs: number): void {
    const waitMs = 3400 + this.random() * 2800;
    const smugMs = RECON_SMUG_MIN_MS + this.random() * RECON_SMUG_SPAN_MS;
    this.reconAt = baseMs + waitMs;
    this.reconSmugAt = this.reconAt + RECON_SHY_MS;
    this.reconUntil = this.reconSmugAt + smugMs;
  }

  private scheduleHideBubble(baseMs: number): void {
    this.nextHideBubbleAt = baseMs + 6200 + this.random() * 3800;
  }

  private currentPhase(now: number): EdgePeekPhase {
    if (!this.state.side) return 'hiding';
    if (this.state.dragging) return 'preview';
    if (this.urgent) return 'urgent';
    if (this.caughtKind === 'surrender' && now < this.caughtUntil) return 'caught-surrender';
    if (this.caughtKind === 'startle' && now < this.caughtUntil) return 'caught-startle';
    if (now < this.recoilUntil) return 'recoil';
    if (now < this.duckInUntil) return 'duck-in';
    if (this.teasing) return 'tease';
    if (now >= this.reconSmugAt && now < this.reconUntil) return 'recon-smug';
    if (now >= this.reconAt && now < this.reconSmugAt) return 'recon-shy';
    return 'hiding';
  }

  private resolvePhase(now: number): EdgePeekPhase {
    if (!this.state.side) return 'hiding';
    const phase = this.currentPhase(now);

    const targetMap: Record<EdgePeekPhase, { exposure: number; durationMs: number }> = {
      preview: { exposure: 0.16, durationMs: 200 },
      'duck-in': { exposure: 0, durationMs: EDGE_DUCK_IN_MS },
      hiding: { exposure: 0, durationMs: 260 },
      'recon-shy': { exposure: 0.34, durationMs: 360 },
      'recon-smug': { exposure: 0.54, durationMs: 300 },
      recoil: {
        // 前半段过冲缩进 -0.36 把探出的半个脑袋瞬间藏回屏外，后半段回弹到 0 露出半个脑袋与扒边手指
        exposure: now - this.recoilAt < 180 ? -0.36 : 0,
        durationMs: EDGE_RECOIL_FAST_MS,
      },
      tease: { exposure: 0.44, durationMs: 320 },
      'caught-startle': {
        // 先震出一下，320ms 后迅速缩回去嘴硬
        exposure: now - this.caughtAt < 320 ? 0.36 : 0,
        durationMs: 170,
      },
      'caught-surrender': { exposure: 0.78, durationMs: 260 },
      urgent: { exposure: 0.96, durationMs: 220 },
    };

    const target = targetMap[phase];
    this.exposure = retarget(this.exposure, target.exposure, now, target.durationMs);
    return phase;
  }

  private describePhase(
    phase: EdgePeekPhase,
    now: number,
    innerDir: number,
  ): {
    clipKind: EdgeClipKind;
    expression?: PetExpressionId;
    expressionWeight: number;
    lookX: number;
    lookY: number;
    glance?: number;
  } {
    switch (phase) {
      case 'preview':
        return {
          clipKind: 'hide',
          expression: 'shy',
          expressionWeight: 0.55,
          lookX: innerDir * 0.45,
          lookY: 0.04,
          glance: 4,
        };
      case 'duck-in':
        return {
          clipKind: 'hide',
          expression: 'shy',
          expressionWeight: 0.65,
          lookX: innerDir * 0.3,
          lookY: 0.08,
        };
      case 'hiding':
        return {
          clipKind: 'hide',
          expression: undefined,
          expressionWeight: 0,
          lookX: innerDir * 0.35,
          lookY: 0.05,
        };
      case 'recon-shy': {
        const span = Math.max(1, this.reconSmugAt - this.reconAt);
        const progress = clamp01((now - this.reconAt) / span);
        const scan = Math.sin(progress * Math.PI * 2);
        const glance = GLANCES[Math.min(GLANCES.length - 1, Math.floor(progress * GLANCES.length))];
        return {
          clipKind: 'peek',
          expression: undefined,
          expressionWeight: 0,
          lookX: innerDir * (0.62 + 0.24 * scan),
          lookY: -0.06 + 0.14 * Math.cos(progress * Math.PI * 2),
          glance,
        };
      }
      case 'recon-smug':
        return {
          clipKind: 'peek',
          expression: 'smug',
          expressionWeight: 0.95,
          lookX: innerDir * 0.72,
          lookY: 0.04,
          glance: 4,
        };
      case 'recoil':
        return {
          clipKind: 'recoil',
          expression: now - this.recoilAt < 320 ? 'surprised' : 'shy',
          expressionWeight: 0.9,
          lookX: innerDir * 0.2,
          lookY: 0.12,
        };
      case 'tease': {
        const cycle = Math.floor((now - (this.hoverSince ?? now)) / 1800);
        return {
          clipKind: 'peek',
          expression: cycle % 3 === 2 ? 'wink' : 'confused',
          expressionWeight: 0.85,
          lookX: innerDir * 0.75,
          lookY: 0.02,
          glance: 4,
        };
      }
      case 'caught-startle':
        return {
          clipKind: now - this.caughtAt < 320 ? 'peek' : 'recoil',
          expression: now - this.caughtAt < 460 ? 'surprised' : 'shy',
          expressionWeight: 1,
          lookX: innerDir * 0.65,
          lookY: -0.05,
          glance: 4,
        };
      case 'caught-surrender':
        return {
          clipKind: 'caught',
          expression: 'wink',
          expressionWeight: 1,
          lookX: innerDir * 0.55,
          lookY: -0.04,
          glance: 4,
        };
      case 'urgent':
        return {
          clipKind: this.urgent === 'attention' ? 'caught' : 'peek',
          expression: this.urgent === 'failed' ? 'sad' : 'confused',
          expressionWeight: 1,
          lookX: innerDir * 0.5,
          lookY: this.urgent === 'failed' ? 0.16 : -0.12,
          glance: 4,
        };
    }
  }
}

/** 偏移以精灵宽高为单位，旋转以脚下为支点，让头朝屏幕内侧倾。 */
export function edgeTransform(
  pose: Geometry,
  canvasWidth: number,
  spriteWidth: number,
): SpriteTransform {
  const strength = Math.abs(pose.dock);
  return {
    offsetX: pose.dock * (canvasWidth / (2 * spriteWidth) + 0.16 - 0.5 * pose.exposure),
    offsetY: strength * (0.006 * pose.breath - 0.053 * pose.lift),
    rotation: -pose.dock * (0.16 - 0.05 * Math.max(0, pose.exposure)),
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
