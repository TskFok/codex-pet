import { expect, it } from 'vitest';
import { IDLE_ACTIONS, petExclusiveIdleActions } from '../animation/idle-actions';
import { affinityTier, classifyHitZone, PetInteractionController } from './pet-interactions';
import type { PetSnapshot } from '../types';

it('按桌宠底部舞台坐标准确区分摸头、左右侧、身体中部与脚底区域', () => {
  // 窗口 240x440，桌宠舞台 x: [40/240, 200/240], y: [260/440, 440/440]
  expect(classifyHitZone(0.5, 0.68)).toBe('head');
  expect(classifyHitZone(0.25, 0.8)).toBe('body-left');
  expect(classifyHitZone(0.5, 0.8)).toBe('body-center');
  expect(classifyHitZone(0.75, 0.8)).toBe('body-right');
  expect(classifyHitZone(0.5, 0.94)).toBe('feet');
});

it('亲密度等级随互动稳步进阶', () => {
  expect(affinityTier(0)).toBe('初来乍到');
  expect(affinityTier(10)).toBe('渐渐熟络');
  expect(affinityTier(30)).toBe('默契搭档');
  expect(affinityTier(70)).toBe('形影不离');
});

it('单击不同部位触发对应的动作、粒子特效与回应文本', () => {
  const controller = new PetInteractionController({ affinity: 0, interactions: 0, feeds: 0 });
  const ctx = { petName: '夏乌拉' };

  const head = controller.handleClick({ x: 0.5, y: 0.68 }, 1000, ctx);
  expect(head.steps).toEqual([{ state: 'waving' }]);
  expect(head.effect?.kind).toBe('heart');
  expect(head.bubble?.title).toContain('摸摸头');
  expect(head.bubble?.actions).toEqual([]);

  const left = controller.handleClick({ x: 0.25, y: 0.8 }, 2000, ctx);
  expect(left.steps).toEqual([{ state: 'running-right', durationMs: 950 }]);
  expect(left.effect?.kind).toBe('note');

  const right = controller.handleClick({ x: 0.75, y: 0.8 }, 3000, ctx);
  expect(right.steps).toEqual([{ state: 'running-left', durationMs: 950 }]);

  const feet = controller.handleClick({ x: 0.5, y: 0.94 }, 4000, ctx);
  expect(feet.steps).toEqual([{ state: 'jumping' }]);
  expect(feet.effect?.kind).toBe('star');

  const center = controller.handleClick({ x: 0.5, y: 0.8 }, 5000, ctx);
  expect(center.steps).toEqual([{ state: 'waving' }]);
  expect(center.effect?.kind).toBe('sparkle');
  expect(controller.getStats().interactions).toBe(5);
  expect(controller.getStats().affinity).toBe(5);
});

it('双击打开快捷互动面板，三连击触发应援连招，连续猛戳触发眩晕彩蛋与冷却', () => {
  const controller = new PetInteractionController({ affinity: 9, interactions: 4, feeds: 1 });
  const runningSnapshot: PetSnapshot = {
    revision: 1,
    sessions: [
      {
        key: { source: 'codex', installationId: 'i1', sessionId: 's1' },
        status: 'running',
        pending: [],
        unread: false,
        lastEventAtMs: 100,
      },
    ],
    notifications: [],
  };
  const ctx = { petName: '夏乌拉', snapshot: runningSnapshot };

  // 第 1 次点击
  controller.handleClick({ x: 0.5, y: 0.7, clickCount: 1 }, 1000, ctx);
  // 200ms 内第 2 次点击 -> 双击打开快捷互动面板
  const dbl = controller.handleClick({ x: 0.5, y: 0.7, clickCount: 2 }, 1200, ctx);
  expect(dbl.steps).toEqual([{ state: 'jumping' }]);
  expect(dbl.bubble?.actions).toEqual(['pet_feed', 'pet_play', 'pet_notifications']);
  expect(dbl.bubble?.title).toContain('渐渐熟络');
  expect(dbl.bubble?.detail).toContain('1 个会话运行中');

  // 紧接着第 3 次点击 -> 三连击连招
  const triple = controller.handleClick({ x: 0.5, y: 0.7, clickCount: 3 }, 1400, ctx);
  expect(triple.steps).toEqual([{ state: 'running-right', durationMs: 650 }, { state: 'jumping' }]);
  expect(triple.bubble?.title).toContain('三连击');

  // 短时间内连续戳到第 6 次 -> 触发眩晕彩蛋
  controller.handleClick({ x: 0.5, y: 0.7, clickCount: 1 }, 1900, ctx);
  controller.handleClick({ x: 0.5, y: 0.7, clickCount: 1 }, 2400, ctx);
  const dizzy = controller.handleClick({ x: 0.5, y: 0.7, clickCount: 1 }, 2900, ctx);
  expect(dizzy.steps).toEqual([{ state: 'failed' }]);
  expect(dizzy.effect?.kind).toBe('dizzy');
  expect(dizzy.bubble?.title).toContain('转晕啦');

  // 眩晕冷却期内点击不重复触发 failed
  const cooling = controller.handleClick({ x: 0.5, y: 0.7, clickCount: 1 }, 3500, ctx);
  expect(cooling.steps).toBeUndefined();
  expect(cooling.bubble?.title).toContain('缓一缓');
});

