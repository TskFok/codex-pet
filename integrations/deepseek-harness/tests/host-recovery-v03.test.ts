import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import type { QuestionBirths } from '../src/host-births.js';
import type { ObservationGeneration } from '../src/events.js';
import { recoverySnapshot } from '../src/host-recovery.js';

const proof: ObservationGeneration = {
  version: 2,
  firstLiveSequence: 0,
  streamId: '11111111-1111-4111-8111-111111111111',
  epochId: '22222222-2222-4222-8222-222222222222',
  generation: 1,
  recoveredEventCount: 0,
  ancestors: [],
};

const session = { seq: 5, firstLiveSeq: 0 } as unknown as Session;

const births: QuestionBirths = {
  turn: () => 2,
  hasUnsettledPtcDispatch: () => false,
  birth: (_session, id) =>
    id === 'call-1' ? { turn: 2, seq: 3, time: 1000, timed: true } : undefined,
  closed: () => undefined,
};

describe('recoverySnapshot 兼容 DSH 0.3.x getProjections 与停止单元报告', () => {
  it('优先调用 getProjections 并跳过已弃用的 snapshot', () => {
    const getProjections = vi.fn(() => ({
      asOfSeq: 4,
      values: { userQuestions: { active: [{ callId: 'call-1' }], settled: [] } },
      meta: { userQuestions: { seq: 4, stateVersion: 1, registered: true, error: false } },
    }));
    const snapshot = vi.fn(() => {
      throw new Error('0.3.x 宿主下不应回退到已弃用的 snapshot');
    });
    const ctx = { sessionProjections: { getProjections, snapshot } } as unknown as Context;

    const result = recoverySnapshot(ctx, session, proof, births);

    expect(getProjections).toHaveBeenCalledWith(session, ['userQuestions']);
    expect(snapshot).not.toHaveBeenCalled();
    expect(result.recoverySnapshot).toEqual({
      snapshotEventCount: 5,
      running: true,
      timed: [{ requestId: `question:${proof.epochId}:3:call-1`, birthSequence: 3, turnId: '2' }],
    });
  });

  it('0.3.x 投影单元停止（携带 error 或 meta.userQuestions.error）时省略 timed 覆盖范围', () => {
    for (const badView of [
      {
        asOfSeq: 4,
        values: { userQuestions: { active: [{ callId: 'call-1' }], settled: [] } },
        meta: { userQuestions: { seq: 2, stateVersion: 1, registered: true, error: true } },
        error: new Error('stopped'),
      },
      {
        asOfSeq: 4,
        values: { userQuestions: { active: [{ callId: 'call-1' }], settled: [] } },
        meta: { userQuestions: { seq: 2, stateVersion: 1, registered: true, error: true } },
      },
    ]) {
      const ctx = {
        sessionProjections: {
          getProjections: vi.fn(() => badView),
          snapshot: vi.fn(),
        },
      } as unknown as Context;

      const result = recoverySnapshot(ctx, session, proof, births);

      expect(result.recoverySnapshot).toEqual({
        snapshotEventCount: 5,
        running: true,
      });
    }
  });

  it('旧版 0.2.x 宿主缺少 getProjections 时继续回退到 snapshot', () => {
    const snapshot = vi.fn(() => ({
      asOfSeq: 4,
      values: { userQuestions: { active: [{ callId: 'call-1' }], settled: [] } },
    }));
    const ctx = { sessionProjections: { snapshot } } as unknown as Context;

    const result = recoverySnapshot(ctx, session, proof, births);

    expect(snapshot).toHaveBeenCalledWith(session, ['userQuestions']);
    expect(result.recoverySnapshot).toEqual({
      snapshotEventCount: 5,
      running: true,
      timed: [{ requestId: `question:${proof.epochId}:3:call-1`, birthSequence: 3, turnId: '2' }],
    });
  });
});
