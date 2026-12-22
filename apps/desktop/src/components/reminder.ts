import type { AlphaMask } from '../animation/hit-mask';
import { reasonName, sourceName, historyName } from '../locales/zh-CN';
import { keyId } from './notifications';
import type {
  FrameRect,
  NotificationRecord,
  PetSnapshot,
  SessionKey,
  SessionProjection,
  Source,
} from '../types';

export interface ReminderPresentation {
  reminderId: string;
  title: string;
  detail: string;
  key: SessionKey;
  rank: number;
  lastEventAtMs: number;
}

export interface Presentation {
  state: string;
  fallbackState: string;
  animationKey?: string;
  attentionKey?: string;
  title?: string;
  detail?: string;
  key?: SessionKey;
  reminderId?: string;
  reminders: ReminderPresentation[];
}
export function isSubagentSession(
  session: Pick<SessionProjection, 'isSubagent' | 'parentSessionId'>,
): boolean {
  return Boolean(session.isSubagent || session.parentSessionId);
}

export function presentation(
  snap: PetSnapshot,
  muted: Source[] | undefined,
  notifySubagents = true,
): Presentation {
  const runningTurns = new Map<string, string>();
  for (const s of snap.sessions) {
    if (
      (s.key.source === 'deepseek' ||
        s.key.source === 'codex' ||
        s.key.source === 'antigravity' ||
        s.key.source === 'claude_code') &&
      s.status === 'running' &&
      s.turnId !== undefined
    ) {
      runningTurns.set(keyId(s.key), s.turnId);
    }
  }
  const ends = new Map<string, NotificationRecord>();
  for (const n of snap.notifications) {
    if (!n.read && n.kind.type === 'turn_ended') {
      const sid = keyId(n.key);
      const runningTurn = runningTurns.get(sid);
      if (runningTurn !== undefined && n.turnId !== undefined && n.turnId !== runningTurn) continue;
      const previous = ends.get(sid);
      if (!previous || n.occurredAtMs >= previous.occurredAtMs) ends.set(sid, n);
    }
  }
  const importedEnds = new Set(snap.importedUnreadEnds?.map(keyId));
  const priority = (s: SessionProjection) => {
    if (s.status === 'needs_attention') return 5;
    if (s.status === 'failed') return 4;
    const end = ends.get(keyId(s.key));
    if (end?.kind.type === 'turn_ended' && end.kind.outcome === 'failed') return 4;
    if (
      importedEnds.has(keyId(s.key)) ||
      end !== undefined ||
      (s.unread && ['ended', 'unknown', 'interrupted'].includes(s.status))
    )
      return 3;
    return s.status === 'running' ? 2 : 0;
  };
  let animation: SessionProjection | undefined;
  let animationRank = 0;
  let hasRunning = false;
  const reminders: ReminderPresentation[] = [];
  for (const s of snap.sessions) {
    if (!notifySubagents && isSubagentSession(s)) continue;
    if (s.status === 'running') hasRunning = true;
    const value = priority(s);
    if (!value) continue;
    if (
      value > animationRank ||
      (value === animationRank && s.lastEventAtMs > animation!.lastEventAtMs)
    ) {
      animation = s;
      animationRank = value;
    }
    if (!muted || muted.includes(s.key.source) || value < 3) continue;
    const sid = keyId(s.key);
    const end = ends.get(sid);
    const title = [
      sourceName[s.key.source],
      s.project?.name || end?.project?.name || s.key.sessionId,
    ].join(' · ');
    if (value === 5) {
      const only = s.pending.length === 1 ? s.pending[0] : undefined;
      const reason = only ? reasonName[only.reason] : '有待处理请求';
      reminders.push({
        key: s.key,
        reminderId: JSON.stringify(['attention', sid, s.pending.map((p) => p.id)]),
        title,
        detail: [reason, only?.summary].filter(Boolean).join(' · '),
        rank: value,
        lastEventAtMs: s.lastEventAtMs,
      });
      continue;
    }
    if (value === 4 && !s.unread && !end) continue;
    const reminderId = end
      ? JSON.stringify(['notification', sid, end.id])
      : importedEnds.has(sid)
        ? JSON.stringify(['imported', sid])
        : JSON.stringify(['session', sid, s.status, s.turnId ?? s.lastEventAtMs]);
    reminders.push({
      key: s.key,
      reminderId,
      title,
      detail: [
        end
          ? historyName(end.kind)
          : value === 4
            ? '回合失败'
            : s.status === 'interrupted'
              ? '回合中断'
              : '收到回合结束提醒',
        end?.summary || (s.status === 'running' ? undefined : s.summary),
      ]
        .filter(Boolean)
        .join(' · '),
      rank: value,
      lastEventAtMs: end ? Math.max(s.lastEventAtMs, end.occurredAtMs) : s.lastEventAtMs,
    });
  }
  reminders.sort((a, b) => b.rank - a.rank || b.lastEventAtMs - a.lastEventAtMs);
  const defaultStates = ['idle', 'idle', 'running', 'waving', 'failed', 'waiting'];
  const singleApproval =
    animation?.pending.length === 1 && animation.pending[0]!.reason === 'approval';
  const animId = animation && keyId(animation.key);
  const animEnd = animId === undefined ? undefined : ends.get(animId);
  const interruptedEnd =
    animEnd?.kind.type === 'turn_ended' && animEnd.kind.outcome === 'interrupted'
      ? animEnd
      : undefined;
  const interrupted = animation?.status === 'interrupted' || interruptedEnd !== undefined;
  const state =
    animationRank === 5 && singleApproval
      ? 'review'
      : animationRank === 3 && interrupted
        ? 'interrupted'
        : defaultStates[animationRank]!;
  const fallbackState = animationRank === 5 ? state : hasRunning ? 'running' : 'idle';
  const attentionKey =
    animationRank === 5 && animation
      ? JSON.stringify([
          'attention',
          animId,
          animation.pending
            .map((pending) =>
              JSON.stringify([pending.turnId ?? animation.turnId ?? null, pending.id]),
            )
            .sort(),
        ])
      : undefined;
  let animationKey: string | undefined;
  if (animation && animId !== undefined && animationRank === 4) {
    animationKey =
      animation.status === 'failed'
        ? JSON.stringify(['failed', animId, animation.turnId ?? animation.lastEventAtMs])
        : animEnd
          ? JSON.stringify(['failed-notification', animId, animEnd.id])
          : JSON.stringify(['failed', animId, animation.turnId ?? animation.lastEventAtMs]);
  } else if (animation && animId !== undefined && animationRank === 3) {
    if (interrupted) {
      const turn = animation.status === 'interrupted' ? animation.turnId : interruptedEnd?.turnId;
      animationKey = JSON.stringify([
        'interrupted',
        animId,
        turn ?? interruptedEnd?.turnId ?? interruptedEnd?.id ?? animation.lastEventAtMs,
      ]);
    } else {
      animationKey = animEnd
        ? JSON.stringify(['notification', animId, animEnd.id])
        : importedEnds.has(animId)
          ? JSON.stringify(['imported', animId])
          : JSON.stringify([
              'session',
              animId,
              animation.status,
              animation.turnId ?? animation.lastEventAtMs,
            ]);
    }
  }
  const primary = reminders[0];
  if (!primary) return { state, fallbackState, animationKey, attentionKey, reminders };
  return {
    state,
    fallbackState,
    animationKey,
    attentionKey,
    key: primary.key,
    reminderId: primary.reminderId,
    title: primary.title,
    detail: primary.detail,
    reminders,
  };
}

