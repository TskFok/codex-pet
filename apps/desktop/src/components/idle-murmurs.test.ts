import { expect, it } from 'vitest';
import { IDLE_ACTIONS, petExclusiveIdleActions } from '../animation/idle-actions';
import type { IdleActionId } from '../types';
import {
  IDLE_ACTION_MURMURS,
  IdleMurmurController,
  PET_PERSONA_MURMURS,
  PET_TIME_PERIOD_MURMURS,
  TIME_PERIOD_MURMURS,
  murmurDurationMs,
  timePeriodForHour,
} from './idle-murmurs';

it('覆盖全部 23 种待机动作并各自提供充足的碎碎念池', () => {
  const actionIds = Object.keys(IDLE_ACTIONS) as IdleActionId[];
  expect(actionIds).toHaveLength(23);
  for (const id of actionIds) {
    const lines = IDLE_ACTION_MURMURS[id];
    expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(new Set(lines).size).toBe(lines.length);
  }
  const deepLines = actionIds
    .filter((id) => IDLE_ACTIONS[id].onlyPets?.includes('deep-3d'))
    .flatMap((id) => IDLE_ACTION_MURMURS[id]);
  expect(new Set(deepLines).size).toBe(deepLines.length);
});

it('按本地小时准确划分时段，并根据句长缩放气泡停留时间', () => {
  expect(timePeriodForHour(6)).toBe('early-morning');
  expect(timePeriodForHour(9)).toBe('morning');
  expect(timePeriodForHour(12)).toBe('noon');
  expect(timePeriodForHour(15)).toBe('afternoon');
  expect(timePeriodForHour(18)).toBe('evening');
  expect(timePeriodForHour(21)).toBe('night');
  expect(timePeriodForHour(2)).toBe('late-night');
  expect(timePeriodForHour(23)).toBe('late-night');

  expect(murmurDurationMs('伸个懒腰~')).toBe(3400);
  const longText = '今天桌面好安静呀，我去右边巡逻一圈顺便伸个大大的懒腰，等你忙完随时叫我~';
  expect(murmurDurationMs(longText)).toBeGreaterThan(3400);
  expect(murmurDurationMs(longText)).toBeLessThanOrEqual(6500);
});

it('支持内置宠物专属人设、时段碎碎念与防重复历史', () => {
  const personaDraws = [0.05, 0];
  const personaController = new IdleMurmurController(() => personaDraws.shift() ?? 0.5);
  const dragonLine = personaController.pickLine(
    'daydream',
    'chatgpt-dragon-3d',
    new Date(2026, 5, 1, 10, 0),
  );
  expect(PET_PERSONA_MURMURS['chatgpt-dragon-3d']).toContain(dragonLine);

  const timeDraws = [0.25, 0];
  const timeController = new IdleMurmurController(() => timeDraws.shift() ?? 0.5);
  const noonLine = timeController.pickLine('stretch', 'custom-pet', new Date(2026, 5, 1, 12, 30));
  expect(TIME_PERIOD_MURMURS.noon).toContain(noonLine);

  // 连续抽取动作碎碎念时，不会重复刚说过的句子
  const antiRepeat = new IdleMurmurController(() => 0.5);
  const seen = new Set<string>();
  for (let i = 0; i < IDLE_ACTION_MURMURS.stretch.length; i++) {
    seen.add(antiRepeat.pickLine('stretch', 'custom-pet', new Date(2026, 5, 1, 15, 0)));
  }
  expect(seen.size).toBe(IDLE_ACTION_MURMURS.stretch.length);
});

it.each(['chatgpt-dragon-3d', 'nero-padoru-3d', 'dark-angel-3d', 'deep-3d'])(
  '%s 依次抽取五条专属碎碎念',
  (id) => {
    const controller = new IdleMurmurController(() => 0);
    const lines = PET_PERSONA_MURMURS[id]!;
    expect(lines).toHaveLength(5);
    expect(lines.map(() => controller.pickLine('daydream', id))).toEqual(lines);
  },
);