it('deep-3d 的演示与玩耍各自轮播专属动作，其他宠物维持原行为', () => {
  const controller = new PetInteractionController({ affinity: 0, interactions: 0, feeds: 0 });
  const context = { petName: 'deepseek', petId: 'deep-3d' };
  const click = { x: 0.5, y: 0.7, shiftKey: true };
  const ids = petExclusiveIdleActions(context.petId);
  expect(ids).toHaveLength(5);
  for (const [index, id] of ids.entries()) {
    const time = index * 5000;
    const showcase = controller.handleClick(click, time, context);
    const play = controller.handleAction('pet_play', time, context);
    expect(showcase).toMatchObject({
      idleAction: id,
      idleActionDurationMs: IDLE_ACTIONS[id].durationMs,
      sound: 'showcase',
    });
    expect(showcase.bubble?.title).toContain(IDLE_ACTIONS[id].label);
    expect(play).toMatchObject({ idleAction: id, sound: 'play' });
    expect(play.bubble?.actions).toContain('pet_play');
    expect(play.bubble?.detail).not.toBe('');
    expect(play.steps).toBeUndefined();
  }
  expect(controller.handleClick(click, 25_000, context).steps?.[0]!.state).toBe('jumping');
  expect(controller.handleAction('pet_play', 25_000, context).idleAction).toBe(ids[0]);
  const dragon = { petName: 'ChatGPT 娘', petId: 'chatgpt-dragon-3d' };
  expect(controller.handleClick(click, 30_000, dragon).steps?.[0]!.state).toBe('jumping');
  expect(controller.handleAction('pet_play', 30_000, dragon).idleAction).toBeUndefined();
});

it('Mio 与 DeepSeek 的 Shift 演示和玩耍进度分别保留', () => {
  const controller = new PetInteractionController({ affinity: 0, interactions: 0, feeds: 0 });
  const mio = { petName: 'Mio', petId: 'mio-3d' };
  const deep = { petName: 'deepseek', petId: 'deep-3d' };
  const click = { x: 0.5, y: 0.7, shiftKey: true };
  const actions = [
    ['mio-zephyr-dance', 'mio_dance'],
    ['mio-flute-serenade', 'mio_flute'],
    ['mio-ring-flourish', 'mio_ring'],
    ['mio-ear-twitch', 'mio_ear'],
    ['mio-diary-jot', 'mio_diary'],
  ] as const;
  expect(petExclusiveIdleActions(mio.petId)).toEqual(actions.map(([id]) => id));
  for (const [index, [id, sound]] of actions.entries()) {
    expect(controller.handleClick(click, index, mio)).toMatchObject({
      idleAction: id,
      idleActionDurationMs: IDLE_ACTIONS[id].durationMs,
      sound,
    });
    if (index === 0) {
      expect(controller.handleClick(click, index, deep).idleAction).toBe('deep-dance');
      expect(controller.handleAction('pet_play', index, deep).idleAction).toBe('deep-dance');
    }
    expect(controller.handleAction('pet_play', index, mio)).toMatchObject({
      idleAction: id,
      idleActionDurationMs: IDLE_ACTIONS[id].durationMs,
      sound,
    });
  }
  expect(controller.handleClick(click, 5, mio).steps?.[0]!.state).toBe('jumping');
  expect(controller.handleAction('pet_play', 5, mio).idleAction).toBe(actions[0][0]);
  expect(controller.handleClick(click, 5, deep).idleAction).toBe('deep-bubble-blow');
  expect(controller.handleAction('pet_play', 5, deep).idleAction).toBe('deep-bubble-blow');
});

