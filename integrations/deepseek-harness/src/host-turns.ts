import type { Context } from '@deepseek-ai/cordis';
import type { Session, SessionId } from '@deepseek-ai/dsh-session';
import type { HarnessObservation } from './events.js';

// 只声明两个 SDK 都能按需探测的读取面，避免导入可选插件或扩展全局 Cordis 类型。
interface Agent {
  session: Session;
  status: string;
  inbox?: { hasPending: boolean };
}
interface Agents {
  get?(id: SessionId): Agent | undefined;
  list?(): Agent[];
}
interface Goal {
  phase: string;
  activation: string;
}
interface Goals {
  get?(agent: Agent): Goal | undefined;
}
interface Jobs {
  list?(id: SessionId): { owner?: string; status: string }[];
  events?: {
    subscribe(filter: { owners: 'scope' }, listener: (event: { type: string }) => void): () => void;
  };
}
interface HostEvents {
  'agent/status': { agent: Agent; status: string };
  'agent/error': { agent: Agent; turn: number };
  'agent/disposed': { agent: Agent };
  'goal/changed': unknown;
  'goal/activation-changed': unknown;
  'subagent/start': { runId: string; parentSessionId: SessionId };
  'subagent/end': { runId: string };
}

type Pending =
  { kind: 'idle'; agent: Agent } | { kind: 'end'; event: HarnessObservation; trackedGoal: boolean };

export function turnOutcome(reason: string): HarnessObservation['outcome'] {
  switch (reason) {
    case 'completed':
      return 'completed';
    case 'error':
    case 'max-tokens':
    case 'blocked':
      return 'failed';
    case 'aborted':
    case 'interrupted':
    case 'forked':
      return 'interrupted';
    default:
      return 'unknown';
  }
}

function goalOutcome(goal: Goal | undefined): HarnessObservation['outcome'] {
  if (!goal || goal.phase === 'paused') return 'interrupted';
  if (goal.phase === 'blocked' || (goal.phase === 'active' && goal.activation === 'disarmed'))
    return 'failed';
  return goal.phase === 'complete' ? 'completed' : 'unknown';
}

