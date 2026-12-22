import { beforeEach, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { api } from '../api';
import { bindReminder } from './pet-bindings';
import { mountPet } from './pet';
import type { PetSnapshot, Settings } from '../types';
import { createMemoryStorage } from './pet-bindings-test-support';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

beforeEach(() => {
  vi.spyOn(api, 'getEdgeState').mockResolvedValue({ side: null, dragging: false });
});

it('关闭历史信息气泡后标为已读并持久化关闭状态，重新打开宠物不再重新出现，新提醒仍正常弹出', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  const storage = createMemoryStorage();
  vi.stubGlobal('document', document);
  vi.stubGlobal('localStorage', storage);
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
    if (this.dataset.action === 'close_all') return rect(158, 250, 76, 22);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, 186 - idx * 66, 228, 60);
    }
    const parent = this.closest<HTMLElement>('aside');
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = 186 - idx * 66;
    if (this.dataset.action === 'close') return rect(210, top + 6, 18, 18);
    return rect(14, top + 34, 60, 20);
  });

  const keyHistory = {
    source: 'codex' as const,
    installationId: 'i1',
    sessionId: 'history-session',
  };
  const keyAttention = {
    source: 'deepseek' as const,
    installationId: 'i2',
    sessionId: 'attention-session',
  };
  const initialSnapshot: PetSnapshot = {
    revision: 1,
    sessions: [
      {
        key: keyHistory,
        turnId: 't1',
        status: 'ended',
        pending: [],
        unread: true,
        lastEventAtMs: 100,
      },
      {
        key: keyAttention,
        turnId: 't2',
        status: 'needs_attention',
        pending: [{ id: 'req-old', reason: 'approval', summary: '旧审批请求' }],
        unread: true,
        lastEventAtMs: 200,
      },
    ],
    notifications: [
      {
        id: 'hist-1',
        key: keyHistory,
        turnId: 't1',
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: '历史任务完成',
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
  let update!: (value: PetSnapshot) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
    update = receive;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(initialSnapshot);
  const markRead = vi.spyOn(api, 'markRead').mockResolvedValue(initialSnapshot);

  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  let handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  try {
    let stack = document.querySelector<HTMLElement>('.bubble-stack')!;
    // 启动时仅展示仍在等待审批的请求，不把历史已结束任务弹成气泡
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1));
    expect(stack.textContent).toContain('旧审批请求');
    expect(stack.textContent).not.toContain('历史任务完成');
    expect(stack.querySelector('button[data-action="close_all"]')).toBeNull();

    // 关闭待审批气泡会标为已读并持久化忽略状态
    const attentionClose = stack.querySelector<HTMLButtonElement>(
      'aside.bubble[data-bubble-index="0"] button[data-action="close"]',
    )!;
    attentionClose.click();
    expect(markRead).toHaveBeenCalledWith(keyAttention);
    expect(stack.hidden).toBe(true);

    // 模拟退出并重新打开宠物：历史已完成任务与已关闭的旧待审批请求均不再重现
    handle.stop();
    renderer.setState.mockClear();
    renderer.setFps.mockClear();
    handle = bindReminder(
      canvas,
      { renderer } as unknown as ReturnType<typeof mountPet>,
      vi.fn(),
      vi.fn(),
    );
    stack = document.querySelector<HTMLElement>('.bubble-stack')!;
    await vi.waitFor(() => {
      expect(renderer.setFps).toHaveBeenCalledWith(30);
      expect(renderer.setState).toHaveBeenLastCalledWith('review', expect.any(Number));
    });
    expect(stack.hidden).toBe(true);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);

    // 同一会话在本次运行中收到新的完成通知时正常弹出，关闭后标为已读且重启后不重现
    update({
      revision: 2,
      sessions: [
        {
          key: keyHistory,
          turnId: 't3',
          status: 'ended',
          pending: [],
          unread: true,
          lastEventAtMs: 300,
        },
        initialSnapshot.sessions[1]!,
      ],
      notifications: [
        initialSnapshot.notifications[0]!,
        {
          id: 'hist-2',
          key: keyHistory,
          turnId: 't3',
          kind: { type: 'turn_ended', outcome: 'completed' },
          summary: '新任务完成',
          occurredAtMs: 300,
          read: false,
        },
      ],
    });
    expect(stack.hidden).toBe(false);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1);
    expect(stack.textContent).toContain('新任务完成');
    const liveClose = stack.querySelector<HTMLButtonElement>(
      'aside.bubble[data-bubble-index="0"] button[data-action="close"]',
    )!;
    liveClose.click();
    expect(markRead).toHaveBeenCalledWith(keyHistory);
    expect(stack.hidden).toBe(true);
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('任务气泡默认到期自动关闭并释放热区（不标记已读），交互可重置计时，支持关闭或动态调整时长', async () => {
  vi.useFakeTimers();
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  const storage = createMemoryStorage();
  vi.stubGlobal('document', document);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') return rect(6, 180, 228, 60);
    if (this.dataset.action === 'close') return rect(210, 186, 18, 18);
    if (this.dataset.action === 'session') return rect(14, 214, 60, 20);
    return rect(78, 214, 56, 20);
  });

  const keyA = { source: 'codex' as const, installationId: 'i1', sessionId: 'auto-close-a' };
  const initial: PetSnapshot = {
    revision: 1,
    sessions: [
      { key: keyA, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 100 },
    ],
    notifications: [
      {
        id: 'n-1',
        key: keyA,
        turnId: 't1',
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: '第一个任务完成',
        occurredAtMs: 100,
        read: false,
      },
    ],
  };
  let receiveSettings!: (value: Settings) => void;
  let receiveSnapshot!: (value: PetSnapshot) => void;
  const basePrefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(basePrefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (cb) => {
    receiveSettings = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    receiveSnapshot = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 0, sessions: [], notifications: [] });
  const markRead = vi.spyOn(api, 'markRead').mockResolvedValue(initial);
  const copySession = vi.spyOn(api, 'copySession').mockResolvedValue(undefined);

  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };
  try {
    handle.pose(
      { width: 240, height: 440, runs: [[300, 80, 160]] },
      { x: 0, y: 0, width: 240, height: 440 },
    );
    await flushMicrotasks();
    receiveSnapshot(initial);
    expect(stack.hidden).toBe(false);
    expect(stack.textContent).toContain('第一个任务完成');

    // 1. 推进 10 秒后点击“复制 ID”按钮，应重置 15 秒自动关闭计时
    vi.advanceTimersByTime(10_000);
    expect(stack.hidden).toBe(false);
    const copyBtn = stack.querySelector<HTMLButtonElement>('button[data-action="copy"]')!;
    copyBtn.click();
    await flushMicrotasks();
    expect(copySession).toHaveBeenCalledWith(keyA);

    // 再过 10 秒（距最初显示已 20 秒，但距交互仅 10 秒）仍保持显示
    vi.advanceTimersByTime(10_000);
    expect(stack.hidden).toBe(false);

    // 再过 5 秒到达重置后的 15 秒上限，任务气泡自动关闭并释放热区，且不标记已读
    vi.advanceTimersByTime(5_000);
    expect(stack.hidden).toBe(true);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);
    expect(poses.mock.lastCall?.[0].bubbleInput).toBeUndefined();
    expect(poses.mock.lastCall?.[0].mask.runs).toEqual([[300, 80, 160]]);
    expect(markRead).not.toHaveBeenCalled();

    // 无关快照刷新不会重新弹出已自动关闭的气泡
    receiveSnapshot({ ...initial, revision: 2 });
    expect(stack.hidden).toBe(true);

    // 2. 设置 bubbleAutoCloseSeconds = 0 禁用自动关闭，新任务气泡不会自动消失
    receiveSettings({ ...basePrefs, revision: 2, bubbleAutoCloseSeconds: 0 });
    receiveSnapshot({
      revision: 3,
      sessions: [
        { key: keyA, turnId: 't2', status: 'ended', pending: [], unread: true, lastEventAtMs: 200 },
      ],
      notifications: [
        ...initial.notifications,
        {
          id: 'n-2',
          key: keyA,
          turnId: 't2',
          kind: { type: 'turn_ended', outcome: 'completed' },
          summary: '第二个任务完成',
          occurredAtMs: 200,
          read: false,
        },
      ],
    });
    expect(stack.hidden).toBe(false);
    expect(stack.textContent).toContain('第二个任务完成');
    vi.advanceTimersByTime(120_000);
    expect(stack.hidden).toBe(false);

    // 3. 动态将自动关闭调整为 5 秒后，当前可见气泡在 5 秒后自动关闭
    receiveSettings({ ...basePrefs, revision: 3, bubbleAutoCloseSeconds: 5 });
    vi.advanceTimersByTime(4_999);
    expect(stack.hidden).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stack.hidden).toBe(true);
    expect(markRead).not.toHaveBeenCalled();
  } finally {
    handle.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('多气泡排队时仅对可见任务气泡计时，前批自动关闭后排队气泡补位并获得完整展示时长', async () => {
  vi.useFakeTimers();
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.dataset.action === 'close_all') return rect(150, 250, 84, 22);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, 186 - idx * 60, 228, 54);
    }
    const parent = this.closest<HTMLElement>('aside');
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = 186 - idx * 60;
    if (this.dataset.action === 'close') return rect(210, top + 6, 18, 18);
    return rect(14, top + 30, 56, 18);
  });

  const keys = Array.from({ length: 5 }, (_, i) => ({
    source: 'codex' as const,
    installationId: 'i1',
    sessionId: `queued-session-${i + 1}`,
  }));
  const manySnapshot: PetSnapshot = {
    revision: 1,
    sessions: keys.map((key, i) => ({
      key,
      turnId: `t-${i + 1}`,
      status: 'ended' as const,
      pending: [],
      unread: true,
      lastEventAtMs: 100 + i * 10,
    })),
    notifications: keys.map((key, i) => ({
      id: `qn-${i + 1}`,
      key,
      turnId: `t-${i + 1}`,
      kind: { type: 'turn_ended' as const, outcome: 'completed' as const },
      summary: `排队任务 ${i + 1}`,
      occurredAtMs: 100 + i * 10,
      read: false,
    })),
  };
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    bubbleAutoCloseSeconds: 5,
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let receiveSnapshot!: (value: PetSnapshot) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    receiveSnapshot = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 0, sessions: [], notifications: [] });

  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    receiveSnapshot(manySnapshot);
    // 初始同屏展示最新 4 个（任务 2~5），任务 1 在队列中等待
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(4);
    expect(stack.textContent).not.toContain('排队任务 1');

    // 5 秒后前 4 个自动关闭，排队中的任务 1 自动补位出现
    vi.advanceTimersByTime(5_000);
    const remaining = stack.querySelectorAll('aside.bubble');
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.textContent).toContain('排队任务 1');

    // 任务 1 拥有完整的 5 秒展示时长
    vi.advanceTimersByTime(4_999);
    expect(stack.hidden).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stack.hidden).toBe(true);
  } finally {
    handle.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('启动时不弹出历史已结束或失败任务气泡，即使设置晚到或切换子代理开关也不复活；全部关闭不误标未弹出的历史任务', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  const storage = createMemoryStorage();
  vi.stubGlobal('document', document);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.dataset.action === 'close_all') return rect(150, 250, 84, 22);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, 186 - idx * 66, 228, 60);
    }
    const parent = this.closest<HTMLElement>('aside');
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = 186 - idx * 66;
    if (this.dataset.action === 'close') return rect(210, top + 6, 18, 18);
    return rect(14, top + 34, 60, 20);
  });

  const histEndedKey = { source: 'codex' as const, installationId: 'i1', sessionId: 'hist-ended' };
  const histFailedKey = {
    source: 'antigravity' as const,
    installationId: 'i2',
    sessionId: 'hist-failed',
  };
  const histSubKey = { source: 'codex' as const, installationId: 'i1', sessionId: 'hist-subagent' };
  const activeAttentionKey = {
    source: 'deepseek' as const,
    installationId: 'i3',
    sessionId: 'active-attention',
  };
  const liveTaskKey = { source: 'codex' as const, installationId: 'i1', sessionId: 'live-task' };

  const initial: PetSnapshot = {
    revision: 1,
    sessions: [
      {
        key: histEndedKey,
        turnId: 't1',
        status: 'ended',
        pending: [],
        unread: true,
        lastEventAtMs: 100,
      },
      {
        key: histFailedKey,
        turnId: 't2',
        status: 'failed',
        pending: [],
        unread: true,
        lastEventAtMs: 110,
      },
      {
        key: histSubKey,
        isSubagent: true,
        turnId: 't3',
        status: 'ended',
        pending: [],
        unread: true,
        lastEventAtMs: 120,
      },
      {
        key: activeAttentionKey,
        turnId: 't4',
        status: 'needs_attention',
        pending: [{ id: 'req-active', reason: 'approval', summary: '仍在等待审批' }],
        unread: true,
        lastEventAtMs: 130,
      },
    ],
    notifications: [
      {
        id: 'n-hist-ended',
        key: histEndedKey,
        turnId: 't1',
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: '昨天的已完成任务',
        occurredAtMs: 100,
        read: false,
      },
      {
        id: 'n-hist-failed',
        key: histFailedKey,
        turnId: 't2',
        kind: { type: 'turn_ended', outcome: 'failed' },
        summary: '昨天的失败任务',
        occurredAtMs: 110,
        read: false,
      },
      {
        id: 'n-hist-sub',
        key: histSubKey,
        turnId: 't3',
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: '历史子代理任务',
        occurredAtMs: 120,
        read: false,
      },
    ],
  };

  let resolveSettings!: (v: Settings) => void;
  let receiveSettings!: (v: Settings) => void;
  let receiveSnapshot!: (v: PetSnapshot) => void;
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    notifySubagents: false,
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveSettings = resolve;
      }),
  );
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (cb) => {
    receiveSettings = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(initial);
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    receiveSnapshot = cb;
    return () => {};
  });
  const markReadMany = vi
    .spyOn(api, 'markReadMany')
    .mockResolvedValue({ ...initial, revision: 99 });

  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    // 快照先于设置到达：随后设置加载完毕，仅展示仍在等待审批的请求，不弹出 3 条历史结束/失败任务
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('review', expect.any(Number)),
    );
    expect(stack.hidden).toBe(true);
    resolveSettings(prefs);
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1));
    expect(stack.textContent).toContain('仍在等待审批');
    expect(stack.textContent).not.toContain('昨天的已完成任务');
    expect(stack.textContent).not.toContain('昨天的失败任务');
    expect(stack.textContent).not.toContain('历史子代理任务');

    // 打开子代理开关也不会把启动前的历史子代理任务弹出来
    receiveSettings({ ...prefs, revision: 2, notifySubagents: true });
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1);
    expect(stack.textContent).not.toContain('历史子代理任务');

    // 本次运行期间新完成的任务正常弹出，与待审批请求共存
    receiveSnapshot({
      revision: 2,
      sessions: [
        ...initial.sessions,
        {
          key: liveTaskKey,
          turnId: 't-live',
          status: 'ended',
          pending: [],
          unread: true,
          lastEventAtMs: 500,
        },
      ],
      notifications: [
        ...initial.notifications,
        {
          id: 'n-live-1',
          key: liveTaskKey,
          turnId: 't-live',
          kind: { type: 'turn_ended', outcome: 'completed' },
          summary: '本次新任务完成',
          occurredAtMs: 500,
          read: false,
        },
      ],
    });
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(2);
    expect(stack.textContent).toContain('本次新任务完成');
    expect(
      stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent,
    ).toBe('全部关闭 (2)');

    // 点击全部关闭仅批量标读当前展示的 2 个会话，不误标未弹出的 3 个历史未读会话
    stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')!.click();
    expect(stack.hidden).toBe(true);
    expect(markReadMany).toHaveBeenCalledTimes(1);
    expect(markReadMany.mock.calls[0]![0]).toEqual([activeAttentionKey, liveTaskKey]);
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('连续自动关闭超过 200 条未读任务后不淘汰复活旧气泡，且旧通知裁剪、断连与新回合审批解除后旧气泡均不回弹', async () => {
  vi.useFakeTimers();
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  const storage = createMemoryStorage();
  vi.stubGlobal('document', document);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.dataset.action === 'close_all') return rect(150, 250, 84, 22);
    if (this.localName === 'aside') return rect(6, 180, 228, 60);
    if (this.dataset.action === 'close') return rect(210, 186, 18, 18);
    return rect(14, 214, 60, 20);
  });

  let receiveSnapshot!: (v: PetSnapshot) => void;
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    bubbleAutoCloseSeconds: 5,
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 0, sessions: [], notifications: [] });
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    receiveSnapshot = cb;
    return () => {};
  });

  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const sessions: PetSnapshot['sessions'] = [];
    const notifications: PetSnapshot['notifications'] = [];
    let revision = 1;

    // 1. 连续完成 215 个不同会话任务且全部等待自动关闭（均保持 read: false）
    for (let i = 1; i <= 215; i++) {
      const key = { source: 'codex' as const, installationId: 'i1', sessionId: `s-${i}` };
      sessions.push({
        key,
        turnId: `t-${i}`,
        status: 'ended',
        pending: [],
        unread: true,
        lastEventAtMs: 1000 + i * 10,
      });
      notifications.push({
        id: `n-${i}`,
        key,
        turnId: `t-${i}`,
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: `任务 ${i} 完成`,
        occurredAtMs: 1000 + i * 10,
        read: false,
      });
      receiveSnapshot({
        revision: revision++,
        sessions: [...sessions],
        notifications: [...notifications],
      });
      const bubbles = stack.querySelectorAll('aside.bubble');
      expect(bubbles).toHaveLength(1);
      expect(bubbles[0]!.textContent).toContain(`任务 ${i} 完成`);

      // 到期自动关闭后应彻底清空，绝不因 dismissed 上限淘汰而复活 s-1 等旧气泡
      vi.advanceTimersByTime(5_000);
      expect(stack.hidden).toBe(true);
      expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);
    }

    // 2. 模拟后端历史裁剪掉了最早的 n-1 通知，且 s-1 仍保留 unread / 状态变为 unknown：绝不生成替身旧气泡
    const prunedNotifications = notifications.filter((n) => n.id !== 'n-1');
    const degradedSessions = sessions.map((s) =>
      s.key.sessionId === 's-1' ? { ...s, status: 'unknown' as const } : s,
    );
    receiveSnapshot({
      revision: revision++,
      sessions: degradedSessions,
      notifications: prunedNotifications,
    });
    expect(stack.hidden).toBe(true);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);

    // 3. 某会话新回合完成后在气泡尚未自动关闭前进入待审批，审批解除继续运行时不再回弹上一回合的完成气泡
    const multiTurnKey = {
      source: 'deepseek' as const,
      installationId: 'i2',
      sessionId: 'multi-turn',
    };
    const turn1EndNotif = {
      id: 'n-mt-1',
      key: multiTurnKey,
      turnId: '1',
      kind: { type: 'turn_ended' as const, outcome: 'completed' as const },
      summary: '第一回合完成',
      occurredAtMs: 9000,
      read: false,
    };
    receiveSnapshot({
      revision: revision++,
      sessions: [
        ...degradedSessions,
        {
          key: multiTurnKey,
          turnId: '1',
          status: 'ended',
          pending: [],
          unread: true,
          lastEventAtMs: 9000,
        },
      ],
      notifications: [...prunedNotifications, turn1EndNotif],
    });
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1);
    expect(stack.textContent).toContain('第一回合完成');

    receiveSnapshot({
      revision: revision++,
      sessions: [
        ...degradedSessions,
        {
          key: multiTurnKey,
          turnId: '2',
          status: 'needs_attention',
          pending: [{ id: 'req-mt-2', reason: 'approval', summary: '第二回合审批' }],
          unread: true,
          lastEventAtMs: 9100,
        },
      ],
      notifications: [...prunedNotifications, turn1EndNotif],
    });
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1);
    expect(stack.textContent).toContain('第二回合审批');

    receiveSnapshot({
      revision: revision++,
      sessions: [
        ...degradedSessions,
        {
          key: multiTurnKey,
          turnId: '2',
          status: 'running',
          pending: [],
          unread: true,
          lastEventAtMs: 9200,
        },
      ],
      notifications: [...prunedNotifications, turn1EndNotif],
    });
    expect(stack.hidden).toBe(true);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);
  } finally {
    handle.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