it('Mio 的各部位、连击、投喂、落地和贴边都使用专属台词', () => {
  const controller = new PetInteractionController({ affinity: 0, interactions: 0, feeds: 0 });
  const mio = { petName: 'Mio', petId: 'mio-3d' };
  for (const [index, [x, y, line]] of (
    [
      [0.5, 0.68, '耳朵很灵'],
      [0.25, 0.8, '向右滑半步'],
      [0.75, 0.8, '左闪成功'],
      [0.5, 0.94, '短靴也痒'],
      [0.5, 0.8, '并肩守着'],
    ] as const
  ).entries()) {
    expect(controller.handleClick({ x, y }, index * 4000, mio).bubble?.detail).toContain(line);
  }
  const click = { x: 0.5, y: 0.7 };
  expect(controller.handleClick({ ...click, altKey: true }, 20_000, mio).bubble?.detail).toContain(
    '饭团',
  );
  expect(controller.handleAction('pet_feed', 20_100, mio).bubble?.detail).toContain('热汤');
  expect(controller.handleClick({ ...click, clickCount: 3 }, 24_000, mio).bubble?.detail).toContain(
    '羁绊满格',
  );
  for (let i = 1; i <= 4; i++) controller.handleClick(click, 24_000 + i * 200, mio);
  expect(controller.handleClick(click, 25_000, mio).bubble?.detail).toContain('猫耳都跟着打转');
  expect(controller.handleClick(click, 25_200, mio).bubble?.detail).toContain('耳朵还没找准方向');

  expect(controller.handleDragEnd(30_000, mio)?.bubble?.detail).toContain('短靴先着地');
  expect(controller.handleDragEnd(31_000, mio, 'left')?.bubble?.detail).toContain('耳朵要是露了尖');
  expect(controller.handleEdgeClick(click, 32_000, mio).bubble?.detail).toContain('红发卡先露');
  expect(controller.handleEdgeClick(click, 33_000, mio, 'surrender').bubble?.detail).toContain(
    '跳出来陪你',
  );
  expect(controller.handleEdgeRecoil('left', 34_000, mio)?.bubble?.detail).toContain('侧滑一步');
  expect(controller.handleEdgeUndock(35_000, mio).bubble?.detail).toContain('短靴落地');
  const deep = { petName: 'deepseek', petId: 'deep-3d' };
  expect(controller.handleEdgeUndock(36_000, deep).bubble?.detail).toContain('小鲸鱼');
  expect(controller.handleClick({ ...click, altKey: true }, 36_000, deep).bubble?.detail).toContain(
    '点心',
  );
});

it('支持 Alt 快捷投喂、Shift 动作轮播、面板按钮动作及拖拽放置反馈', () => {
  const controller = new PetInteractionController({ affinity: 0, interactions: 0, feeds: 0 });
  const ctx = { petName: '夏乌拉' };

  const altFeed = controller.handleClick({ x: 0.5, y: 0.6, altKey: true }, 1000, ctx);
  expect(altFeed.steps).toEqual([{ state: 'jumping' }]);
  expect(altFeed.effect?.kind).toBe('snack');
  expect(controller.getStats()).toEqual({ affinity: 2, interactions: 1, feeds: 1 });

  const shift1 = controller.handleClick({ x: 0.5, y: 0.6, shiftKey: true }, 1500, ctx);
  const shift2 = controller.handleClick({ x: 0.5, y: 0.6, shiftKey: true }, 2000, ctx);
  expect(shift1.steps?.[0]!.state).toBe('jumping');
  expect(shift2.steps?.[0]!.state).toBe('waving');
  expect(shift2.bubble?.detail).toContain('招手');

  const feedBtn = controller.handleAction('pet_feed', 2500, ctx);
  expect(feedBtn.steps).toEqual([{ state: 'jumping' }]);
  expect(feedBtn.bubble?.actions).toEqual(['pet_feed', 'pet_play', 'pet_notifications']);
  expect(controller.getStats().feeds).toBe(2);

  const playBtn = controller.handleAction('pet_play', 3000, ctx);
  expect(playBtn.steps).toEqual([
    { state: 'running-right', durationMs: 700 },
    { state: 'running-left', durationMs: 700 },
    { state: 'jumping' },
  ]);

  const notifBtn = controller.handleAction('pet_notifications', 3500, ctx);
  expect(notifBtn).toEqual({ openNotifications: true, closeBubble: true });

  // 拖拽落地反馈带冷却保护
  const drag1 = controller.handleDragEnd(4000, ctx);
  expect(drag1?.steps).toEqual([{ state: 'jumping' }]);
  expect(drag1?.sound).toBe('drag_drop');
  expect(controller.handleDragEnd(6000, ctx)).toBeUndefined();
  expect(controller.handleDragEnd(12500, ctx)?.steps).toEqual([{ state: 'jumping' }]);

  // 原地提起又放下：照常落地，但不说换了新位置
  const putBack = controller.handleDragEnd(21_000, ctx, null, false);
  expect(putBack?.steps).toEqual([{ state: 'jumping' }]);
  expect(putBack?.bubble).toBeUndefined();
  expect(controller.handleDragEnd(30_000, ctx, 'left', false)).toBeUndefined();
});

