import type { NotificationRecord, PetSnapshot, SessionProjection } from '../types';
import { keyId } from './notifications';
import { presentation, type ReminderPresentation } from './reminder';

const DISMISSED_STORAGE_KEY = 'codex-pet:dismissed-reminders:v1';
const MAX_DISMISSED = 2_000;

interface SeenSessionState {
  unread: boolean;
  status: SessionProjection['status'];
  turnId?: string;
  lastEventAtMs: number;
}

function loadDismissed(): Set<string> {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') {
      return new Set();
    }
    const raw = localStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const ids = parsed.filter((item): item is string => typeof item === 'string');
    return new Set(ids.slice(-MAX_DISMISSED));
  } catch {
    return new Set();
  }
}

function saveDismissed(dismissed: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') {
      return;
    }
    localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(Array.from(dismissed)));
  } catch {
    // 忽略受限环境中的本地存储错误
  }
}

function latestUnreadTurnEnds(value: PetSnapshot): Map<string, NotificationRecord> {
  const ends = new Map<string, NotificationRecord>();
  for (const n of value.notifications) {
    if (n.read || n.kind.type !== 'turn_ended') continue;
    const sid = keyId(n.key);
    const previous = ends.get(sid);
    if (!previous || n.occurredAtMs >= previous.occurredAtMs) {
      ends.set(sid, n);
    }
  }
  return ends;
}

function sessionState(session: SessionProjection): SeenSessionState {
  return {
    unread: session.unread,
    status: session.status,
    turnId: session.turnId,
    lastEventAtMs: session.lastEventAtMs,
  };
}

/**
 * 任务提醒气泡的可见性状态：持久化的关闭记录，以及仅在本次运行期间新到达、允许弹出的提醒。
 */
export class ReminderTracker {
  private readonly dismissed = loadDismissed();
  private readonly sessionDismissed = new Set<string>();
  private readonly liveReminderIds = new Set<string>();
  private readonly seenTurnEndNotifIds = new Set<string>();
  private readonly seenImportedEndSids = new Set<string>();
  private readonly seenSessionStates = new Map<string, SeenSessionState>();
  private baselineCaptured = false;

  isDismissed(id: string): boolean {
    return this.sessionDismissed.has(id) || this.dismissed.has(id);
  }

  readonly isEligible = (item: ReminderPresentation): boolean => {
    if (this.isDismissed(item.reminderId)) return false;
    // 待审批/待回答请求只要仍在等待且未被关闭就展示；已结束/失败等提醒仅展示本次运行期间新到达的记录。
    return item.rank >= 5 || this.liveReminderIds.has(item.reminderId);
  };

  dismiss(ids: Iterable<string>) {
    let changed = false;
    for (const id of ids) {
      this.sessionDismissed.add(id);
      this.liveReminderIds.delete(id);
      if (this.dismissed.has(id)) continue;
      this.dismissed.add(id);
      changed = true;
    }
    while (this.dismissed.size > MAX_DISMISSED) {
      const oldest = this.dismissed.values().next().value;
      if (oldest === undefined) break;
      this.dismissed.delete(oldest);
      changed = true;
    }
    if (changed) saveDismissed(this.dismissed);
  }

  observe(value: PetSnapshot) {
    this.pruneStale(value);
    this.trackLive(value);
  }

  private pruneStale(value: PetSnapshot) {
    const importedEnds = new Set(value.importedUnreadEnds?.map(keyId));
    const sessionsById = new Map(value.sessions.map((s) => [keyId(s.key), s]));
    const latestEnds = latestUnreadTurnEnds(value);

    const isStillPossible = (id: string): boolean => {
      try {
        const parsed = JSON.parse(id) as unknown;
        if (
          !Array.isArray(parsed) ||
          typeof parsed[0] !== 'string' ||
          typeof parsed[1] !== 'string'
        ) {
          return false;
        }
        const kind = parsed[0];
        const sid = parsed[1];
        if (kind === 'imported') {
          return importedEnds.has(sid);
        }
        if (kind === 'notification') {
          return typeof parsed[2] === 'string' && latestEnds.get(sid)?.id === parsed[2];
        }
        if (kind === 'attention') {
          const session = sessionsById.get(sid);
          if (!session || session.status !== 'needs_attention' || !Array.isArray(parsed[2]))
            return false;
          const pendingIds = session.pending.map((p) => p.id);
          return (
            pendingIds.length === parsed[2].length &&
            pendingIds.every((pendingId, index) => pendingId === parsed[2][index])
          );
        }
        if (kind === 'session') {
          const session = sessionsById.get(sid);
          return Boolean(
            session &&
            session.unread &&
            session.status === parsed[2] &&
            (session.turnId ?? session.lastEventAtMs) === parsed[3],
          );
        }
        return false;
      } catch {
        return false;
      }
    };

    for (const id of Array.from(this.liveReminderIds)) {
      if (!isStillPossible(id)) this.liveReminderIds.delete(id);
    }
    for (const id of Array.from(this.sessionDismissed)) {
      if (!isStillPossible(id)) this.sessionDismissed.delete(id);
    }
    if (this.dismissed.size === 0) return;
    let changed = false;
    for (const id of Array.from(this.dismissed)) {
      if (!isStillPossible(id)) {
        this.dismissed.delete(id);
        changed = true;
      }
    }
    if (changed) saveDismissed(this.dismissed);
  }

