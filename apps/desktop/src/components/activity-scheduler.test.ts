import { beforeEach, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { api } from '../api';
import { listen } from '@tauri-apps/api/event';
import { bindReminder } from './pet-bindings';
import { mountPet } from './pet';
import fixture from '../../../../tests/fixtures/events/child-folding.json';
import type { PetActivityEvent, PetSnapshot, Settings } from '../types';
import { deliverBubbleAction, singleAttentionSnapshot } from './pet-bindings-test-support';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

beforeEach(() => {
  vi.spyOn(api, 'getEdgeState').mockResolvedValue({ side: null, dragging: false });
});

it('支持点击桌宠触发部位互动、双击快捷面板按钮及真实任务提醒与互动气泡共存叠加', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(4, 174 - idx * 86, 232, 80);
    }
    const parent = this.closest<HTMLElement>('aside');
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = 174 - idx * 86;
    if (this.dataset.action === 'close') return rect(212, top + 6, 18, 18);
    if (this.dataset.action === 'pet_feed') return rect(12, top + 48, 52, 20);
    if (this.dataset.action === 'pet_play') return rect(68, top + 48, 52, 20);
    if (this.dataset.action === 'pet_notifications') return rect(124, top + 48, 52, 20);
    return rect(12, top + 48, 60, 20);
  });
  let update!: (value: PetSnapshot) => void;
  const idleSnapshot: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
    update = receive;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(idleSnapshot);
  const openNotifications = vi.spyOn(api, 'openNotifications').mockResolvedValue(undefined);
  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn(), triggerInteractionEffect: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const deliverEvent = (name: string, payload: unknown) => {
    const call = [...vi.mocked(listen).mock.calls]
      .reverse()
      .find(([eventName]) => eventName === name);
    if (!call) throw new Error(`缺少 ${name} 事件监听`);
    call[1]({ event: name, id: 1, payload });
  };
  try {
    handle.pose(
      { width: 240, height: 440, runs: [[300, 80, 160]] },
      { x: 0, y: 0, width: 240, height: 440 },
    );
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)),
    );

    // 1. 通过原生 pet:click 摸头：触发招手、爱心特效与回应气泡，播完恢复 idle
    deliverEvent('pet:click', { x: 0.5, y: 0.68, clickCount: 1 });
    expect(renderer.setState).toHaveBeenLastCalledWith('waving', expect.any(Number), true);
    expect(renderer.triggerInteractionEffect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'heart' }),
      expect.any(Number),
    );
    expect(stack.hidden).toBe(false);
    expect(stack.textContent).toContain('摸摸头');
    handle.animationEnded('waving', 800);
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));

    // 2. 双击打开快捷互动面板，包含投喂/玩耍/通知按钮并同步原生命中区域
    handle.click({ x: 0.5, y: 0.8, clickCount: 2 });
    expect(renderer.setState).toHaveBeenLastCalledWith('jumping', expect.any(Number), true);
    expect(poses.mock.lastCall?.[0].bubbleInput?.buttons.map((b) => b.action)).toEqual([
      'close',
      'pet_feed',
      'pet_play',
      'pet_notifications',
    ]);

    // 3. 通过原生气泡点击触发“玩耍”连招与“通知”打开
    const panelStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(panelStamp, 'pet_play', 0);
    expect(renderer.setState).toHaveBeenLastCalledWith('running-right', expect.any(Number), true);
    const updatedStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(updatedStamp, 'pet_notifications', 0);
    expect(openNotifications).toHaveBeenCalledTimes(1);
    expect(stack.hidden).toBe(true);

    // 4. 真实任务提醒到达时与互动气泡向上叠加共存，点击桌宠也不覆盖已有提醒
    handle.click({ x: 0.5, y: 0.68, clickCount: 1 });
    expect(stack.hidden).toBe(false);
    const urgent = singleAttentionSnapshot();
    urgent.revision = 10;
    update(urgent);
    expect(renderer.setState).toHaveBeenLastCalledWith('review', expect.any(Number));
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(2);
    expect(stack.textContent).toContain('待审批');

    renderer.triggerInteractionEffect.mockClear();
    handle.click({ x: 0.5, y: 0.8, clickCount: 2 });
    expect(renderer.triggerInteractionEffect).toHaveBeenCalledTimes(1);
    expect(stack.textContent).toContain('待审批');
    expect(stack.textContent).toContain('投喂');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('响应 DeepSeek 自主活动事件，用户点击可打断，紧急待审批抢占自主活动', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') return rect(4, 174, 232, 72);
    return rect(212, 180, 18, 18);
  });
  let update!: (value: PetSnapshot) => void;
  const idleSnapshot: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    deepseekEnabled: true,
    deepseekModel: 'deepseek-chat',
    deepseekApiKeyConfigured: true,
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
    update = receive;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(idleSnapshot);
  const interrupt = vi.spyOn(api, 'interruptPetActivity').mockResolvedValue(undefined);
  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const renderer = { setState: vi.fn(), setFps: vi.fn(), triggerInteractionEffect: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const deliverEvent = (name: string, payload: unknown) => {
    const call = [...vi.mocked(listen).mock.calls]
      .reverse()
      .find(([eventName]) => eventName === name);
    if (!call) throw new Error(`缺少 ${name} 事件监听`);
    call[1]({ event: name, id: 1, payload });
  };
  try {
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)),
    );

    // 1. 收到 DeepSeek 自主漫步事件，播放对应方向动画、特效和想法气泡
    deliverEvent('pet:activity', {
      id: 'deepseek-activity:1',
      phase: 'start',
      state: 'running-right',
      effect: { x: 0.5, y: 0.8, kind: 'sparkle', bounce: 0.85, count: 5 },
      thought: '去桌面右边散散步~',
      thoughtDurationMs: 3600,
    });
    expect(renderer.setState).toHaveBeenLastCalledWith('running-right', expect.any(Number), true);
    expect(renderer.triggerInteractionEffect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'sparkle' }),
      expect.any(Number),
    );
    expect(stack.hidden).toBe(false);
    expect(stack.textContent).toContain('去桌面右边散散步~');

    // 2. 活动结束后恢复 idle
    deliverEvent('pet:activity', { id: 'deepseek-activity:1', phase: 'end' });
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));

    // 3. 自主活动进行中被用户点击，应立即通知后端打断自主移动
    const locomotion = {
      distancePx: 200,
      leadMs: 320,
      rampMs: 320,
      durationMs: 2500,
      from: [-1, 0],
      to: [-1, 0],
    };
    deliverEvent('pet:activity', {
      id: 'deepseek-activity:2',
      phase: 'start',
      state: 'walking-left',
      locomotion,
    });
    expect(renderer.setState).toHaveBeenLastCalledWith('walking-left', expect.any(Number), true, {
      locomotion,
    });
    handle.click({ x: 0.5, y: 0.68, clickCount: 1 });
    expect(interrupt).toHaveBeenCalledTimes(1);

    // 4. 真实待审批提醒到达时抢占自主活动，待审批期间忽略新的自主活动
    const urgent = structuredClone(fixture.expected) as PetSnapshot;
    urgent.revision = 10;
    update(urgent);
    expect(renderer.setState).toHaveBeenLastCalledWith('review', expect.any(Number));
    deliverEvent('pet:activity', {
      id: 'deepseek-activity:3',
      phase: 'start',
      state: 'jumping',
      thought: '不应覆盖审批提醒',
    });
    expect(stack.textContent).toContain('待审批');
    expect(stack.textContent).not.toContain('不应覆盖审批提醒');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('自动待机编排服从运行、待审批、点击和拖拽动作的优先级', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  let update!: (value: PetSnapshot) => void;
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1,
    fps: 30,
    sound: false,
    interactionSound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
    update = receive;
    return () => {};
  });
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setIdleChoreographyEnabled: vi.fn(),
    interruptIdleAction: vi.fn(),
  };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.waitFor(() =>
      expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(
        true,
        expect.any(Number),
      ),
    );
    const urgent = singleAttentionSnapshot();
    update({
      ...idle,
      revision: 2,
      sessions: [{ ...urgent.sessions[0]!, status: 'running', pending: [], unread: false }],
    });
    expect(renderer.setState).toHaveBeenLastCalledWith('running', expect.any(Number));
    expect(renderer.interruptIdleAction).toHaveBeenCalled();
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    update({ ...urgent, revision: 3 });
    expect(renderer.setState).toHaveBeenLastCalledWith('review', expect.any(Number));
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    update({ ...idle, revision: 4 });
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number));

    renderer.interruptIdleAction.mockClear();
    handle.click({ x: 0.5, y: 0.68, clickCount: 1 });
    expect(renderer.interruptIdleAction).toHaveBeenCalledWith(expect.any(Number));
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    handle.animationEnded('waving', performance.now());
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number));

    renderer.interruptIdleAction.mockClear();
    const drag = [...vi.mocked(listen).mock.calls]
      .reverse()
      .find(([name]) => name === 'pet:drag-end');
    drag![1]({ event: 'pet:drag-end', id: 1, payload: {} });
    expect(renderer.interruptIdleAction).toHaveBeenCalledWith(expect.any(Number));
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    handle.animationEnded('jumping', performance.now());
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number));
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it.each([
  [
    'deep-3d',
    'deepseek',
    'deep-dance',
    'deep-bubble-blow',
    4200,
    '深海舞台亮灯啦！',
    'ambient_murmur',
  ],
  [
    'mio-3d',
    'Mio',
    'mio-zephyr-dance',
    'mio-flute-serenade',
    5000,
    '来，陪我踩完这四拍。',
    'mio_dance',
  ],
] as const)(
  '%s 的菜单专属动作即时替换自主活动或互动步骤',
  async (petId, petName, dance, second, secondDurationMs, thought, cue) => {
    const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
    vi.stubGlobal('document', document);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const prefs: Settings = {
      revision: 1,
      fps: 30,
      sound: false,
      ambientSound: true,
      autostart: false,
      mutedSources: [],
      petId,
      placement: { x: 0, y: 0, scale: 1, monitorId: null },
    };
    let changeSettings!: (value: Settings) => void;
    let changeSnapshot!: (value: PetSnapshot) => void;
    const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
    vi.spyOn(api, 'settings').mockResolvedValue(prefs);
    vi.spyOn(api, 'settingsEvents').mockImplementation(async (receive) => {
      changeSettings = receive;
      return () => {};
    });
    vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
    vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
      changeSnapshot = receive;
      return () => {};
    });
    const interruptActivity = vi.spyOn(api, 'interruptPetActivity').mockResolvedValue(undefined);
    const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
    const renderer = {
      mount: vi.fn().mockResolvedValue(undefined),
      setFps: vi.fn(),
      setState: vi.fn(() => true),
      setIdleChoreographyEnabled: vi.fn(),
      interruptIdleAction: vi.fn(),
      playIdleAction: vi.fn(() => true),
    };
    const handle = bindReminder(
      document.querySelector('canvas')!,
      { renderer } as unknown as ReturnType<typeof mountPet>,
      vi.fn(),
      vi.fn(),
    );
    const deliver = (name: string, payload: unknown) => {
      const listener = [...vi.mocked(listen).mock.calls]
        .reverse()
        .find(([event]) => event === name);
      listener![1]({ event: name, id: 1, payload });
    };
    const menu = {
      id: 'menu-action:1',
      phase: 'update',
      idleAction: dance,
      idleActionDurationMs: 4800,
      thought,
    } satisfies PetActivityEvent;
    try {
      await vi.waitFor(() =>
        expect(document.querySelector('canvas')?.getAttribute('aria-label')).toBe(petName),
      );
      deliver('pet:activity', { id: 'roam', phase: 'start', state: 'running-right' });
      expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(
        false,
        expect.any(Number),
      );
      deliver('pet:activity', menu);
      expect(renderer.playIdleAction).toHaveBeenLastCalledWith(dance, expect.any(Number), 4800);
      expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(
        true,
        expect.any(Number),
      );
      expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));
      expect(document.querySelector('.bubble-stack')?.textContent).toContain(menu.thought);
      expect(sound).toHaveBeenLastCalledWith(cue);
      renderer.setState.mockClear();
      deliver('pet:activity', { id: 'roam', phase: 'end' });
      deliver('pet:activity', { id: 'late-roam', phase: 'start', state: 'running-left' });
      expect(renderer.interruptIdleAction).not.toHaveBeenCalled();
      expect(renderer.setState).not.toHaveBeenCalled();
      handle.idleActionEnded(performance.now());
      deliver('pet:activity', { id: 'next-roam', phase: 'start', state: 'running-left' });
      expect(renderer.setState).toHaveBeenLastCalledWith('running-left', expect.any(Number), true);
      deliver('pet:activity', { id: 'next-roam', phase: 'end' });

      handle.click({ x: 0.5, y: 0.8, clickCount: 2 });
      expect(renderer.setState).toHaveBeenLastCalledWith('jumping', expect.any(Number), true);
      document.querySelector<HTMLButtonElement>('[data-action="pet_play"]')!.click();
      expect(renderer.playIdleAction).toHaveBeenLastCalledWith(dance, expect.any(Number), 4800);
      expect(interruptActivity).toHaveBeenCalledTimes(1);
      handle.click({ x: 0.5, y: 0.68, altKey: true });
      deliver('pet:activity', {
        ...menu,
        id: 'menu-action:2',
        idleAction: second,
        idleActionDurationMs: secondDurationMs,
      });
      expect(renderer.playIdleAction).toHaveBeenLastCalledWith(
        second,
        expect.any(Number),
        secondDurationMs,
      );
      expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(
        true,
        expect.any(Number),
      );
      renderer.setState.mockClear();
      handle.animationEnded('jumping', performance.now());
      expect(renderer.setState).not.toHaveBeenCalled();

      handle.click({ x: 0.5, y: 0.68, shiftKey: true });
      expect(renderer.playIdleAction).toHaveBeenLastCalledWith(dance, expect.any(Number), 4800);
      renderer.playIdleAction.mockClear();
      deliver('pet:edge-state', { side: 'left', dragging: false });
      handle.edgeRecoiled('left', performance.now());
      expect(document.querySelector('.bubble-stack')?.textContent).toContain(
        petId === 'mio-3d' ? '贴着边框侧滑一步' : '紧急下潜',
      );
      for (const edge of [
        { side: 'left', dragging: false },
        { side: null, dragging: true },
      ]) {
        deliver('pet:edge-state', edge);
        deliver('pet:activity', menu);
      }
      expect(renderer.playIdleAction).not.toHaveBeenCalled();
      deliver('pet:edge-state', { side: null, dragging: false });
      const urgent = { ...singleAttentionSnapshot(), revision: 2 };
      changeSnapshot(urgent);
      expect(renderer.setState).toHaveBeenLastCalledWith('review', expect.any(Number));
      deliver('pet:activity', menu);
      expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));
      changeSnapshot({ ...urgent, revision: 3 });
      expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));
      handle.idleActionEnded(performance.now());
      expect(renderer.setState).toHaveBeenLastCalledWith('review', expect.any(Number));
      renderer.playIdleAction.mockClear();
      changeSettings({ ...prefs, revision: 2, petId: petId === 'mio-3d' ? 'deep-3d' : 'mio-3d' });
      deliver('pet:activity', menu);
      deliver('pet:activity', { ...menu, id: 'roam:2', phase: 'start' });
      expect(renderer.playIdleAction).not.toHaveBeenCalled();
    } finally {
      handle.stop();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  },
);