it('Mio 依次抽取 12 条人设词和 40 条不重复的专属动作词', () => {
  const persona = new IdleMurmurController(() => 0);
  const lines = PET_PERSONA_MURMURS['mio-3d']!;
  expect(lines).toHaveLength(12);
  expect(new Set(lines).size).toBe(12);
  expect(lines.map(() => persona.pickLine('daydream', 'mio-3d'))).toEqual(lines);

  const actions = new IdleMurmurController(() => 0.5);
  const seen: string[] = [];
  for (const id of petExclusiveIdleActions('mio-3d')) {
    const pool = IDLE_ACTION_MURMURS[id];
    expect(pool).toHaveLength(8);
    const draws = pool.map(() => actions.pickLine(id, 'mio-3d'));
    expect(new Set(draws)).toEqual(new Set(pool));
    seen.push(...draws);
  }
  expect(new Set(seen).size).toBe(40);
});

it('Mio 的七个时段各使用三条问候，未配置宠物沿用通用词池', () => {
  const seen: string[] = [];
  for (const hour of [6, 9, 12, 15, 18, 21, 23]) {
    const date = new Date(2026, 5, 1, hour);
    const period = timePeriodForHour(hour);
    const controller = new IdleMurmurController(() => 0.25);
    const pool = PET_TIME_PERIOD_MURMURS['mio-3d']![period];
    expect(pool).toHaveLength(3);
    const draws = pool.map(() => controller.pickLine('stretch', 'mio-3d', date));
    expect(new Set(draws)).toEqual(new Set(pool));
    seen.push(...draws);
    for (const petId of ['deep-3d', 'chatgpt-dragon-3d', 'custom-pet']) {
      expect(TIME_PERIOD_MURMURS[period]).toContain(controller.pickLine('stretch', petId, date));
    }
    expect(IDLE_ACTION_MURMURS.stretch).toContain(controller.pickLine('stretch', 'mio-3d', date));
  }
  expect(new Set(seen).size).toBe(21);
});

it('未启用 DeepSeek 时首次待机即轻声开口，启用 DeepSeek 或已有气泡时礼貌避让并遵守冷却', () => {
  const local = new IdleMurmurController(() => 0.5);
  // 有其他临时气泡展示时不打断
  expect(
    local.trySpeak('stretch', 'yueying-cape-dancer', 1_000, {
      autonomyActive: false,
      hasVisibleEphemeral: true,
    }),
  ).toBeUndefined();

  // 无 DeepSeek 时首次待机即可吐出一句碎碎念
  const first = local.trySpeak('stretch', 'yueying-cape-dancer', 2_000, {
    autonomyActive: false,
    hasVisibleEphemeral: false,
  });
  expect(first?.text).toBeTruthy();

  // 冷却期内（10~18s，0.5 对应 14s）不再发言
  expect(
    local.trySpeak('doze', 'yueying-cape-dancer', 15_999, {
      autonomyActive: false,
      hasVisibleEphemeral: false,
    }),
  ).toBeUndefined();
  expect(
    local.trySpeak('doze', 'yueying-cape-dancer', 16_000, {
      autonomyActive: false,
      hasVisibleEphemeral: false,
    })?.text,
  ).toBeTruthy();

  // 外部发言刷新冷却
  local.noteExternalSpeech(17_000, false);
  expect(
    local.trySpeak('hum-sway', 'yueying-cape-dancer', 30_999, {
      autonomyActive: false,
      hasVisibleEphemeral: false,
    }),
  ).toBeUndefined();

  // DeepSeek 开启时先让出 24~36s 窗口（0.5 对应 30s），久未发言再补位
  const withAutonomy = new IdleMurmurController(() => 0.5);
  expect(
    withAutonomy.trySpeak('daydream', 'yueying-cape-dancer', 5_000, {
      autonomyActive: true,
      hasVisibleEphemeral: false,
    }),
  ).toBeUndefined();
  expect(
    withAutonomy.trySpeak('daydream', 'yueying-cape-dancer', 34_999, {
      autonomyActive: true,
      hasVisibleEphemeral: false,
    }),
  ).toBeUndefined();
  expect(
    withAutonomy.trySpeak('daydream', 'yueying-cape-dancer', 35_000, {
      autonomyActive: true,
      hasVisibleEphemeral: false,
    })?.text,
  ).toBeTruthy();
});