  private trackLive(value: PetSnapshot) {
    const unfiltered = presentation(value, [], true);
    const currentImported = new Set(value.importedUnreadEnds?.map(keyId));
    const currentSessions = new Map(value.sessions.map((s) => [keyId(s.key), s]));
    const latestEnds = latestUnreadTurnEnds(value);

    if (!this.baselineCaptured) {
      this.baselineCaptured = true;
      for (const n of value.notifications) {
        if (n.kind.type === 'turn_ended') this.seenTurnEndNotifIds.add(n.id);
      }
      for (const sid of currentImported) this.seenImportedEndSids.add(sid);
      currentSessions.forEach((session, sid) => {
        this.seenSessionStates.set(sid, sessionState(session));
      });
      return;
    }

    // 会话已进入新回合或正在等待新审批时，撤销其上一回合已看过的结束气泡，避免审批解除后旧结束气泡回弹。
    currentSessions.forEach((session, sid) => {
      const prev = this.seenSessionStates.get(sid);
      const startedNextTurn =
        session.status === 'needs_attention' ||
        (session.status === 'running' &&
          prev !== undefined &&
          (prev.status !== 'running' ||
            (session.turnId !== undefined && session.turnId !== prev.turnId)));
      if (!startedNextTurn) return;
      const latestEnd = latestEnds.get(sid);
      if (latestEnd && this.seenTurnEndNotifIds.has(latestEnd.id)) {
        this.liveReminderIds.delete(JSON.stringify(['notification', sid, latestEnd.id]));
      }
      if (prev && prev.status !== 'running') {
        this.liveReminderIds.delete(
          JSON.stringify(['session', sid, prev.status, prev.turnId ?? prev.lastEventAtMs]),
        );
      }
    });

    for (const item of unfiltered.reminders) {
      if (item.rank >= 5) continue;
      if (this.isDismissed(item.reminderId) || this.liveReminderIds.has(item.reminderId)) continue;
      const sid = keyId(item.key);
      const end = latestEnds.get(sid);
      if (end && item.reminderId === JSON.stringify(['notification', sid, end.id])) {
        if (!this.seenTurnEndNotifIds.has(end.id)) {
          this.liveReminderIds.add(item.reminderId);
        }
        continue;
      }
      if (currentImported.has(sid) && item.reminderId === JSON.stringify(['imported', sid])) {
        if (!this.seenImportedEndSids.has(sid)) {
          this.liveReminderIds.add(item.reminderId);
        }
        continue;
      }
      const session = currentSessions.get(sid);
      if (!session) continue;
      const prev = this.seenSessionStates.get(sid);
      const isFreshSessionEnd = !prev
        ? session.unread
        : (!prev.unread && session.unread) ||
          (session.status !== 'unknown' &&
            (session.turnId !== prev.turnId ||
              session.lastEventAtMs > prev.lastEventAtMs ||
              prev.status === 'running'));
      if (isFreshSessionEnd) {
        this.liveReminderIds.add(item.reminderId);
      }
    }

    for (const n of value.notifications) {
      if (n.kind.type === 'turn_ended') this.seenTurnEndNotifIds.add(n.id);
    }
    if (this.seenTurnEndNotifIds.size > MAX_DISMISSED) {
      const currentNotifIds = new Set(
        value.notifications.filter((n) => n.kind.type === 'turn_ended').map((n) => n.id),
      );
      for (const id of Array.from(this.seenTurnEndNotifIds)) {
        if (!currentNotifIds.has(id)) this.seenTurnEndNotifIds.delete(id);
      }
    }
    for (const sid of Array.from(this.seenImportedEndSids)) {
      if (!currentImported.has(sid)) this.seenImportedEndSids.delete(sid);
    }
    for (const sid of currentImported) this.seenImportedEndSids.add(sid);
    for (const sid of Array.from(this.seenSessionStates.keys())) {
      if (!currentSessions.has(sid)) this.seenSessionStates.delete(sid);
    }
    currentSessions.forEach((session, sid) => {
      this.seenSessionStates.set(sid, sessionState(session));
    });
  }
}
