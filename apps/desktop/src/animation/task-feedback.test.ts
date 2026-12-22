import { expect, it } from 'vitest';
import { TaskFeedback } from './task-feedback';

it.each(['waiting', 'review'])('%s 先招呼，等候时持续保持疑惑，并定期轻催', (state) => {
  const feedback = new TaskFeedback();
  expect(feedback.sample(state, 0)).toMatchObject({
    clipId: 'ask-call',
    expression: { id: 'confused' },
    particle: 'question',
  });
  expect(feedback.sample(state, 100)?.particle).toBeUndefined();
  expect(feedback.sample(state, 1150)?.clipId).toBe(state);
  expect(feedback.sample(state, 3800)).toMatchObject({
    clipId: state,
    expression: { id: 'confused' },
    particle: 'question',
    lookY: expect.any(Number),
  });
  expect(feedback.sample(state, 6400)).toMatchObject({
    clipId: 'ask-nudge',
    expression: { id: 'surprised' },
    particle: 'sweat',
  });
  expect(feedback.sample(state, 7800)).toMatchObject({
    clipId: state,
    expression: { id: 'confused' },
  });
  expect(feedback.sample(state, 12900)?.clipId).toBe('ask-nudge');
});

it('中断先惊讶再疑惑，失败蹲下后仍然失落', () => {
  const feedback = new TaskFeedback();
  expect(feedback.sample('interrupted', 0)).toMatchObject({
    clipId: 'interrupted',
    expression: { id: 'surprised' },
    particle: 'sweat',
  });
  expect(feedback.sample('interrupted', 510)).toMatchObject({
    clipId: 'interrupted',
    expression: { id: 'confused' },
    particle: 'question',
  });
  feedback.reset();
  expect(feedback.sample('failed', 0)).toMatchObject({
    clipId: 'failed',
    expression: { id: 'sad' },
    particle: 'sweat',
  });
  expect(feedback.sample('failed', 5600)).toMatchObject({
    clipId: 'failed-loop',
    expression: { id: 'sad' },
  });
  expect(feedback.sample('failed', 5700)?.particle).toBeUndefined();
});

it('跳过休眠期间过期的粒子，并允许同一任务重新招呼', () => {
  const feedback = new TaskFeedback();
  feedback.sample('waiting', 0);
  expect(feedback.sample('waiting', 3500)?.particle).toBeUndefined();
  feedback.reset();
  expect(feedback.sample('waiting', 0)?.particle).toBe('question');
});
