import type { EdgePeekState } from '../types';
import { DRAG_LIFT_ENTER_MS, DRAG_LIFT_EXIT_MS } from './drag-lift';

const WINDOW_HEIGHT = 440;
/** 与原生端 placement.rs 的 DOCK_RISE、DRAG_RISE 一致：贴边静止与提起时的最大抬高。 */
const DOCK_RISE = 236 / WINDOW_HEIGHT;
const DRAG_RISE = 270 / WINDOW_HEIGHT;
/** 提起后身体弯折垂下需要的时间，期间上限才从 DOCK_RISE 放宽到 DRAG_RISE。 */
const DANGLE_MS = 400;
/** 头顶与窗口上缘之间至少留出的空隙。 */
const TOP_MARGIN = 8 / WINDOW_HEIGHT;

function easeOut(t: number): number {
  return 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;
}

/**
 * 桌宠在窗口内的抬高量，均以窗口高度为单位。
 *
 * 窗口不能移到工作区以外，贴在屏幕顶端附近或被鼠标带过顶端时，改由画面在窗口内上移。
 * 看到的高度由两部分相加：画面整体上移的 `offset`，和提起动作把腰部抬高的 `lift`。松手后
 * `lift` 在放下动作中归零，`offset` 同步补上，桌宠因此停在原处；随后原生端再把窗口滑过去。
 */
export class PetRise {
  offset = 0;
  private target = 0;
  private restTarget = 0;
  private lifting = false;
  private lift = 0;
  private liftLimit = DOCK_RISE;
  /** 腰部开始离地的时刻。从贴边处提起时，要先退出边缘姿态才会离地。 */
  private liftedAt?: number;
  /** 过高的自定义桌宠按比例少抬一些，避免头顶被窗口上缘裁掉。 */
  private scale = 1;
  private transition?: { at: number; from: number };

  /** 没有在途的提起或放下过渡，新的抬高量可以立即生效。 */
  get isSteady(): boolean {
    return this.transition === undefined;
  }

  get rest(): number {
    return this.lifting ? this.offset : this.restTarget * this.scale;
  }

  setPetTop(top: number | undefined): void {
    this.scale = top === undefined ? 1 : Math.max(0, Math.min(1, (top - TOP_MARGIN) / DOCK_RISE));
    if (this.isSteady) this.offset = this.settledOffset();
  }

  setState(state: EdgePeekState, lifting: boolean, nowMs: number): void {
    this.target = state.rise ?? 0;
    this.restTarget = state.restRise ?? this.target;
    if (lifting !== this.lifting) {
      this.lifting = lifting;
      this.liftedAt = undefined;
      this.liftLimit = DOCK_RISE;
      // 松手时以看到的高度为起点；提起时抬高量由提起动作自己过渡。
      this.transition = { at: nowMs, from: lifting ? this.offset : this.offset + this.lift };
    } else if (this.isSteady) {
      this.offset = this.settledOffset();
    }
  }

  /** 每次绘制时更新，`lift` 为当前姿态已把腰部抬高的距离。返回 offset 是否需要重新应用。 */
  update(nowMs: number, lift: number): boolean {
    const previous = this.offset;
    const wasSteady = this.isSteady;
    this.lift = lift;
    if (this.transition && this.lifting) {
      if (lift > 0) this.liftedAt ??= nowMs;
      const dangling = Math.min(1, (nowMs - (this.liftedAt ?? nowMs)) / DANGLE_MS);
      this.liftLimit = DOCK_RISE + (DRAG_RISE - DOCK_RISE) * dangling;
    }
    this.offset = this.settledOffset();
    if (this.transition) {
      const { at, from } = this.transition;
      const progress = easeOut(
        (nowMs - at) / (this.lifting ? DRAG_LIFT_ENTER_MS : DRAG_LIFT_EXIT_MS),
      );
      // 放下时过渡的是看到的高度，姿态还没落下的部分由画面少抬一些来抵消。
      this.offset = from + (this.offset - from) * progress - (this.lifting ? 0 : lift);
      const done = this.lifting ? this.liftLimit >= DRAG_RISE : progress >= 1 && lift === 0;
      if (done) this.transition = undefined;
    }
    return this.offset !== previous || this.isSteady !== wasSteady;
  }

  /** 立即结束过渡。 */
  finish(): void {
    this.lifting = false;
    this.lift = 0;
    this.transition = undefined;
    this.offset = this.settledOffset();
  }

  private settledOffset(): number {
    const target = this.target * this.scale;
    return this.lifting
      ? Math.max(0, Math.min(target, this.liftLimit * this.scale - this.lift))
      : target;
  }
}