it('被晃晕后松手会瘫坐缓神，不受落地冷却限制，贴边时仍照常躲藏', () => {
  const controller = new PetInteractionController({ affinity: 3, interactions: 0, feeds: 0 });
  const ctx = { petName: '夏乌拉' };
  controller.handleDragEnd(1000, ctx);
  const dizzy = controller.handleDragEnd(2000, ctx, null, true, true);
  expect(dizzy).toMatchObject({
    steps: [{ state: 'failed' }],
    expression: 'dizzy',
    effect: { kind: 'dizzy' },
  });
  // 音效在晃晕时已播放，松手不重复。
  expect(dizzy?.sound).toBeUndefined();
  expect(dizzy?.bubble?.title).toContain('转晕啦');
  expect(dizzy?.bubble?.detail).toContain('别晃啦');
  expect(controller.getStats().affinity).toBe(3);

  expect(controller.handleClick({ x: 0.5, y: 0.7 }, 3000, ctx).sound).toBe('dizzy_recover');
  expect(controller.handleDragEnd(4000, ctx, 'left', true, true)?.sound).toBe('drag_drop');
  const mio = { petName: '澪', petId: 'mio-3d' };
  expect(controller.handleDragEnd(9000, mio, null, true, true)?.bubble?.detail).toContain('疾风士');
});

it('为全部桌面互动区域、连击、彩蛋与快捷动作分配专属音效标识', () => {
  const controller = new PetInteractionController({ affinity: 0, interactions: 0, feeds: 0 });
  const ctx = { petName: '夏乌拉' };

  expect(controller.handleClick({ x: 0.5, y: 0.68 }, 1000, ctx).sound).toBe('pet_head');
  expect(controller.handleClick({ x: 0.25, y: 0.8 }, 2000, ctx).sound).toBe('dodge');
  expect(controller.handleClick({ x: 0.75, y: 0.8 }, 3000, ctx).sound).toBe('dodge');
  expect(controller.handleClick({ x: 0.5, y: 0.94 }, 4000, ctx).sound).toBe('tickle_feet');
  expect(controller.handleClick({ x: 0.5, y: 0.8 }, 5000, ctx).sound).toBe('poke_body');

  expect(controller.handleClick({ x: 0.5, y: 0.8, clickCount: 2 }, 5200, ctx).sound).toBe(
    'double_click',
  );
  expect(controller.handleClick({ x: 0.5, y: 0.8, clickCount: 3 }, 5400, ctx).sound).toBe(
    'triple_combo',
  );
  expect(controller.handleClick({ x: 0.5, y: 0.6, altKey: true }, 6000, ctx).sound).toBe('feed');
  expect(controller.handleClick({ x: 0.5, y: 0.6, shiftKey: true }, 6500, ctx).sound).toBe(
    'showcase',
  );
  expect(controller.handleAction('pet_feed', 7000, ctx).sound).toBe('feed');
  expect(controller.handleAction('pet_play', 7500, ctx).sound).toBe('play');
  expect(controller.handleAction('pet_notifications', 8000, ctx).sound).toBeUndefined();

  const pokeController = new PetInteractionController({ affinity: 0, interactions: 0, feeds: 0 });
  for (let i = 0; i < 5; i++) {
    pokeController.handleClick({ x: 0.5, y: 0.7 }, 1000 + i * 250, ctx);
  }
  const dizzy = pokeController.handleClick({ x: 0.5, y: 0.7 }, 2300, ctx);
  expect(dizzy.sound).toBe('dizzy');
  const recover = pokeController.handleClick({ x: 0.5, y: 0.7 }, 2800, ctx);
  expect(recover.sound).toBe('dizzy_recover');
});