it('Mio 菜单响应任一音效开关，DeepSeek 自主表演只响应环境音效开关', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    interactionSound: true,
    ambientSound: false,
    autostart: false,
    mutedSources: [],
    petId: 'mio-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let changeSettings!: (value: Settings) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (receive) => {
    changeSettings = receive;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    mount: vi.fn().mockResolvedValue(undefined),
    setFps: vi.fn(),
    setState: vi.fn(() => true),
    setIdleChoreographyEnabled: vi.fn(),
    interruptIdleAction: vi.fn(),
    playIdleAction: vi.fn(() => true),
  };
  const canvas = document.querySelector('canvas')!;
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const deliver = (payload: PetActivityEvent) => {
    const listener = [...vi.mocked(listen).mock.calls]
      .reverse()
      .find(([name]) => name === 'pet:activity');
    listener![1]({ event: 'pet:activity', id: 1, payload });
  };
  const flute = {
    id: 'menu-action:flute',
    phase: 'update',
    idleAction: 'mio-flute-serenade',
    idleActionDurationMs: 5000,
  } as const;
  const diary = {
    id: 'menu-action:diary',
    phase: 'update',
    idleAction: 'mio-diary-jot',
    idleActionDurationMs: 4600,
  } as const;
  const autonomy = {
    id: 'deepseek-activity:1',
    phase: 'start',
    state: 'jumping',
    idleAction: 'mio-ring-flourish',
    idleActionDurationMs: 4400,
    thought: '双环准备好了。',
  } as const;
  try {
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('Mio'));

    deliver(flute);
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith(
      'mio-flute-serenade',
      expect.any(Number),
      5000,
    );
    deliver(diary);
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith(
      'mio-diary-jot',
      expect.any(Number),
      4600,
    );
    expect(sound.mock.calls).toEqual([['mio_flute'], ['mio_diary']]);
    handle.idleActionEnded(performance.now());

    sound.mockClear();
    deliver(autonomy);
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith(
      'mio-ring-flourish',
      expect.any(Number),
      4400,
    );
    expect(sound).not.toHaveBeenCalled();
    deliver({ id: autonomy.id, phase: 'end' });

    changeSettings({ ...prefs, revision: 2, interactionSound: false });
    deliver(diary);
    expect(sound).not.toHaveBeenCalled();
    handle.idleActionEnded(performance.now());

    changeSettings({ ...prefs, revision: 3, interactionSound: false, ambientSound: true });
    deliver(flute);
    expect(sound).toHaveBeenCalledExactlyOnceWith('mio_flute');
    handle.idleActionEnded(performance.now());

    sound.mockClear();
    deliver({ ...autonomy, id: 'deepseek-activity:2' });
    expect(sound).toHaveBeenCalledExactlyOnceWith('mio_ring');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('DeepSeek 可显式播放待机动作，常规快照不会抢占，活动结束后恢复自动编排', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  let update!: (value: PetSnapshot) => void;
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1,
    fps: 30,
    sound: false,
    ambientSound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
    update = receive;
    return () => {};
  });
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setIdleChoreographyEnabled: vi.fn(),
    interruptIdleAction: vi.fn(),
    playIdleAction: vi.fn(() => true),
    triggerInteractionEffect: vi.fn(),
  };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const deliver = (payload: import('../types').PetActivityEvent) => {
    const activity = [...vi.mocked(listen).mock.calls]
      .reverse()
      .find(([name]) => name === 'pet:activity');
    activity![1]({ event: 'pet:activity', id: 1, payload });
  };
  try {
    await vi.waitFor(() =>
      expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(
        true,
        expect.any(Number),
      ),
    );
    const effect = { x: 0.5, y: 0.6, kind: 'bubble' } as const;
    deliver({
      id: 'rich',
      phase: 'start',
      state: 'waiting',
      idleAction: 'doze',
      idleActionDurationMs: 4400,
      effect,
    });
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith('doze', expect.any(Number), 4400);
    expect(renderer.triggerInteractionEffect).toHaveBeenCalledExactlyOnceWith(
      effect,
      expect.any(Number),
      true,
    );
    expect(renderer.setState).not.toHaveBeenCalledWith('waiting', expect.any(Number), true);
    update({ ...idle, revision: 2 });
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenCalledTimes(2);
    expect(renderer.interruptIdleAction).not.toHaveBeenCalled();

    deliver({ id: 'rich', phase: 'update', idleAction: 'spin-peek' });
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith(
      'spin-peek',
      expect.any(Number),
      undefined,
    );
    deliver({ id: 'old', phase: 'end' });
    expect(renderer.interruptIdleAction).not.toHaveBeenCalled();
    deliver({ id: 'rich', phase: 'end' });
    expect(renderer.interruptIdleAction).toHaveBeenCalledExactlyOnceWith(expect.any(Number));
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number));

    renderer.playIdleAction.mockReturnValue(false);
    deliver({ id: 'fallback', phase: 'start', state: 'waiting', idleAction: 'daydream' });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number), true, {
      taskFeedback: false,
    });
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('转发原生指针的有效分区，遵守音效和高优先级状态，并同步原有点击', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.mocked(listen).mockClear();
  let updateSettings!: (settings: Settings) => void;
  let updateSnapshot!: (snapshot: PetSnapshot) => void;
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (callback) => {
    updateSettings = callback;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (callback) => {
    updateSnapshot = callback;
    return () => {};
  });
  const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    mount: vi.fn().mockResolvedValue(undefined),
    setFps: vi.fn(),
    setState: vi.fn(),
    setMouseReactionEnabled: vi.fn(),
    handlePointer: vi.fn().mockReturnValue('pet_head'),
    handlePointerClick: vi.fn(),
    triggerInteractionEffect: vi.fn(),
  };
  const pet = { renderer } as unknown as ReturnType<typeof mountPet>;
  const canvas = document.querySelector('canvas')!;
  const handle = bindReminder(canvas, pet, vi.fn(), vi.fn());
  const pointer = {
    x: 0.5,
    y: 0.68,
    dx: 0,
    dy: -11,
    hoveringPet: true,
    hoveringBubble: false,
    pressed: false,
  };
  const deliver = (event: string, payload: unknown) => {
    const listener = vi.mocked(listen).mock.calls.find(([name]) => name === event)?.[1];
    expect(listener).toBeTypeOf('function');
    listener!({ event, id: 1, payload });
  };
  try {
    await vi.waitFor(() =>
      expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(true, false),
    );
    deliver('pet:pointer', pointer);
    expect(renderer.handlePointer).toHaveBeenLastCalledWith(pointer, 'head', expect.any(Number));
    expect(sound).toHaveBeenLastCalledWith('pet_head');

    sound.mockClear();
    updateSettings({ ...prefs, revision: 2, interactionSound: false });
    const bubble = { ...pointer, hoveringBubble: true };
    deliver('pet:pointer', bubble);
    expect(renderer.handlePointer).toHaveBeenLastCalledWith(bubble, undefined, expect.any(Number));
    expect(sound).not.toHaveBeenCalled();

    renderer.handlePointer.mockClear();
    updateSnapshot({ ...singleAttentionSnapshot(), revision: 2 });
    deliver('pet:pointer', pointer);
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(false, false);
    expect(renderer.handlePointer).not.toHaveBeenCalled();

    updateSnapshot({ ...idle, revision: 3 });
    deliver('pet:activity', { id: 'ambient', phase: 'start' });
    deliver('pet:pointer', pointer);
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(false, false);
    expect(renderer.handlePointer).not.toHaveBeenCalled();
    deliver('pet:activity', { id: 'ambient', phase: 'end' });

    handle.click({ x: pointer.x, y: pointer.y });
    expect(renderer.setState).toHaveBeenLastCalledWith('waving', expect.any(Number), true);
    expect(renderer.handlePointerClick).toHaveBeenCalledWith(
      { x: pointer.x, y: pointer.y },
      expect.any(Number),
    );
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(false, true);
    deliver('pet:pointer', pointer);
    expect(renderer.handlePointer).not.toHaveBeenCalled();
    handle.animationEnded('waving', performance.now());
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(true, false);
    handle.stop();
    deliver('pet:pointer', pointer);
    expect(renderer.handlePointer).not.toHaveBeenCalled();
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('本地待机自由活动触发碎碎念并遵守优先级，休息间隙的纯碎碎念不阻断鼠标追踪与待机编排', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.mocked(listen).mockClear();
  let updateSnapshot!: (snapshot: PetSnapshot) => void;
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    ambientSound: true,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    deepseekEnabled: false,
    deepseekApiKeyConfigured: false,
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (callback) => {
    updateSnapshot = callback;
    return () => {};
  });
  const playPetSound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setIdleChoreographyEnabled: vi.fn(),
    setMouseReactionEnabled: vi.fn(),
    handlePointer: vi.fn(),
    triggerInteractionEffect: vi.fn(),
  };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const deliver = (event: string, payload: unknown) => {
    const listener = [...vi.mocked(listen).mock.calls]
      .reverse()
      .find(([name]) => name === event)?.[1];
    listener!({ event, id: 1, payload });
  };
  try {
    await vi.waitFor(() =>
      expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(
        true,
        expect.any(Number),
      ),
    );

    // 1. 本地待机动作触发碎碎念与轻柔微音效
    handle.idleActionStarted('stretch', 5_000);
    expect(stack.hidden).toBe(false);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1);
    expect(stack.textContent).toContain('ChatGPT娘');
    expect(playPetSound).toHaveBeenCalledTimes(1);
    expect(playPetSound).toHaveBeenLastCalledWith('ambient_murmur');

    // 2. 休息间隙的纯碎碎念事件就地替换旧活动气泡，且不关闭鼠标追踪与自动待机编排
    playPetSound.mockClear();
    renderer.setIdleChoreographyEnabled.mockClear();
    renderer.setMouseReactionEnabled.mockClear();
    deliver('pet:activity', {
      id: 'deepseek-activity:1:mutter:1',
      phase: 'update',
      thought: '悄悄提醒你：记得喝口温水呀~',
      thoughtDurationMs: 4200,
    });
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1);
    expect(stack.textContent).toContain('悄悄提醒你：记得喝口温水呀~');
    expect(playPetSound).toHaveBeenLastCalledWith('ambient_murmur');
    expect(renderer.setIdleChoreographyEnabled).not.toHaveBeenCalled();
    expect(renderer.setMouseReactionEnabled).not.toHaveBeenCalled();

    const pointer = {
      x: 0.5,
      y: 0.68,
      dx: 0,
      dy: -10,
      hoveringPet: true,
      hoveringBubble: false,
      pressed: false,
    };
    deliver('pet:pointer', pointer);
    expect(renderer.handlePointer).toHaveBeenCalledTimes(1);

    // 3. 存在紧急待审批时不再弹出本地碎碎念
    playPetSound.mockClear();
    updateSnapshot({ ...singleAttentionSnapshot(), revision: 2 });
    handle.idleActionStarted('daydream', 60_000);
    expect(playPetSound).not.toHaveBeenCalled();
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('Mio 随机待机的送行之笛可在碎碎念冷却中播放，并遵守环境音效开关', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    interactionSound: true,
    ambientSound: true,
    autostart: false,
    mutedSources: [],
    petId: 'mio-3d',
    deepseekEnabled: false,
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let changeSettings!: (value: Settings) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (receive) => {
    changeSettings = receive;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    mount: vi.fn().mockResolvedValue(undefined),
    setFps: vi.fn(),
    setState: vi.fn(),
    setIdleChoreographyEnabled: vi.fn(),
  };
  const canvas = document.querySelector('canvas')!;
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('Mio'));
    handle.idleActionStarted('mio-flute-serenade', 5_000);
    expect(stack.hidden).toBe(false);
    expect(sound).toHaveBeenCalledExactlyOnceWith('mio_flute');

    stack.querySelector<HTMLButtonElement>('.bubble-close')!.click();
    expect(stack.hidden).toBe(true);
    sound.mockClear();
    handle.idleActionStarted('stretch', 9_500);
    expect(sound).not.toHaveBeenCalled();
    handle.idleActionStarted('mio-flute-serenade', 10_000);
    expect(stack.hidden).toBe(true);
    expect(sound).toHaveBeenCalledExactlyOnceWith('mio_flute');

    changeSettings({ ...prefs, revision: 2, ambientSound: false });
    sound.mockClear();
    handle.idleActionStarted('mio-flute-serenade', 60_000);
    expect(stack.hidden).toBe(false);
    expect(sound).not.toHaveBeenCalled();
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
