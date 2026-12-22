import { beforeEach, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { api } from '../api';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { PetRenderer } from '../animation/renderer';
import { bindReminder } from './pet-bindings';
import { mountPet } from './pet';
import fixture from '../../../../tests/fixtures/events/child-folding.json';
import dragonModelUrl from '../../../../pet-output/chatgpt-dragon-3d/package/model.vrm?url';
import neroModelUrl from '../../../../pet-output/nero-padoru-3d/package/model.vrm?url';
import darkAngelModelUrl from '../../../../pet-output/dark-angel-3d/package/model.vrm?url';
import deepModelUrl from '../../../../pet-output/deep-3d/package/model.vrm?url';
import mioModelUrl from '../../../../pet-output/mio-3d/package/model.vrm?url';
import mioWavingUrl from '../../../../pet-output/mio-3d/package/animations/waving.vrma?url';
import type { PetSnapshot, Settings } from '../types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

beforeEach(() => {
  vi.spyOn(api, 'getEdgeState').mockResolvedValue({ side: null, dragging: false });
});

it('在自定义和内置 VRM 桌宠间切换时加载对应资源并更新名称', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { devicePixelRatio: 1 });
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
    autostart: false,
    mutedSources: [],
    petId: 'custom-vrm',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let receive!: (value: Settings) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (update) => {
    receive = update;
    return () => {};
  });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  const asset = vi.spyOn(api, 'asset').mockResolvedValue({
    manifest: {
      version: 2,
      id: 'custom-vrm',
      name: '自定义3D宠',
      model: {
        path: 'model.vrm',
        scale: 1,
        yOffset: 0,
        cameraFov: 26,
        cameraDistance: 2.45,
        cameraTargetY: 0.52,
      },
    },
    modelUrl: 'pet-asset://localhost/custom-vrm/model.vrm',
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const mount = vi.spyOn(PetRenderer.prototype, 'mount').mockResolvedValue(undefined);
  const canvas = document.querySelector('canvas')!;
  const pet = mountPet(canvas, { fps: 30, staticFrame: false, onPose: vi.fn(), onDraw: vi.fn() });
  const handle = bindReminder(canvas, pet, vi.fn(), vi.fn());
  try {
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('自定义3D宠'));
    expect(mount).toHaveBeenLastCalledWith(
      canvas,
      expect.objectContaining({ id: 'custom-vrm' }),
      'pet-asset://localhost/custom-vrm/model.vrm',
      undefined,
      undefined,
    );
    receive({ ...prefs, revision: 2, petId: 'chatgpt-dragon-3d' });
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('ChatGPT娘'));
    expect(mount).toHaveBeenLastCalledWith(
      canvas,
      expect.objectContaining({
        id: 'chatgpt-dragon-3d',
        expressionMap: {
          happy: 'happy',
          excited: 'excited',
          confused: 'thinking',
          angry: 'angry',
          sad: 'sad',
          shy: 'relaxed',
          sleepy: 'sleepy',
          surprised: 'surprised',
          dizzy: 'sad',
          smug: 'smug',
          wink: 'wink',
        },
      }),
      dragonModelUrl,
      undefined,
      undefined,
    );
    receive({ ...prefs, revision: 3, petId: 'nero-padoru-3d' });
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('圣诞尼禄'));
    expect(mount).toHaveBeenLastCalledWith(
      canvas,
      expect.objectContaining({
        id: 'nero-padoru-3d',
        name: '圣诞尼禄',
        expressionMap: {
          happy: 'happy',
          excited: 'excited',
          confused: 'thinking',
          angry: 'angry',
          sad: 'sad',
          shy: 'relaxed',
          sleepy: 'sleepy',
          surprised: 'surprised',
          dizzy: 'sad',
          smug: 'smug',
          wink: 'wink',
        },
      }),
      neroModelUrl,
      undefined,
      undefined,
    );
    receive({ ...prefs, revision: 4, petId: 'dark-angel-3d' });
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('暗黑天使'));
    expect(mount).toHaveBeenLastCalledWith(
      canvas,
      expect.objectContaining({
        id: 'dark-angel-3d',
        name: '暗黑天使',
        expressionMap: { sad: 'sad' },
        helmetFx: expect.objectContaining({
          eyeMaterialNames: ['HelmetEyeGlow'],
        }),
      }),
      darkAngelModelUrl,
      undefined,
      undefined,
    );
    receive({ ...prefs, revision: 5, petId: 'deep-3d' });
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('deepseek'));
    expect(mount).toHaveBeenLastCalledWith(
      canvas,
      expect.objectContaining({
        version: 2,
        id: 'deep-3d',
        name: 'deepseek',
        expressionMap: {
          happy: 'happy',
          excited: 'excited',
          confused: 'thinking',
          angry: 'angry',
          sad: 'sad',
          shy: 'relaxed',
          sleepy: 'sleepy',
          surprised: 'surprised',
          dizzy: 'sad',
          smug: 'smug',
          wink: 'wink',
        },
      }),
      deepModelUrl,
      undefined,
      undefined,
    );
    receive({ ...prefs, revision: 6, petId: 'mio-3d' });
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('Mio'));
    expect(mount).toHaveBeenLastCalledWith(
      canvas,
      expect.objectContaining({
        version: 2,
        id: 'mio-3d',
        name: 'Mio',
        expressionMap: {
          happy: 'happy',
          excited: 'excited',
          confused: 'thinking',
          angry: 'angry',
          sad: 'sad',
          shy: 'relaxed',
          sleepy: 'sleepy',
          surprised: 'surprised',
          dizzy: 'sad',
          smug: 'smug',
          wink: 'wink',
        },
      }),
      mioModelUrl,
      { waving: mioWavingUrl },
      undefined,
    );
    expect(asset).toHaveBeenCalledTimes(1);
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('设置读取失败或晚到时，连续快照也不泄露已静音的项目或摘要', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let fail!: (e: Error) => void, receive!: (v: Settings) => void, update!: (v: PetSnapshot) => void;
  vi.spyOn(api, 'settings').mockImplementation(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (cb) => {
    receive = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    update = cb;
    return () => {};
  });
  const snapshot = structuredClone(fixture.expected) as PetSnapshot;
  snapshot.sessions[0]!.project = { name: '私有项目' };
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const prefs: Settings = {
    revision: 3,
    fps: 30,
    sound: true,
    autostart: false,
    mutedSources: ['codex'],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  try {
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('review', expect.any(Number)),
    );
    expect(stack.hidden).toBe(true);
    expect(stack.textContent).toBe('');
    fail(new Error('读取失败'));
    await Promise.resolve();
    update({ ...snapshot, revision: snapshot.revision + 1 });
    expect(stack.textContent).toBe('');
    receive(prefs);
    expect(stack.hidden).toBe(true);
    expect(stack.textContent).toBe('');
    expect(invoke).not.toHaveBeenCalled();
    expect(renderer.setState).toHaveBeenLastCalledWith('review', expect.any(Number));
    receive({ ...prefs, revision: 2, mutedSources: [] });
    expect(stack.hidden).toBe(true);
    receive({ ...prefs, revision: 4, mutedSources: [] });
    expect(stack.hidden).toBe(false);
    expect(stack.textContent).toContain('私有项目');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('任务完成动作播完后自动切回待机或运行中，无关刷新不重播，新完成或失败再触发一次', async () => {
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
  const keyA = { source: 'codex' as const, installationId: 'i1', sessionId: 'a' };
  const keyB = { source: 'codex' as const, installationId: 'i1', sessionId: 'b' };
  const initial: PetSnapshot = {
    revision: 1,
    sessions: [
      { key: keyA, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 100 },
    ],
    notifications: [
      {
        id: 'end-1',
        key: keyA,
        turnId: 't1',
        kind: { type: 'turn_ended', outcome: 'completed' },
        occurredAtMs: 100,
        read: false,
      },
    ],
  };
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
  vi.spyOn(api, 'snapshot').mockResolvedValue(initial);
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setEdgePeekUrgent: vi.fn(),
    setMouseReactionEnabled: vi.fn(),
  };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('waving', expect.any(Number)),
    );

    // 单次 waving 播完后回到 idle
    handle.animationEnded('waving', 700);
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', 700);

    // 同一未读完成通知收到无关快照更新时保持 idle，不重新触发 waving
    update({ ...initial, revision: 2 });
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));

    // 另一会话开始运行后切到 running，而不是继续卡在 waving
    const runningB: PetSnapshot = {
      ...initial,
      revision: 3,
      sessions: [
        ...initial.sessions,
        {
          key: keyB,
          turnId: 't2',
          status: 'running',
          pending: [],
          unread: false,
          lastEventAtMs: 200,
        },
      ],
    };
    update(runningB);
    expect(renderer.setState).toHaveBeenLastCalledWith('running', expect.any(Number));

    // 会话 B 完成时触发新的 waving，并在播完后回到 idle
    const endedB: PetSnapshot = {
      revision: 4,
      sessions: [
        initial.sessions[0]!,
        { key: keyB, turnId: 't2', status: 'ended', pending: [], unread: true, lastEventAtMs: 300 },
      ],
      notifications: [
        ...initial.notifications,
        {
          id: 'end-2',
          key: keyB,
          turnId: 't2',
          kind: { type: 'turn_ended', outcome: 'completed' },
          occurredAtMs: 300,
          read: false,
        },
      ],
    };
    update(endedB);
    expect(renderer.setState).toHaveBeenLastCalledWith('waving', expect.any(Number));
    handle.animationEnded('waving', 1400);
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', 1400);

    // 失败动作播完后也回到 idle，随后标为已读不重播 failed
    const failedB: PetSnapshot = {
      revision: 5,
      sessions: [
        {
          key: keyB,
          turnId: 't3',
          status: 'failed',
          pending: [],
          unread: true,
          lastEventAtMs: 400,
        },
      ],
      notifications: [
        {
          id: 'fail-3',
          key: keyB,
          turnId: 't3',
          kind: { type: 'turn_ended', outcome: 'failed' },
          occurredAtMs: 400,
          read: false,
        },
      ],
    };
    update(failedB);
    expect(renderer.setState).toHaveBeenLastCalledWith('failed', expect.any(Number));
    expect(renderer.setEdgePeekUrgent).toHaveBeenLastCalledWith('failed', expect.any(Number));
    handle.animationEnded('failed', 2620);
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', 2620);
    expect(renderer.setEdgePeekUrgent).toHaveBeenLastCalledWith(false, 2620);

    update({
      ...failedB,
      revision: 6,
      sessions: [{ ...failedB.sessions[0]!, unread: false }],
      notifications: [{ ...failedB.notifications[0]!, read: true }],
    });
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));

    const stopped = {
      ...failedB.sessions[0]!,
      status: 'interrupted' as const,
      turnId: 't4',
      lastEventAtMs: 500,
    };
    update({ revision: 7, sessions: [stopped], notifications: [] });
    expect(renderer.setState).toHaveBeenLastCalledWith('interrupted', expect.any(Number));
    expect(renderer.setEdgePeekUrgent).toHaveBeenLastCalledWith('interrupted', expect.any(Number));
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(false, false);
    handle.animationEnded('interrupted', 4300);
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', 4300);
    expect(renderer.setEdgePeekUrgent).toHaveBeenLastCalledWith(false, 4300);
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(true, false);
    update({ revision: 8, sessions: [stopped], notifications: [] });
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));

    const question = {
      ...stopped,
      status: 'needs_attention' as const,
      pending: [{ id: 'q1', reason: 'answer' as const }],
    };
    update({ revision: 9, sessions: [question], notifications: [] });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number));
    update({ revision: 10, sessions: [question], notifications: [] });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number));
    update({
      revision: 11,
      sessions: [{ ...question, pending: [{ ...question.pending[0]!, id: 'q2' }] }],
      notifications: [],
    });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number), true);
    update({ revision: 12, sessions: [{ ...question, turnId: 't5' }], notifications: [] });
    update({ revision: 13, sessions: [{ ...question, turnId: 't6' }], notifications: [] });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number), true);
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('按独立音效开关触发桌面互动、同一自由活动去重轻音效与分级任务提醒音', async () => {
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
    return rect(8, 120, 224, 68);
  });

  let receiveSettings!: (value: Settings) => void;
  let receiveSnapshot!: (value: PetSnapshot) => void;
  let currentPrefs: Settings = {
    revision: 1,
    fps: 30,
    sound: true,
    interactionSound: true,
    ambientSound: true,
    soundPack: 'healing',
    soundVolume: 0.7,
    autostart: false,
    mutedSources: ['antigravity'],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  const baseSnapshot: PetSnapshot = { revision: 1, sessions: [], notifications: [] };

  vi.spyOn(api, 'settings').mockResolvedValue(currentPrefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (cb) => {
    receiveSettings = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(baseSnapshot);
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    receiveSnapshot = cb;
    return () => {};
  });
  const playPetSound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const playAlert = vi.spyOn(api, 'playAlert').mockResolvedValue(undefined);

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

    // 1. 桌面互动音效：摸头与拖拽落地触发对应 cue，关闭 interactionSound 后静音
    handle.click({ x: 0.5, y: 0.68, clickCount: 1 });
    expect(playPetSound).toHaveBeenLastCalledWith('pet_head');
    handle.animationEnded('waving', 600);

    deliverEvent('pet:drag-end', {});
    expect(playPetSound).toHaveBeenLastCalledWith('drag_drop');
    handle.animationEnded('jumping', 1200);

    playPetSound.mockClear();
    currentPrefs = { ...currentPrefs, revision: 2, interactionSound: false };
    receiveSettings(currentPrefs);
    handle.click({ x: 0.5, y: 0.94, clickCount: 1 });
    expect(playPetSound).not.toHaveBeenCalled();
    handle.animationEnded('jumping', 1800);

    // 2. 自由活动轻音效：同一活动 ID 的 start + update 仅发声一次，关闭 ambientSound 后静音
    deliverEvent('pet:activity', {
      id: 'act-1',
      phase: 'start',
      state: 'waving',
      thought: '你好呀~',
    });
    expect(playPetSound).toHaveBeenCalledTimes(1);
    expect(playPetSound).toHaveBeenLastCalledWith('ambient_wave');
    deliverEvent('pet:activity', {
      id: 'act-1',
      phase: 'update',
      state: 'waving',
      thought: '继续招招手~',
    });
    expect(playPetSound).toHaveBeenCalledTimes(1);
    deliverEvent('pet:activity', { id: 'act-1', phase: 'end' });

    playPetSound.mockClear();
    currentPrefs = { ...currentPrefs, revision: 3, ambientSound: false };
    receiveSettings(currentPrefs);
    deliverEvent('pet:activity', { id: 'act-2', phase: 'start', state: 'jumping' });
    expect(playPetSound).not.toHaveBeenCalled();
    deliverEvent('pet:activity', { id: 'act-2', phase: 'end' });

    // 3. 分级任务提醒音：同一批次优先播报更高优先级的待回答/待审批，且跳过静音来源
    const snap2: PetSnapshot = {
      revision: 2,
      sessions: [],
      notifications: [
        {
          id: 'n-muted',
          key: { source: 'antigravity', installationId: 'ag', sessionId: 's-ag' },
          kind: { type: 'attention', requestId: 'r0', reason: 'approval', resolved: false },
          occurredAtMs: 500,
          read: false,
        },
        {
          id: 'n-done',
          key: { source: 'codex', installationId: 'cx', sessionId: 's-cx' },
          kind: { type: 'turn_ended', outcome: 'completed' },
          occurredAtMs: 400,
          read: false,
        },
        {
          id: 'n-answer',
          key: { source: 'deepseek', installationId: 'ds', sessionId: 's-ds' },
          kind: { type: 'attention', requestId: 'r1', reason: 'answer', resolved: false },
          occurredAtMs: 300,
          read: false,
        },
      ],
    };
    receiveSnapshot(snap2);
    expect(playAlert).toHaveBeenCalledTimes(1);
    expect(playAlert).toHaveBeenLastCalledWith('deepseek', 'alert_answer');

    // 新增回合失败提醒 -> 触发 alert_failed
    const snap3: PetSnapshot = {
      ...snap2,
      revision: 3,
      notifications: [
        ...snap2.notifications,
        {
          id: 'n-fail',
          key: { source: 'codex', installationId: 'cx', sessionId: 's-cx-2' },
          kind: { type: 'turn_ended', outcome: 'failed' },
          occurredAtMs: 600,
          read: false,
        },
      ],
    };
    receiveSnapshot(snap3);
    expect(playAlert).toHaveBeenLastCalledWith('codex', 'alert_failed');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('关闭提示 Subagent 信息开关后，子代理完成与待处理不弹气泡、不触发提醒动作也不播放提示音', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  let receiveSettings!: (v: Settings) => void;
  let receiveSnapshot!: (v: PetSnapshot) => void;
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: true,
    autostart: false,
    mutedSources: [],
    notifySubagents: false,
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  const subKey = { source: 'codex' as const, installationId: 'cx', sessionId: 'child-thread' };
  const mainKey = { source: 'codex' as const, installationId: 'cx', sessionId: 'root-session' };
  const initialSnap: PetSnapshot = {
    revision: 1,
    sessions: [
      {
        key: mainKey,
        turnId: 't1',
        status: 'running',
        pending: [],
        unread: false,
        lastEventAtMs: 100,
      },
    ],
    notifications: [],
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (cb) => {
    receiveSettings = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(initialSnap);
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    receiveSnapshot = cb;
    return () => {};
  });
  const playAlert = vi.spyOn(api, 'playAlert').mockResolvedValue(undefined);
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('running', expect.any(Number)),
    );
    expect(stack.hidden).toBe(true);

    // 子代理完成任务：关闭开关时不弹气泡、不切 waving、不播放提醒音
    const withSubagentDone: PetSnapshot = {
      revision: 2,
      sessions: [
        ...initialSnap.sessions,
        {
          key: subKey,
          isSubagent: true,
          turnId: 'sub-t1',
          status: 'unknown',
          pending: [],
          unread: true,
          lastEventAtMs: 200,
        },
      ],
      notifications: [
        {
          id: 'n-sub-done',
          key: subKey,
          turnId: 'sub-t1',
          kind: { type: 'turn_ended', outcome: 'unknown' },
          occurredAtMs: 200,
          read: false,
        },
      ],
    };
    receiveSnapshot(withSubagentDone);
    expect(stack.hidden).toBe(true);
    expect(playAlert).not.toHaveBeenCalled();
    expect(renderer.setState).toHaveBeenLastCalledWith('running', expect.any(Number));

    // 主会话完成任务：不受 Subagent 开关影响，正常弹气泡、切 waving 并播放提醒音
    const withMainDone: PetSnapshot = {
      revision: 3,
      sessions: [
        {
          key: mainKey,
          turnId: 't1',
          status: 'ended',
          pending: [],
          unread: true,
          lastEventAtMs: 300,
        },
        withSubagentDone.sessions[1]!,
      ],
      notifications: [
        ...withSubagentDone.notifications,
        {
          id: 'n-main-done',
          key: mainKey,
          turnId: 't1',
          kind: { type: 'turn_ended', outcome: 'completed' },
          occurredAtMs: 300,
          read: false,
        },
      ],
    };
    receiveSnapshot(withMainDone);
    expect(stack.hidden).toBe(false);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1);
    expect(stack.textContent).toContain('root-session');
    expect(stack.textContent).not.toContain('child-thread');
    expect(playAlert).toHaveBeenCalledTimes(1);
    expect(playAlert).toHaveBeenLastCalledWith('codex', 'alert_complete');
    expect(renderer.setState).toHaveBeenLastCalledWith('waving', expect.any(Number));

    // 重新开启开关后，子代理提醒立即可见
    receiveSettings({ ...prefs, revision: 2, notifySubagents: true });
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(2);
    expect(stack.textContent).toContain('child-thread');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
