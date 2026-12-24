/** 单程至少移动这么远（逻辑像素）才算一次晃动，过滤手抖与挪位置时的微调。 */
const MIN_STROKE_PX = 28;
/** 在此时间窗内折返够次数即晃晕，约等于来回晃两三趟。 */
const SHAKE_WINDOW_MS = 1500;
const SHAKE_REVERSALS = 5;
/** 停止晃动后还要晕多久。 */
export const DIZZY_HOLD_MS = 2800;

/** 沿单一方向轴统计折返：从最远点往回走够一个单程，才确认刚才那次转向。 */
class AxisStrokes {
  private travel = 0;
  private direction: -1 | 0 | 1 = 0;
  private reversals: number[] = [];

  push(delta: number, nowMs: number): number {
    this.travel += delta;
    if (this.direction === 0) {
      if (Math.abs(this.travel) >= MIN_STROKE_PX) {
        this.direction = this.travel > 0 ? 1 : -1;
        this.travel = 0;
      }
    } else if (this.travel * this.direction > 0) {
      // 继续朝原方向前进，最远点随之外移。
      this.travel = 0;
    } else if (Math.abs(this.travel) >= MIN_STROKE_PX) {
      this.direction = this.direction === 1 ? -1 : 1;
      this.travel = 0;
      this.reversals.push(nowMs);
    }
    this.reversals = this.reversals.filter((at) => nowMs - at <= SHAKE_WINDOW_MS);
    return this.reversals.length;
  }
}

/** 识别提着桌宠来回晃动或甩圈的手势，并维持随后的眩晕时长。 */
export class DragShake {
  private x = new AxisStrokes();
  private y = new AxisStrokes();
  private startedAt = 0;
  private until = -Infinity;

  /** 记录一次拖拽位移，返回是否恰好在这一刻被晃晕。持续晃动只会延长眩晕。 */
  push(dx: number, dy: number, nowMs: number): boolean {
    const reversals = Math.max(this.x.push(dx, nowMs), this.y.push(dy, nowMs));
    if (reversals < SHAKE_REVERSALS) return false;
    const triggered = !this.isDizzy(nowMs);
    if (triggered) this.startedAt = nowMs;
    this.until = nowMs + DIZZY_HOLD_MS;
    return triggered;
  }

  isDizzy(nowMs: number): boolean {
    return nowMs < this.until;
  }

  /** 本次眩晕已持续的时间；没有眩晕时为 undefined。 */
  dizzyMs(nowMs: number): number | undefined {
    return this.isDizzy(nowMs) ? Math.max(0, nowMs - this.startedAt) : undefined;
  }

  reset(): void {
    this.x = new AxisStrokes();
    this.y = new AxisStrokes();
    this.until = -Infinity;
  }
}