// Agent 离开注册表或投影停止时，服务可能抛错。隔离单项读取，不记录异常原文。
function readOptional<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function observeTurns(
  ctx: Context,
  publish: (event: HarnessObservation) => void,
  fields: (
    session: Session,
    turn: number,
  ) => Pick<HarnessObservation, 'sessionId' | 'sessionCreatedAt' | 'turn' | 'observation'>,
  readTurn?: (session: Session) => number | undefined,
) {
  const active = new WeakMap<Session, { turn: number; hadError: boolean }>();
  const fallbackClosed = new WeakSet<Session>();
  const pending = new Map<Session, Pending>();
  // 子代理 idle 后还要异步落盘、释放资源并唤醒父代理，最后才发布 subagent/end。
  const runs = new Map<string, SessionId>();
  let scheduled = false;

  function turnOf(session: Session): number | undefined {
    if (fallbackClosed.has(session)) return undefined;
    return active.get(session)?.turn ?? readTurn?.(session);
  }

  function hasDescendant(session: Session, agents?: Agents): boolean {
    function belongsToTree(id: SessionId | undefined): boolean {
      const visited = new Set<SessionId>();
      while (id !== undefined && !visited.has(id)) {
        if (id === session.id) return true;
        visited.add(id);
        const header = (ctx.sessions.get(id) ?? agents?.get?.(id)?.session)?.header;
        id = header?.origin === 'subagent' ? header.parentSession : undefined;
      }
      return false;
    }
    for (const parent of runs.values()) {
      if (belongsToTree(parent)) return true;
    }
    const children = readOptional(() => agents?.list?.()) ?? [];
    return children.some(
      (child) =>
        child.session !== session &&
        child.session.header.origin === 'subagent' &&
        (child.status === 'running' || readOptional(() => turnOf(child.session)) !== undefined) &&
        belongsToTree(child.session.header.parentSession),
    );
  }

  function continuation(session: Session, idleAgent?: Agent) {
    const agents: Agents | undefined = ctx.get('agents');
    const agent = idleAgent ?? readOptional(() => agents?.get?.(session.id));
    const goals: Goals | undefined = ctx.get('goals');
    const goal = agent && readOptional(() => goals?.get?.(agent));
    const armed = goal?.phase === 'active' && goal.activation === 'armed';
    const jobs: Jobs | undefined = ctx.get('jobs');
    const blocked =
      armed ||
      readOptional(() => agent?.inbox?.hasPending) ||
      hasDescendant(session, agents) ||
      readOptional(() =>
        jobs
          ?.list?.(session.id)
          .some(
            (job) =>
              job.owner === session.id && (job.status === 'running' || job.status === 'stopping'),
          ),
      );
    return { blocked, armed, goal, running: agent?.status === 'running' };
  }

  function fallback(session: Session, cause: 'idle' | 'disposed') {
    const current = active.get(session);
    if (!current) return;
    active.delete(session);
    pending.delete(session);
    fallbackClosed.add(session);
    publish({
      ...fields(session, current.turn),
      type: 'turn/end',
      time: Date.now(),
      observationId: `turn-fallback:${current.turn}:${cause}`,
      outcome: current.hadError ? 'failed' : cause === 'disposed' ? 'interrupted' : 'unknown',
    });
    recheck();
  }

  // 同次分发的其他监听器可能先 followup/steer。只在微任务中重读最新状态。
  function recheck() {
    if (scheduled || pending.size === 0) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      for (const [session, item] of pending) {
        const state = continuation(session, item.kind === 'idle' ? item.agent : undefined);
        if (item.kind === 'end' && state.armed) item.trackedGoal = true;
        if (state.blocked || state.running) continue;
        pending.delete(session);
        if (item.kind === 'idle') fallback(session, 'idle');
        else
          publish(
            item.trackedGoal ? { ...item.event, outcome: goalOutcome(state.goal) } : item.event,
          );
      }
    });
  }

  const on = ctx.on.bind(ctx) as <K extends keyof HostEvents>(
    name: K,
    listener: (payload: HostEvents[K]) => void,
    options: { global: true },
  ) => () => boolean;
  const off = [
    on(
      'agent/error',
      ({ agent, turn }) => {
        const current = active.get(agent.session);
        if (current && current.turn === turn) current.hadError = true;
      },
      { global: true },
    ),
    on(
      'agent/status',
      ({ agent, status }) => {
        if (status === 'idle' && active.has(agent.session))
          pending.set(agent.session, { kind: 'idle', agent });
        recheck();
      },
      { global: true },
    ),
    on(
      'agent/disposed',
      ({ agent }) => {
        fallback(agent.session, 'disposed');
        recheck();
      },
      { global: true },
    ),
    on('goal/changed', recheck, { global: true }),
    on('goal/activation-changed', recheck, { global: true }),
    on(
      'subagent/start',
      ({ runId, parentSessionId }) => {
        runs.set(runId, parentSessionId);
      },
      { global: true },
    ),
    on(
      'subagent/end',
      ({ runId }) => {
        runs.delete(runId);
        recheck();
      },
      { global: true },
    ),
  ];
  const jobObserver = ctx.inject(['jobs'], (child) => {
    const jobs: Jobs | undefined = child.get('jobs');
    const events = jobs?.events;
    if (typeof events?.subscribe !== 'function') return;
    const unsubscribe = readOptional(() =>
      events.subscribe({ owners: 'scope' }, (event) => {
        if (event.type === 'settled' || event.type === 'removed') recheck();
      }),
    );
    return () => {
      unsubscribe?.();
      recheck();
    };
  });

  return {
    ready: ctx.get('jobs') === undefined ? undefined : Promise.resolve(jobObserver),
    turnOf,
    recheck,
    start(session: Session, turn: number) {
      pending.delete(session);
      fallbackClosed.delete(session);
      active.set(session, { turn, hadError: false });
    },
    end(session: Session, event: HarnessObservation) {
      if (active.get(session)?.turn === event.turn) {
        active.delete(session);
        pending.delete(session);
      }
      if (event.outcome === 'completed') {
        const { blocked, armed } = continuation(session);
        if (blocked) {
          pending.set(session, { kind: 'end', event, trackedGoal: armed });
          return;
        }
      }
      publish(event);
      recheck();
    },
    dispose() {
      for (const remove of off) remove();
      pending.clear();
      runs.clear();
      return jobObserver.dispose();
    },
  };
}