/** 合并按行有序的图集跨度和多个气泡矩形，保留其外部和气泡间隙的穿透区域。 */
export function withBubbles(mask: AlphaMask, rects: readonly FrameRect[]): AlphaMask {
  let current = mask;
  for (const rect of rects) current = withBubble(current, rect);
  return current;
}

/** 合并按行有序的图集跨度和气泡矩形，保留二者外部的穿透区域。 */
export function withBubble(mask: AlphaMask, rect: FrameRect): AlphaMask {
  const left = Math.max(0, Math.floor(rect.x)),
    right = Math.min(mask.width, Math.ceil(rect.x + rect.width));
  const top = Math.max(0, Math.floor(rect.y)),
    bottom = Math.min(mask.height, Math.ceil(rect.y + rect.height));
  if (left >= right || top >= bottom) return mask;
  const runs: AlphaMask['runs'] = [];
  let i = 0;
  for (let y = 0; y < mask.height; y++) {
    let l = left,
      r = right,
      pending = y >= top && y < bottom;
    while (i < mask.runs.length && mask.runs[i]![0] === y) {
      const span = mask.runs[i++]!;
      if (pending && r < span[1]) {
        runs.push([y, l, r]);
        pending = false;
      }
      if (pending && span[2] >= l) {
        l = Math.min(l, span[1]);
        r = Math.max(r, span[2]);
      } else runs.push(span);
    }
    if (pending) runs.push([y, l, r]);
  }
  return { ...mask, runs };
}
