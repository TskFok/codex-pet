import type { PetActivityEvent } from '../types';
import type { InteractionBubble, InteractionBubbleAction } from './pet-interactions';

export interface EphemeralBubble {
  id: string;
  kind: 'interaction' | 'activity';
  title: string;
  detail: string;
  actions: InteractionBubbleAction[];
  createdAtMs: number;
  expiresAtMs: number;
  order: number;
  timer?: ReturnType<typeof setTimeout>;
}

export interface EphemeralBubbleQueueOptions {
  /** 分配全局叠放顺序，与任务提醒共用同一序列。 */
  nextOrder: () => number;
  isStopped: () => boolean;
  /** 某个气泡到期被移除后调用。 */
  onExpired: () => void;
}

const MAX_EPHEMERAL_BUBBLES = 3;
const INTERACTION_REPLACE_WINDOW_MS = 450;

/**
 * 互动面板、点击反馈与自主发言等短暂气泡：负责合并替换、到期移除和数量上限，不涉及 DOM。
 */
export class EphemeralBubbleQueue {
  private readonly entries: EphemeralBubble[] = [];

  constructor(private readonly options: EphemeralBubbleQueueOptions) {}

  get size(): number {
    return this.entries.length;
  }

  list(): readonly EphemeralBubble[] {
    return this.entries;
  }

  remove(id: string): boolean {
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index === -1) return false;
    this.clearTimer(this.entries[index]!);
    this.entries.splice(index, 1);
    return true;
  }

  /** 当前带操作按钮的互动面板。 */
  panel(): EphemeralBubble | undefined {
    return this.entries.find((entry) => entry.kind === 'interaction' && entry.actions.length > 0);
  }

  clear() {
    for (const entry of this.entries) this.clearTimer(entry);
    this.entries.length = 0;
  }

  pushInteraction(
    bubble: InteractionBubble,
    nowMs: number,
    options?: { replacePanel?: boolean; replaceRecentInteraction?: boolean },
  ) {
    const delayMs = Math.max(0, bubble.expiresAtMs - nowMs);
    let existingIndex = -1;
    if (options?.replacePanel || bubble.actions.length > 0) {
      existingIndex = this.entries.findIndex(
        (entry) => entry.kind === 'interaction' && entry.actions.length > 0,
      );
    }
    if (existingIndex === -1 && options?.replaceRecentInteraction) {
      for (let i = this.entries.length - 1; i >= 0; i--) {
        const candidate = this.entries[i]!;
        if (
          candidate.kind === 'interaction' &&
          (bubble.actions.length > 0 ||
            nowMs - candidate.createdAtMs <= INTERACTION_REPLACE_WINDOW_MS)
        ) {
          existingIndex = i;
          break;
        }
      }
    }
    const next = (order: number): EphemeralBubble => ({
      id: bubble.id,
      kind: 'interaction',
      title: bubble.title,
      detail: bubble.detail,
      actions: bubble.actions,
      createdAtMs: nowMs,
      expiresAtMs: bubble.expiresAtMs,
      order,
    });
    if (existingIndex >= 0) {
      const previous = this.entries[existingIndex]!;
      this.clearTimer(previous);
      const updated = next(previous.order);
      this.entries[existingIndex] = updated;
      this.scheduleExpiry(updated, delayMs);
    } else {
      const created = next(this.options.nextOrder());
      this.entries.push(created);
      this.scheduleExpiry(created, delayMs);
      this.trim();
    }
  }

  /** 自主活动的发言：同一时刻只保留一条，后到的替换先到的。 */
  pushActivity(event: PetActivityEvent & { thought: string }, title: string, nowMs: number) {
    const bubbleId = `pet-activity:${event.id}`;
    const durationMs = Math.max(1200, Math.min(8000, event.thoughtDurationMs ?? 3600));
    let existingIndex = this.entries.findIndex((entry) => entry.id === bubbleId);
    if (existingIndex === -1) {
      existingIndex = this.entries.findIndex((entry) => entry.kind === 'activity');
    }
    if (existingIndex >= 0) {
      const previous = this.entries[existingIndex]!;
      this.clearTimer(previous);
      const updated: EphemeralBubble = {
        ...previous,
        id: bubbleId,
        title,
        detail: event.thought,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + durationMs,
      };
      this.entries[existingIndex] = updated;
      this.scheduleExpiry(updated, durationMs);
    } else {
      const created: EphemeralBubble = {
        id: bubbleId,
        kind: 'activity',
        title,
        detail: event.thought,
        actions: [],
        createdAtMs: nowMs,
        expiresAtMs: nowMs + durationMs,
        order: this.options.nextOrder(),
      };
      this.entries.push(created);
      this.scheduleExpiry(created, durationMs);
      this.trim();
    }
  }

  private clearTimer(entry: EphemeralBubble) {
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
  }

  private scheduleExpiry(entry: EphemeralBubble, delayMs: number) {
    this.clearTimer(entry);
    entry.timer = setTimeout(
      () => {
        entry.timer = undefined;
        if (this.options.isStopped()) return;
        if (this.remove(entry.id)) {
          this.options.onExpired();
        }
      },
      Math.max(0, delayMs),
    );
  }

  private trim() {
    while (this.entries.length > MAX_EPHEMERAL_BUBBLES) {
      const dropIndex = this.entries.findIndex((entry) => entry.actions.length === 0);
      const index = dropIndex >= 0 ? dropIndex : 0;
      this.clearTimer(this.entries[index]!);
      this.entries.splice(index, 1);
    }
  }
}
