import { expect, it } from 'vitest';
import { IDLE_ACTIONS } from '../animation/idle-actions';
import type { IdleActionId } from '../types';
import {
  IDLE_ACTION_MURMURS,
  IdleMurmurController,
  PET_PERSONA_MURMURS,
  TIME_PERIOD_MURMURS,
  murmurDurationMs,
  timePeriodForHour,
} from './idle-murmurs';

it('覆盖全部 18 种待机动作并各自提供充足的碎碎念池', () => {
  const actionIds = Object.keys(IDLE_ACTIONS) as IdleActionId[];
  expect(actionIds).toHaveLength(18);
  for (const id of actionIds) {
    const lines = IDLE_ACTION_MURMURS[id];
    expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(new Set(lines).size).toBe(lines.length);
  }
  const deepLines = actionIds.filter((id) => IDLE_ACTIONS[id].onlyPets?.includes('deep-3d'))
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
  const dragonLine = personaController.pickLine('daydream', 'chatgpt-dragon-3d', new Date(2026, 5, 1, 10, 0));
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

it.each(['chatgpt-dragon-3d', 'nero-padoru-3d', 'dark-angel-3d', 'deep-3d', 'mio-3d'])('%s 依次抽取五条专属碎碎念', (id) => {
  const controller = new IdleMurmurController(() => 0);
  const lines = PET_PERSONA_MURMURS[id];
  expect(lines).toHaveLength(5);
  expect(lines.map(() => controller.pickLine('daydream', id))).toEqual(lines);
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
