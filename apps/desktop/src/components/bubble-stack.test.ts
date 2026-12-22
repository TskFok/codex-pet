import { beforeEach, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { api } from '../api';
import { listen } from '@tauri-apps/api/event';
import { bindReminder } from './pet-bindings';
import { mountPet } from './pet';
import fixture from '../../../../tests/fixtures/events/child-folding.json';
import type { PetSnapshot, Settings } from '../types';
import {
  deliverBubbleAction,
  singleAttentionSnapshot,
  createMemoryStorage,
} from './pet-bindings-test-support';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

beforeEach(() => {
  vi.spyOn(api, 'getEdgeState').mockResolvedValue({ side: null, dragging: false });
});

it('按气泡真实按钮位置发布命中，并忽略上一会话晚到的原生点击', async () => {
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
    if (this.localName === 'canvas') return rect(0, 0, 240, 320);
    if (this.localName === 'aside') return rect(4, 54, 232, 80);
    if (this.dataset.action === 'close') return rect(212, 60, 18, 18);
    if (this.dataset.action === 'session') return rect(12, 102, 60, 20);
    if (this.dataset.action === 'application') return rect(76, 102, 60, 20);
    return rect(140, 102, 56, 20);
  });
  let update!: (value: PetSnapshot) => void;
  const snapshot = singleAttentionSnapshot();
  const prefs: Settings = {
    revision: 3,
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
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const navigate = vi.spyOn(api, 'openSession').mockResolvedValue({ status: 'requested' });
  const canvas = document.querySelector('canvas')!;
  canvas.width = 480;
  canvas.height = 640;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  try {
    handle.pose({ width: 480, height: 640, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    await vi.waitFor(() =>
      expect(poses.mock.lastCall?.[0].bubbleInput?.buttons).toEqual([
        { bubble: 0, action: 'close', rect: { x: 424, y: 120, width: 36, height: 36 } },
        { bubble: 0, action: 'session', rect: { x: 24, y: 204, width: 120, height: 40 } },
        { bubble: 0, action: 'application', rect: { x: 152, y: 204, width: 120, height: 40 } },
        { bubble: 0, action: 'copy', rect: { x: 280, y: 204, width: 112, height: 40 } },
      ]),
    );
    expect(poses.mock.lastCall?.[0].bubbleInput?.backdrops).toEqual([
      {
        x: 8,
        y: 108,
        width: 464,
        height: 160,
        radius: 28,
      },
    ]);
    const before = poses.mock.lastCall![0].bubbleInput!.stamp;
    const changed = structuredClone(snapshot);
    changed.revision++;
    changed.sessions[0]!.key.sessionId = '新会话';
    update(changed);
    const after = poses.mock.lastCall![0].bubbleInput!.stamp;
    expect(after).toBeGreaterThan(before);
    deliverBubbleAction(before, 'session');
    expect(navigate).not.toHaveBeenCalled();
    deliverBubbleAction(after, 'session');
    expect(navigate).toHaveBeenCalledWith(changed.sessions[0]!.key, 'session');
    await vi.waitFor(() =>
      expect(document.querySelector('aside')?.textContent).toContain('已发送打开请求'),
    );
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('缩放或 DPI 变化及气泡按钮越界时按新掩码重测并裁剪，避免命中错位或校验拒绝', async () => {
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
  let cssWidth = 360,
    cssHeight = 480;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, cssWidth, cssHeight);
    if (this.localName === 'aside') return rect(4, 50, cssWidth - 8, 80);
    if (this.dataset.action === 'close') return rect(cssWidth - 26, 56, 18, 18);
    if (this.dataset.action === 'session') return rect(12, 98, 60, 20);
    if (this.dataset.action === 'application') return rect(76, 98, 60, 20);
    // 故意让 copy 按钮稍微越出右边界，模拟窄窗口溢出
    return rect(cssWidth - 30, 98, 40, 20);
  });
  const snapshot = singleAttentionSnapshot();
  const prefs: Settings = {
    revision: 3,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1.5, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const canvas = document.querySelector('canvas')!;
  canvas.width = 720;
  canvas.height = 960;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  try {
    handle.pose({ width: 720, height: 960, runs: [] }, { x: 0, y: 0, width: 360, height: 480 });
    await vi.waitFor(() => expect(poses.mock.lastCall?.[0].bubbleInput?.buttons.length).toBe(4));
    // 右边界越界按钮必须被裁剪在 mask.width 以内
    const initialCopy = poses.mock.lastCall![0].bubbleInput!.buttons[3]!;
    expect(initialCopy.rect.x + initialCopy.rect.width).toBeLessThanOrEqual(720);

    // 模拟从 150% (360x480 @2x = 720x960) 缩小为 100% (240x320 @1x = 240x320)，且 ResizeObserver 未在新 mask 后再次触发
    cssWidth = 240;
    cssHeight = 320;
    canvas.width = 240;
    canvas.height = 320;
    handle.pose({ width: 240, height: 320, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    const shrunk = poses.mock.lastCall![0];
    expect(shrunk.mask.width).toBe(240);
    expect(shrunk.bubbleInput?.buttons[1]).toEqual({
      bubble: 0,
      action: 'session',
      rect: { x: 12, y: 98, width: 60, height: 20 },
    });
    expect(shrunk.bubbleInput?.buttons[2]).toEqual({
      bubble: 0,
      action: 'application',
      rect: { x: 76, y: 98, width: 60, height: 20 },
    });
    for (const button of shrunk.bubbleInput!.buttons) {
      expect(button.rect.x).toBeGreaterThanOrEqual(0);
      expect(button.rect.y).toBeGreaterThanOrEqual(0);
      expect(button.rect.x + button.rect.width).toBeLessThanOrEqual(240);
      expect(button.rect.y + button.rect.height).toBeLessThanOrEqual(320);
    }
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('气泡初始即注册打开应用按钮热区，无需先点击打开会话即可直接唤起应用，且全局样式严格隐藏 [hidden] 元素', async () => {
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
    if (this.localName === 'canvas') return rect(0, 0, 240, 320);
    if (this.localName === 'aside') return rect(4, 54, 232, 80);
    if (this.dataset.action === 'close') return rect(212, 60, 18, 18);
    if (this.dataset.action === 'session') return rect(12, 102, 60, 20);
    if (this.dataset.action === 'application') return rect(76, 102, 60, 20);
    return rect(140, 102, 56, 20);
  });
  const snapshot = singleAttentionSnapshot();
  const prefs: Settings = {
    revision: 3,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const navigate = vi
    .spyOn(api, 'openSession')
    .mockResolvedValueOnce({ status: 'application_only', opened: true })
    .mockResolvedValueOnce({ status: 'application_only', opened: false });
  const canvas = document.querySelector('canvas')!;
  canvas.width = 480;
  canvas.height = 640;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  try {
    handle.pose({ width: 480, height: 640, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    await vi.waitFor(() =>
      expect(poses.mock.lastCall?.[0].bubbleInput?.buttons.map((b) => b.action)).toEqual([
        'close',
        'session',
        'application',
        'copy',
      ]),
    );
    const initialStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    // 直接点击「打开应用」无需先点「打开会话」即可一步唤起应用
    deliverBubbleAction(initialStamp, 'application');
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith(snapshot.sessions[0]!.key, 'application');
    await vi.waitFor(() =>
      expect(document.querySelector('aside')?.textContent).toContain('已发送打开应用请求'),
    );

    // 点击「打开会话」在不支持深链时仍只提示而不隐式唤起应用
    const currentStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(currentStamp, 'session');
    expect(navigate).toHaveBeenLastCalledWith(snapshot.sessions[0]!.key, 'session');
    await vi.waitFor(() =>
      expect(document.querySelector('aside')?.textContent).toContain('可以打开应用'),
    );

    const styles = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../styles.css', import.meta.url), 'utf8'),
    );
    expect(styles).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('点击关闭按钮隐藏提示框并释放气泡热区，无关刷新不重新弹出，新提醒到来时再次显示', async () => {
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
    if (this.localName === 'canvas') return rect(0, 0, 240, 320);
    if (this.localName === 'aside') return rect(4, 54, 232, 80);
    if (this.dataset.action === 'close') return rect(212, 60, 18, 18);
    return this.dataset.action === 'session' ? rect(12, 102, 60, 20) : rect(76, 102, 56, 20);
  });
  let update!: (value: PetSnapshot) => void;
  const snapshot = singleAttentionSnapshot();
  const prefs: Settings = {
    revision: 3,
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
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 320;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    handle.pose(
      { width: 240, height: 320, runs: [[200, 80, 160]] },
      { x: 0, y: 0, width: 240, height: 320 },
    );
    await vi.waitFor(() => expect(stack.hidden).toBe(false));
    const closeStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(closeStamp, 'close');
    expect(stack.hidden).toBe(true);
    expect(stack.textContent).toBe('');
    expect(poses.mock.lastCall?.[0].bubbleInput).toBeUndefined();
    expect(poses.mock.lastCall?.[0].mask.runs).toEqual([[200, 80, 160]]);

    // 同一提醒收到无关快照更新时保持关闭
    const unrelated = structuredClone(snapshot);
    unrelated.revision += 1;
    update(unrelated);
    expect(stack.hidden).toBe(true);

    // 收到新的待处理请求时重新弹出提示框，且直接点击关闭按钮也可关闭
    const fresh = structuredClone(unrelated);
    fresh.revision += 1;
    fresh.sessions[0]!.pending = [{ id: 'req-new', reason: 'answer', summary: '请确认下一步' }];
    update(fresh);
    expect(stack.hidden).toBe(false);
    expect(stack.textContent).toContain('请确认下一步');
    const closeButton = stack.querySelector<HTMLButtonElement>('button[data-action="close"]')!;
    closeButton.click();
    expect(stack.hidden).toBe(true);
    expect(poses.mock.lastCall?.[0].bubbleInput).toBeUndefined();
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('宠物加载失败提示框也包含关闭按钮且可关闭', async () => {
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
    if (this.localName === 'canvas') return rect(0, 0, 240, 320);
    if (this.localName === 'aside') return rect(4, 70, 232, 64);
    return rect(212, 76, 18, 18);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const prefs: Settings = {
    revision: 1,
    fps: 30,
    sound: false,
    autostart: false,
    mutedSources: [],
    petId: 'missing-pet',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  vi.spyOn(api, 'asset').mockRejectedValue(new Error('not found'));
  const canvas = document.querySelector('canvas')!;
  canvas.setAttribute('aria-label', 'ChatGPT娘');
  canvas.width = 240;
  canvas.height = 320;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn(), mount: vi.fn() };
  const mountDefault = vi.fn().mockResolvedValue(undefined);
  const handle = bindReminder(
    canvas,
    { renderer, mountDefault } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    handle.pose({ width: 240, height: 320, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    await vi.waitFor(() => expect(stack.hidden).toBe(false));
    expect(stack.textContent).toContain('无法加载所选桌宠');
    expect(canvas.getAttribute('aria-label')).toBe('ChatGPT娘');
    expect(poses.mock.lastCall?.[0].bubbleInput?.buttons.map((b) => b.action)).toEqual(['close']);
    deliverBubbleAction(poses.mock.lastCall![0].bubbleInput!.stamp, 'close');
    expect(stack.hidden).toBe(true);
    expect(poses.mock.lastCall?.[0].bubbleInput).toBeUndefined();
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('气泡按是否包含操作按钮切换 has-actions 类，并在多行发言增高时同步最新背景与热区', async () => {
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
  let bubbleTop = 140;
  let bubbleHeight = 64;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, bubbleTop - idx * (bubbleHeight + 6), 228, bubbleHeight);
    }
    const parent = this.closest<HTMLElement>('aside');
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = bubbleTop - idx * (bubbleHeight + 6);
    if (this.dataset.action === 'close') return rect(210, top + 6, 18, 18);
    return rect(16, top + bubbleHeight - 26, 52, 20);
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
  vi.spyOn(api, 'interruptPetActivity').mockResolvedValue(undefined);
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

    // 1. 纯发言气泡（DeepSeek 较长多行想法）不带 has-actions，并按真实增高后的高度同步 backdrops
    bubbleTop = 124;
    bubbleHeight = 110;
    const longThought = '今天桌面好安静呀，我去右边巡逻一圈顺便伸个大大的懒腰，有事随时叫我哦~';
    deliverEvent('pet:activity', {
      id: 'deepseek-activity:long',
      phase: 'start',
      state: 'waving',
      thought: longThought,
      thoughtDurationMs: 5200,
    });
    const thoughtBubble = stack.querySelector<HTMLElement>('aside.bubble')!;
    expect(stack.hidden).toBe(false);
    expect(thoughtBubble.classList.contains('has-actions')).toBe(false);
    expect(thoughtBubble.querySelector('.bubble-detail')?.textContent).toBe(longThought);
    expect(poses.mock.lastCall?.[0].bubbleInput?.backdrops).toEqual([
      {
        x: 6,
        y: 124,
        width: 228,
        height: 110,
        radius: 14,
      },
    ]);
    const pose = poses.mock.lastCall![0];
    expect(pose.petMask?.runs).toEqual([[300, 80, 160]]);
    expect(pose.mask.runs).toContainEqual([180, 6, 234]);
    renderer.triggerInteractionEffect.mockClear();
    handle.click({ x: 0.5, y: 180 / 440 });
    expect(renderer.triggerInteractionEffect).not.toHaveBeenCalled();

    // 2. 双击互动面板与通知提醒均带有操作按钮，应启用 has-actions；逐个关闭后隐藏堆栈
    bubbleTop = 186;
    bubbleHeight = 54;
    handle.click({ x: 0.5, y: 0.8, clickCount: 2 });
    const panelBubble = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble')).find((el) =>
      el.textContent?.includes('投喂'),
    )!;
    expect(panelBubble.classList.contains('has-actions')).toBe(true);

    const urgent = structuredClone(fixture.expected) as PetSnapshot;
    urgent.revision = 2;
    update(urgent);
    const reminderBubble = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble')).find(
      (el) => el.textContent?.includes('待审批'),
    )!;
    expect(reminderBubble.classList.contains('has-actions')).toBe(true);

    for (const closeBtn of Array.from(
      stack.querySelectorAll<HTMLButtonElement>('button[data-action="close"]'),
    )) {
      closeBtn.click();
    }
    expect(stack.hidden).toBe(true);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('任务完成后支持多气泡向上逐层叠加，新的任务提醒、自主发言与点击互动均可显示并独立操作', async () => {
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
      // 模拟 column-reverse：index 越大越靠上（y 越小），4 层都在窗口内
      return rect(6, 186 - idx * 60, 228, 54);
    }
    if (this.dataset.action === 'close_all') return rect(158, 250, 76, 22);
    const parent = this.closest<HTMLElement>('aside');
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = 186 - idx * 60;
    if (this.dataset.action === 'close') return rect(210, top + 6, 18, 18);
    if (this.dataset.action === 'session') return rect(14, top + 30, 60, 20);
    return rect(78, top + 30, 56, 20);
  });

  const keyA = { source: 'codex' as const, installationId: 'i1', sessionId: 'task-a' };
  const keyB = { source: 'deepseek' as const, installationId: 'i2', sessionId: 'task-b' };
  let update!: (value: PetSnapshot) => void;
  const idleSnapshot: PetSnapshot = { revision: 0, sessions: [], notifications: [] };
  const endedA: PetSnapshot = {
    revision: 1,
    sessions: [
      { key: keyA, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 100 },
    ],
    notifications: [
      {
        id: 'end-a',
        key: keyA,
        turnId: 't1',
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: '任务 A 已完成',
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
  vi.spyOn(api, 'snapshot').mockResolvedValue(idleSnapshot);
  const openSession = vi.spyOn(api, 'openSession').mockResolvedValue({ status: 'requested' });
  vi.spyOn(api, 'interruptPetActivity').mockResolvedValue(undefined);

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
    update(endedA);
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1));
    expect(stack.classList.contains('is-stacked')).toBe(false);
    expect(stack.querySelectorAll('aside.bubble')[0]!.textContent).toContain('任务 A 已完成');

    // 任务 A 招手动画播完回到 idle，但任务 A 气泡仍未关闭
    handle.animationEnded('waving', 700);
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', 700);

    // 1. 第二个任务完成：向上叠加第 2 层气泡，两层同时可见
    update({
      revision: 2,
      sessions: [
        endedA.sessions[0]!,
        { key: keyB, turnId: 't2', status: 'ended', pending: [], unread: true, lastEventAtMs: 200 },
      ],
      notifications: [
        endedA.notifications[0]!,
        {
          id: 'end-b',
          key: keyB,
          turnId: 't2',
          kind: { type: 'turn_ended', outcome: 'completed' },
          summary: '任务 B 已完成',
          occurredAtMs: 200,
          read: false,
        },
      ],
    });
    handle.animationEnded('waving', 1400);

    let bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(2);
    expect(stack.classList.contains('is-stacked')).toBe(true);
    expect(bubbles[0]!.textContent).toContain('任务 A 已完成');
    expect(bubbles[1]!.textContent).toContain('任务 B 已完成');
    expect(poses.mock.lastCall?.[0].bubbleInput?.backdrops).toEqual([
      { x: 6, y: 186, width: 228, height: 54, radius: 14 },
      { x: 6, y: 126, width: 228, height: 54, radius: 14 },
      { x: 158, y: 250, width: 76, height: 22, radius: 11 },
    ]);

    // 2. 任务完成后收到 DeepSeek 新对话：不再被拦截，向上叠加第 3 层气泡
    deliverEvent('pet:activity', {
      id: 'deepseek-activity:after-task',
      phase: 'start',
      state: 'running-right',
      thought: '任务做完啦，我去逛一圈~',
      thoughtDurationMs: 4000,
    });
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(3);
    expect(bubbles[2]!.textContent).toContain('任务做完啦，我去逛一圈~');

    // 3. 点击桌宠产生新的互动对话：向上叠加第 4 层气泡
    handle.click({ x: 0.5, y: 0.68, clickCount: 1 });
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(4);
    expect(bubbles[3]!.textContent).toContain('摸摸头');
    expect(poses.mock.lastCall?.[0].bubbleInput?.backdrops).toHaveLength(5);

    // 4. 通过原生点击指定第 2 层（bubble=1）的打开会话按钮，精确命中任务 B
    const stampForOpen = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(stampForOpen, 'session', 1);
    expect(openSession).toHaveBeenCalledWith(keyB, 'session');

    // 5. 关闭第 1 层（bubble=0，任务 A）后，其余 3 个气泡保持可见且自动下移索引
    const stampForClose = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(stampForClose, 'close', 0);
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(3);
    expect(bubbles[0]!.textContent).toContain('任务 B 已完成');
    expect(bubbles[0]!.dataset.bubbleIndex).toBe('0');
    expect(bubbles[1]!.textContent).toContain('任务做完啦，我去逛一圈~');
    expect(bubbles[1]!.dataset.bubbleIndex).toBe('1');
    expect(bubbles[2]!.textContent).toContain('摸摸头');
    expect(bubbles[2]!.dataset.bubbleIndex).toBe('2');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('点击全部关闭按钮可一次性关闭所有可见、排队中及互动气泡并批量标为已读', async () => {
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
    sessionId: `session-${i + 1}`,
  }));
  const idleSnapshot: PetSnapshot = { revision: 0, sessions: [], notifications: [] };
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
      id: `n-${i + 1}`,
      key,
      turnId: `t-${i + 1}`,
      kind: { type: 'turn_ended' as const, outcome: 'completed' as const },
      summary: `任务 ${i + 1} 已完成`,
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
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let update!: (value: PetSnapshot) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
    update = receive;
    return () => {};
  });
  const snapshotSpy = vi.spyOn(api, 'snapshot').mockResolvedValue(idleSnapshot);
  const markReadMany = vi.spyOn(api, 'markReadMany').mockResolvedValue({
    ...manySnapshot,
    revision: 2,
    sessions: manySnapshot.sessions.map((s) => ({ ...s, unread: false })),
    notifications: manySnapshot.notifications.map((n) => ({ ...n, read: true })),
  });

  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn(), triggerInteractionEffect: vi.fn() };
  let handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  try {
    handle.pose(
      { width: 240, height: 440, runs: [[300, 80, 160]] },
      { x: 0, y: 0, width: 240, height: 440 },
    );
    let stack = document.querySelector<HTMLElement>('.bubble-stack')!;
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)),
    );
    update(manySnapshot);
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(4));

    // 再叠加 1 个点击互动气泡，总计 6 个气泡（屏幕显示 4 个）
    handle.click({ x: 0.5, y: 0.68, clickCount: 1 });
    const closeAllBtn = stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')!;
    expect(closeAllBtn).toBeTruthy();
    expect(closeAllBtn.textContent).toBe('全部关闭 (6)');
    expect(poses.mock.lastCall?.[0].bubbleInput?.buttons).toContainEqual({
      bubble: 0,
      action: 'close_all',
      rect: { x: 150, y: 250, width: 84, height: 22 },
    });

    // 通过原生气泡点击触发 close_all，一次性清空全部 6 个气泡（含排队中的第 5 条提醒）
    const closeAllStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(closeAllStamp, 'close_all', 0);

    expect(stack.hidden).toBe(true);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);
    expect(stack.querySelector('button[data-action="close_all"]')).toBeNull();
    expect(poses.mock.lastCall?.[0].bubbleInput).toBeUndefined();
    expect(poses.mock.lastCall?.[0].mask.runs).toEqual([[300, 80, 160]]);
    expect(markReadMany).toHaveBeenCalledTimes(1);
    expect(markReadMany.mock.calls[0]![0]).toHaveLength(5);

    // 重新打开宠物后，即使后端仍含这 5 条历史记录，也全部保持关闭状态
    handle.stop();
    snapshotSpy.mockResolvedValue(manySnapshot);
    renderer.setState.mockClear();
    renderer.setFps.mockClear();
    handle = bindReminder(
      canvas,
      { renderer } as unknown as ReturnType<typeof mountPet>,
      poses,
      vi.fn(),
    );
    stack = document.querySelector<HTMLElement>('.bubble-stack')!;
    await vi.waitFor(() => {
      expect(renderer.setFps).toHaveBeenCalledWith(30);
      expect(renderer.setState).toHaveBeenCalled();
    });
    expect(stack.hidden).toBe(true);
    expect(stack.querySelectorAll('aside.bubble')).toHaveLength(0);
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('多个气泡超出容器可用高度时自动按优先级裁剪，避免顶部气泡头部被截断并在关闭或放大窗口后自动补位', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  let resizeCallback: (() => void) | undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resizeCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;

  // 模拟真实 flex-direction: column-reverse 布局：bottom 固定在 75vw + 6px，max-height = 100vh - 75vw - 10px
  let canvasWidth = 240;
  let canvasHeight = 440;
  let bubbleHeight = 92;
  const gap = 4;
  const closeAllHeight = 20;

  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, 0, canvasWidth, canvasHeight);
    const petStageHeight = canvasWidth * 0.75;
    const stackBottom = canvasHeight - petStageHeight - 6;
    const stackMaxHeight = canvasHeight - petStageHeight - 10;
    const bubbleNodes = Array.from(
      document.querySelectorAll<HTMLElement>('.bubble-stack aside.bubble:not([hidden])'),
    );
    const closeAllNode = document.querySelector<HTMLElement>(
      '.bubble-stack button[data-action="close_all"]:not([hidden])',
    );
    const hasCloseAll = Boolean(closeAllNode);
    const totalContentHeight =
      bubbleNodes.length * bubbleHeight +
      (hasCloseAll ? closeAllHeight : 0) +
      Math.max(0, bubbleNodes.length + (hasCloseAll ? 1 : 0) - 1) * gap;

    if (this.classList.contains('bubble-stack')) {
      const renderedHeight = Math.min(totalContentHeight, stackMaxHeight);
      return rect(6, stackBottom - renderedHeight, canvasWidth - 12, renderedHeight);
    }
    if (this.dataset.action === 'close_all') {
      return rect(canvasWidth - 90, stackBottom - closeAllHeight, 84, closeAllHeight);
    }
    const baseBottom = hasCloseAll ? stackBottom - closeAllHeight - gap : stackBottom;
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      const bottom = baseBottom - idx * (bubbleHeight + gap);
      return rect(6, bottom - bubbleHeight, canvasWidth - 12, bubbleHeight);
    }
    const parent = this.closest<HTMLElement>('aside');
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = baseBottom - idx * (bubbleHeight + gap) - bubbleHeight;
    if (this.dataset.action === 'close') return rect(canvasWidth - 28, top + 6, 16, 16);
    return rect(14, top + bubbleHeight - 24, 56, 18);
  });

  const keyOld = { source: 'codex' as const, installationId: 'i1', sessionId: 'old-ended' };
  const keyUrgent = {
    source: 'deepseek' as const,
    installationId: 'i2',
    sessionId: 'urgent-approval',
  };
  const keyNew = { source: 'antigravity' as const, installationId: 'i3', sessionId: 'new-ended' };
  const threeBubblesSnapshot: PetSnapshot = {
    revision: 1,
    sessions: [
      { key: keyOld, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 100 },
      {
        key: keyUrgent,
        turnId: 't2',
        status: 'needs_attention',
        pending: [{ id: 'req-1', reason: 'approval', summary: '需要审批的命令' }],
        unread: true,
        lastEventAtMs: 150,
      },
      { key: keyNew, turnId: 't3', status: 'ended', pending: [], unread: true, lastEventAtMs: 200 },
    ],
    notifications: [
      {
        id: 'n-old',
        key: keyOld,
        turnId: 't1',
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: '旧任务完成',
        occurredAtMs: 100,
        read: false,
      },
      {
        id: 'n-new',
        key: keyNew,
        turnId: 't3',
        kind: { type: 'turn_ended', outcome: 'completed' },
        summary: '最新任务完成',
        occurredAtMs: 200,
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
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 0, sessions: [], notifications: [] });
  vi.spyOn(api, 'markRead').mockResolvedValue(threeBubblesSnapshot);

  const canvas = document.querySelector('canvas')!;
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    handle.pose(
      { width: canvasWidth, height: canvasHeight, runs: [[300, 80, 160]] },
      { x: 0, y: 0, width: canvasWidth, height: canvasHeight },
    );
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)),
    );
    update(threeBubblesSnapshot);
    // 1. 240x440 可用高度 250px，3 个 92px 气泡 + 全部关闭按钮合计 308px，会自动裁剪为 2 个（保留紧急审批 + 最新任务）
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(2));
    let bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles[0]!.textContent).toContain('需要审批的命令');
    expect(bubbles[0]!.dataset.bubbleIndex).toBe('0');
    expect(bubbles[1]!.textContent).toContain('最新任务完成');
    expect(bubbles[1]!.dataset.bubbleIndex).toBe('1');
    expect(
      stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent,
    ).toBe('全部关闭 (3)');
    expect(stack.classList.contains('has-close-all')).toBe(true);
    // 所有可见气泡的背景与关闭按钮均完整落在容器顶部边界（y >= 4）内，顶部气泡头部无截断
    for (const backdrop of poses.mock.lastCall![0].bubbleInput!.backdrops!) {
      expect(backdrop.y).toBeGreaterThanOrEqual(4);
    }

    // 2. 窗口放大到 150%（360x660，可用高度 380px）后，ResizeObserver 自动展开显示全部 3 个气泡
    canvasWidth = 360;
    canvasHeight = 660;
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    resizeCallback?.();
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(3);
    expect(bubbles[0]!.textContent).toContain('旧任务完成');
    expect(bubbles[1]!.textContent).toContain('需要审批的命令');
    expect(bubbles[2]!.textContent).toContain('最新任务完成');

    // 3. 窗口缩小到 75%（180x330，可用高度 185px）时，连 2 个 92px 气泡也会溢出（212px > 185px），自动裁剪为 1 个紧急气泡且仍保留“全部关闭 (3)”
    canvasWidth = 180;
    canvasHeight = 330;
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    resizeCallback?.();
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]!.textContent).toContain('需要审批的命令');
    expect(
      stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent,
    ).toBe('全部关闭 (3)');
    expect(stack.classList.contains('has-close-all')).toBe(true);

    // 4. 恢复 100% 且微幅溢出容器顶边（y = 1 < stackTop = 4）时同样自动裁剪，关闭顶部气泡后排队气泡自动补位
    canvasWidth = 240;
    canvasHeight = 440;
    bubbleHeight = 73; // 3 * 73 + 20 + 12 = 251px > 250px -> 顶部气泡 top = 3 < 4
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    resizeCallback?.();
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0]!.textContent).toContain('需要审批的命令');
    expect(bubbles[1]!.textContent).toContain('最新任务完成');

    // 关闭“最新任务完成”后，排队中的“旧任务完成”自动补位显示
    bubbles[1]!.querySelector<HTMLButtonElement>('button[data-action="close"]')!.click();
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0]!.textContent).toContain('旧任务完成');
    expect(bubbles[1]!.textContent).toContain('需要审批的命令');
    expect(
      stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent,
    ).toBe('全部关闭 (2)');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
