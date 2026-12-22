import { Context } from '@deepseek-ai/cordis';
import SessionStore, {
  SessionId,
  type Session,
  type TurnEndReason,
} from '@deepseek-ai/dsh-session';
import { expect, it, onTestFinished } from 'vitest';
import { harnessIdentity, toPetEvents, type HarnessObservation } from '../src/events.js';
import { observeHost } from '../src/host-observer.js';

type Goal = { phase: string; activation: string };
type JobListener = (event: { type: string }) => void;

async function setup() {
  const ctx = new Context();
  await ctx.plugin(SessionStore);
  onTestFinished(async () => {
    await ctx.fiber.dispose();
  });
  const emit = ctx.emit.bind(ctx) as (name: string, payload: object) => void;
  const agents = new Map<
    string,
    { session: Session; status: string; inbox: { hasPending: boolean } }
  >();
  function create(id: string, parent?: string, fork = false) {
    const session = ctx.sessions.create(SessionId(id), {
      meta: parent
        ? { parentSession: SessionId(parent), origin: fork ? undefined : 'subagent' }
        : {},
    });
    const agent = { id: session.id, session, status: 'idle', inbox: { hasPending: false } };
    agents.set(id, agent);
    return agent;
  }
  const parent = create('parent');
  const { session } = parent;
  const goals = new Map<object, Goal>();
  const jobs: { owner?: string; status: string }[] = [];
  const listeners = new Set<JobListener>();
  ctx.provide('agents', { get: (id: string) => agents.get(id), list: () => [...agents.values()] });
  ctx.provide('goals', { get: (agent: object) => goals.get(agent) });
  ctx.provide('jobs', {
    list: () => jobs,
    events: {
      subscribe(_filter: unknown, listener: JobListener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  });
  const seen: HarnessObservation[] = [];
  const observer = observeHost(ctx, (event) => {
    seen.push(event);
  });
  await observer.ready;
  const ends = () =>
    seen.filter((event) => event.sessionId === session.id && event.type === 'turn/end');
  function status(agent: typeof parent, status: string) {
    agent.status = status;
    emit('agent/status', { agent, status });
  }
  function start(turn = 1) {
    status(parent, 'running');
    session.append('turn/start', { turn });
  }
  const finish = (turn = 1) => session.append('turn/end', { turn, reason: { kind: 'completed' } });
  function jobEvent(type: string) {
    for (const listener of listeners) listener({ type });
  }
  return {
    ctx,
    parent,
    session,
    agents,
    create,
    goals,
    jobs,
    listeners,
    jobEvent,
    observer,
    emit,
    status,
    start,
    finish,
    ends,
    seen,
  };
}

it.each([
  ['completed', 'completed'],
  ['max-tokens', 'failed'],
  ['blocked', 'failed'],
  ['error', 'failed'],
  ['aborted', 'interrupted'],
  ['interrupted', 'interrupted'],
  ['forked', 'interrupted'],
  ['extension', 'unknown'],
])('turn/end %s 同步映射为 %s，不转发原始原因', async (kind, outcome) => {
  const { session, start, ends } = await setup();
  start();
  const reason: TurnEndReason =
    kind === 'error'
      ? { kind, error: { message: '私密错误', code: 'UNKNOWN' } }
      : kind === 'aborted'
        ? { kind, reason: { kind: 'legacy' } }
        : ({ kind } as TurnEndReason);
  const event = session.append('turn/end', { turn: 1, reason });
  expect(ends()).toMatchObject([{ turn: 1, outcome, seq: event.seq, time: event.time }]);
  expect(JSON.stringify(ends())).not.toContain('私密错误');
});

it('排队消息直接开启下一轮，丢弃上轮结束且不等待 idle 才发布最后一轮', async () => {
  const { parent, session, start, finish, ends, status } = await setup();
  start();
  parent.inbox.hasPending = true;
  finish();
  expect(ends()).toEqual([]);
  parent.inbox.hasPending = false;
  session.append('turn/start', { turn: 2 });
  finish(2);
  expect(ends()).toMatchObject([{ turn: 2, seq: 3, outcome: 'completed' }]);
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toHaveLength(1);
});

it.each([
  ['complete', 'completed'],
  ['blocked', 'failed'],
  ['paused', 'interrupted'],
  ['clear', 'interrupted'],
  ['active', 'failed'],
])('自动目标跨轮等待，最终 %s 修正最后一条真实结束为 %s', async (phase, outcome) => {
  const { parent, session, start, finish, ends, goals, emit, status } = await setup();
  const proof = {
    version: 2,
    firstLiveSequence: 0,
    generation: 1,
    recoveredEventCount: 0,
    ancestors: [],
    streamId: '11111111-1111-4111-8111-111111111111',
    epochId: '22222222-2222-4222-8222-222222222222',
  };
  Object.defineProperty(session, 'observationRecovery', { value: proof });
  goals.set(parent, { phase: 'active', activation: 'armed' });
  start();
  finish();
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  start(2);
  const end = finish(2);
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  if (phase === 'clear') goals.delete(parent);
  else goals.set(parent, { phase, activation: 'disarmed' });
  if (phase === 'active') emit('goal/activation-changed', { sessionId: session.id });
  else if (phase === 'clear')
    (session.append as (name: string, data: object) => void)('goal/change', { operation: 'clear' });
  else emit('goal/changed', { agent: parent });
  expect(ends()).toEqual([]);
  await Promise.resolve();
  expect(ends()).toMatchObject([
    { turn: 2, seq: end.seq, time: end.time, observation: proof, outcome },
  ]);
});

it('后代、归属任务依次结束，忽略普通分叉、循环及无关任务', async () => {
  const { parent, create, start, finish, ends, status, jobs, jobEvent } = await setup();
  create('child', 'parent');
  const grandchild = create('grandchild', 'child');
  create('fork', 'parent', true).status = 'running';
  create('cycle1', 'cycle2').status = 'running';
  create('cycle2', 'cycle1');
  jobs.push({ owner: 'other', status: 'running' }, { status: 'running' });
  start();
  status(grandchild, 'running');
  const end = finish();
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  const job = { owner: 'parent', status: 'stopping' };
  jobs.push(job);
  status(grandchild, 'idle');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  jobs.pop();
  jobEvent('removed');
  await Promise.resolve();
  expect(ends()).toMatchObject([{ seq: end.seq, turn: 1, outcome: 'completed' }]);
});

it('子代理有未结束回合时阻断，即使状态尚未更新', async () => {
  const { parent, create, start, finish, ends, status } = await setup();
  const child = create('child', 'parent');
  child.session.append('turn/start', { turn: 1 });
  start();
  finish();
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  child.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await Promise.resolve();
  expect(ends()).toMatchObject([{ turn: 1, outcome: 'completed' }]);
});

it('子代理 idle 和释放后仍等待已发布的执行结束，父代理被唤醒时取消暂存', async () => {
  const { parent, agents, create, start, finish, ends, emit, status } = await setup();
  const child = create('child', 'parent');
  const run = { runId: 'run', id: child.id, parentSessionId: parent.id, local: true };
  emit('subagent/start', run);
  status(child, 'running');
  start();
  finish();
  status(parent, 'idle');
  status(child, 'idle');
  await Promise.resolve();
  agents.delete(child.id);
  emit('agent/disposed', { agent: child });
  await Promise.resolve();
  expect(ends()).toEqual([]);
  emit('subagent/end', run);
  status(parent, 'running');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  start(2);
  finish(2);
  expect(ends()).toMatchObject([{ turn: 2 }]);
});

it.each([true, false])('后台任务 settled 后让同级监听器先唤醒父代理，唤醒为 %s', async (wake) => {
  const { parent, jobs, listeners, jobEvent, start, finish, ends, status } = await setup();
  const job = { owner: 'parent', status: 'running' };
  jobs.push(job);
  start();
  finish();
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  listeners.add(() => {
    if (wake) status(parent, 'running');
  });
  job.status = 'completed';
  jobEvent('settled');
  expect(ends()).toEqual([]);
  await Promise.resolve();
  if (wake) {
    expect(ends()).toEqual([]);
    start(2);
    finish(2);
  }
  expect(ends()).toMatchObject([{ turn: wake ? 2 : 1, outcome: 'completed' }]);
});

it.each([
  ['idle', false, 'unknown'],
  ['idle', true, 'failed'],
  ['disposed', false, 'interrupted'],
  ['disposed', true, 'failed'],
] as const)(
  '缺失结束时 %s 兜底，错误标记 %s，结果 %s 且没有日志位置',
  async (cause, hadError, outcome) => {
    const { parent, start, ends, emit, status } = await setup();
    start();
    emit('agent/error', {
      agent: parent,
      turn: hadError ? 1 : 0,
      get error() {
        throw Error('不得访问错误');
      },
    });
    if (cause === 'idle') status(parent, 'idle');
    else emit('agent/disposed', { agent: parent });
    await Promise.resolve();
    expect(ends()).toMatchObject([{ turn: 1, outcome, observationId: `turn-fallback:1:${cause}` }]);
    expect(ends()[0]).not.toHaveProperty('seq');
    const [wire] = toPetEvents(ends()[0]!, harnessIdentity(ends()[0]!, 'install'));
    expect(wire).not.toHaveProperty('sequence');
    expect(wire).not.toHaveProperty('upstreamEventId');
    emit('agent/disposed', { agent: parent });
    await Promise.resolve();
    expect(ends()).toHaveLength(1);
  },
);

it('idle 兜底同样等待 inbox 和任务，真实结束优先且错误标记不跨回合', async () => {
  const { parent, start, finish, ends, emit, status, jobs, jobEvent } = await setup();
  start();
  emit('agent/error', { agent: parent, turn: 1 });
  status(parent, 'idle');
  finish();
  await Promise.resolve();
  expect(ends()).toMatchObject([{ turn: 1, outcome: 'completed', seq: 1 }]);
  start(2);
  parent.inbox.hasPending = true;
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toHaveLength(1);
  parent.inbox.hasPending = false;
  jobs.push({ owner: parent.id, status: 'running' });
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toHaveLength(1);
  jobs.pop();
  jobEvent('settled');
  await Promise.resolve();
  expect(ends()).toMatchObject([{ turn: 1 }, { turn: 2, outcome: 'unknown' }]);
});

it('手动释放取消已排队复查，移除宿主监听器与任务订阅', async () => {
  const { parent, start, finish, status, observer, listeners, seen, emit } = await setup();
  expect(listeners.size).toBe(1);
  start();
  parent.inbox.hasPending = true;
  finish();
  parent.inbox.hasPending = false;
  status(parent, 'idle');
  await observer.dispose();
  expect(listeners.size).toBe(0);
  start(2);
  emit('agent/disposed', { agent: parent });
  await Promise.resolve();
  expect(seen.map((event) => event.type)).toEqual(['turn/start']);
});

it('可选任务服务在观察器之后挂载、卸载，仍能解除暂存', async () => {
  const ctx = new Context();
  await ctx.plugin(SessionStore);
  onTestFinished(async () => {
    await ctx.fiber.dispose();
  });
  const seen: HarnessObservation[] = [];
  const observer = observeHost(ctx, (event) => {
    seen.push(event);
  });
  await observer.ready;
  const session = ctx.sessions.create(SessionId('late'));
  const listeners = new Set<JobListener>();
  const service = await ctx.plugin((child) => {
    child.provide('jobs', {
      list: () => [{ owner: session.id, status: 'running' }],
      events: {
        subscribe(_filter: unknown, listener: JobListener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
    });
  });
  await expect.poll(() => listeners.size).toBe(1);
  session.append('turn/start', { turn: 1 });
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  expect(seen.map((event) => event.type)).toEqual(['turn/start']);
  await service.dispose();
  expect(listeners.size).toBe(0);
  expect(seen.map((event) => event.type)).toEqual(['turn/start', 'turn/end']);
  await observer.dispose();
});

it('可选服务的读取失败不泄露原文，也不阻止正常回合同步结束', async () => {
  const ctx = new Context();
  await ctx.plugin(SessionStore);
  onTestFinished(async () => {
    await ctx.fiber.dispose();
  });
  const unavailable = () => {
    throw Error('私密异常');
  };
  ctx.provide('agents', { get: unavailable, list: unavailable });
  ctx.provide('jobs', { list: unavailable });
  const seen: HarnessObservation[] = [];
  const observer = observeHost(ctx, (event) => {
    seen.push(event);
  });
  await observer.ready;
  const session = ctx.sessions.create(SessionId('unavailable'));
  session.append('turn/start', { turn: 1 });
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  expect(seen.map((event) => event.type)).toEqual(['turn/start', 'turn/end']);
  expect(JSON.stringify(seen)).not.toContain('私密异常');
  await observer.dispose();
});

it('仅收到 subagent/end 也会复查，非成功结束不受其他阻断项影响', async () => {
  const { parent, create, start, finish, ends, emit, status, session } = await setup();
  const child = create('child', 'parent');
  child.status = 'running';
  start();
  finish();
  status(parent, 'idle');
  await Promise.resolve();
  expect(ends()).toEqual([]);
  child.status = 'idle';
  emit('subagent/end', { id: child.id, parentSessionId: parent.id, runId: 'already-running' });
  await Promise.resolve();
  expect(ends()).toMatchObject([{ turn: 1, outcome: 'completed' }]);
  start(2);
  parent.inbox.hasPending = true;
  session.append('turn/end', { turn: 2, reason: { kind: 'blocked' } });
  expect(ends()).toMatchObject([{ turn: 1 }, { turn: 2, outcome: 'failed' }]);
});
