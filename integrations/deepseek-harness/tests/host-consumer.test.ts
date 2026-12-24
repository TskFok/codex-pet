import { Context } from '@deepseek-ai/cordis';
import SessionStore, { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval/types';
import { ToolCallId, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { beforeAll, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as plugin from '../src/index.js';
import type { EventEnvelope } from '../src/events.js';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const consumerTestArgs = ['test', '--locked', '-p', 'pet-core', '--test', 'harness_consumer'];
// 冷编译耗时取决于机器，放在用例之外，不占用例时限。同步子进程会阻塞事件循环，
// Vitest 的超时无法打断它，因此每次调用都要自带 timeout，否则 cargo 卡住时会无限等待。
beforeAll(() => {
  for (const args of [
    ['build', '--locked', '-q', '-p', 'pet-bridge'],
    [...consumerTestArgs, '--no-run'],
  ])
    execFileSync('cargo', args, { cwd: root, stdio: 'pipe', timeout: 290_000 });
}, 600_000);
it('正式SDK正常保存恢复→Host插件→真实Rust bridge→SessionStore，含投递乱序', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'harness-consumer-'));
  const probe = join(temporary, 'probe');
  const config = {
    bridgePath: join(
      root,
      'target',
      'debug',
      process.platform === 'win32' ? 'pet-bridge.exe' : 'pet-bridge',
    ),
    probeDir: probe,
    installationId: '11111111-1111-4111-8111-111111111111',
  };
  async function context() {
    const ctx = new Context();
    await ctx.plugin(SessionStore);
    await ctx.plugin(SessionProjectionRegistry);
    await ctx.plugin(plugin, config);
    return ctx;
  }
  const ctx = await context();
  const s = ctx.sessions.create(SessionId('child'), {
    meta: { origin: 'subagent', parentSession: SessionId('parent') },
  });
  s.append('turn/start', { turn: 1 });
  for (const id of ['a', 'b'])
    s.append('approval/asked', { id: ApprovalRequestId(id), toolName: 'tool' });
  s.append('approval/decided', { id: ApprovalRequestId('a'), outcome: 'cancelled' });
  s.append('tool/call', {
    turn: 1,
    step: 1,
    callId: ToolCallId('q1'),
    name: 'ask_user_question',
    arguments: '{}',
  });
  await ctx
    .waterfall(
      'user-questions/request',
      {
        agent: { id: s.id },
        questions: [{ id: 'q', question: '测试问题' }],
        wait: { callId: ToolCallId('q1'), timed: true },
      },
      async () => {
        throw Object.assign(Error('timeout'), { code: 'ASK_TIMED_OUT' });
      },
    )
    .catch(() => {});
  s.append(
    'tool/result',
    {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: ToolCallId('q1'),
        content: [{ type: 'text', text: '{"pending":true}' }],
        isError: false,
      }),
    },
    { surfaceOp: 'append' },
  );
  s.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  const seed = s.snapshotEvents(),
    header = s.header;
  await ctx.fiber.dispose();
  const next = await context();
  const resumed = Session.fromRestore(
    header.id,
    seed,
    header,
    SessionLogOffset(0),
    'shared-frozen',
  );
  next.sessions.enter(resumed);
  next.sessions.announce(resumed);
  resumed.append('turn/start', { turn: 2 });
  resumed.append('approval/asked', { id: ApprovalRequestId('c'), toolName: 'tool' });
  resumed.append(
    'user/message',
    createUserMessage({
      source: { kind: 'user-question-reply', callId: ToolCallId('q1'), outcome: 'answered' },
      content: [],
    }),
    { surfaceOp: 'append' },
  );
  resumed.append('approval/decided', { id: ApprovalRequestId('c'), outcome: 'allowed-once' });
  const abort = new AbortController();
  const gate = Promise.withResolvers<{ answers: [] }>();
  const wait = next.waterfall(
    'user-questions/request',
    { agent: { id: resumed.id }, questions: [], signal: abort.signal },
    () => gate.promise,
  );
  abort.abort();
  gate.resolve({ answers: [] });
  await wait;
  await next.fiber.dispose();
  const values: EventEnvelope[] = await Promise.all(
    (await readdir(probe))
      .filter((p) => p.endsWith('.json'))
      .map(async (name) => JSON.parse(await readFile(join(probe, name), 'utf8'))),
  );
  expect(values).toHaveLength(12);
  const pick = (type: string, turn: string, request?: string) => {
    const value = values.find(
      (e) =>
        e.kind.type === type &&
        e.turnId === turn &&
        (request === undefined || ('requestId' in e.kind && e.kind.requestId === request)),
    );
    expect(value).toBeDefined();
    return value!;
  };
  const q2 = values.find(
    (e) => e.turnId === '2' && e.kind.type === 'attention_requested' && e.kind.reason === 'answer',
  );
  expect(q2?.kind.type).toBe('attention_requested');
  const q2Id = q2?.kind.type === 'attention_requested' ? q2.kind.requestId : '';
  const events = [
    pick('turn_started', '1'),
    pick('attention_requested', '1', 'a'),
    pick('attention_requested', '1', 'b'),
    pick('attention_resolved', '1', 'a'),
    pick('attention_requested', '1', 'question:q1'),
    pick('turn_ended', '1'),
    pick('turn_started', '2'),
    pick('attention_requested', '2', 'c'),
    pick('attention_resolved', '1', 'question:q1'),
    pick('attention_resolved', '2', 'c'),
    q2!,
    pick('attention_resolved', '2', q2Id),
  ];
  const fixture = join(temporary, 'events.json');
  await writeFile(fixture, JSON.stringify(events, null, 2) + '\n');
  if (process.env.PET_HARNESS_CAPTURE)
    await writeFile(process.env.PET_HARNESS_CAPTURE, JSON.stringify(events, null, 2) + '\n');
  const output = execFileSync('cargo', consumerTestArgs, {
    cwd: root,
    env: { ...process.env, PET_HARNESS_EVENTS: fixture },
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 60_000,
  });
  expect(output).toContain('1 passed');
  await rm(temporary, { recursive: true, force: true });
}, 120000);
