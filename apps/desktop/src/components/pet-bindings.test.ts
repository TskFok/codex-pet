import { parseHTML } from 'linkedom';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { PetRenderer } from '../animation/renderer';
import { bindReminder } from './pet-bindings';
import { mountPet } from './pet';
import type { EdgePeekState, PetActivityEvent, PetSnapshot, Settings } from '../types';
import fixture from '../../../../tests/fixtures/events/child-folding.json';
import dragonModelUrl from '../../../../pet-output/chatgpt-dragon-3d/package/model.vrm?url';
import neroModelUrl from '../../../../pet-output/nero-padoru-3d/package/model.vrm?url';
import darkAngelModelUrl from '../../../../pet-output/dark-angel-3d/package/model.vrm?url';
import deepModelUrl from '../../../../pet-output/deep-3d/package/model.vrm?url';
import mioModelUrl from '../../../../pet-output/mio-3d/package/model.vrm?url';
import mioWavingUrl from '../../../../pet-output/mio-3d/package/animations/waving.vrma?url';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

beforeEach(() => {
  vi.spyOn(api, 'getEdgeState').mockResolvedValue({ side: null, dragging: false });
});

function deliverBubbleAction(stamp: number, action: string, bubble = 0) {
  const handler = vi.mocked(listen).mock.lastCall?.[1];
  if (!handler) throw new Error('缺少气泡输入监听');
  handler({ event: 'pet:bubble-action', id: 1, payload: { stamp, bubble, action } });
}

function singleAttentionSnapshot(): PetSnapshot {
  const snap = structuredClone(fixture.expected) as PetSnapshot;
  snap.sessions = [snap.sessions[0]];
  snap.notifications = snap.notifications.filter((n) => n.key.sessionId === snap.sessions[0].key.sessionId);
  return snap;
}

it('在自定义和内置 VRM 桌宠间切换时加载对应资源并更新名称', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const prefs: Settings = {
    revision: 1, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'custom-vrm',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let receive!: (value: Settings) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (update) => { receive = update; return () => {}; });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  const asset = vi.spyOn(api, 'asset').mockResolvedValue({
    manifest: {
      version: 2,
      id: 'custom-vrm',
      name: '自定义3D宠',
      model: { path: 'model.vrm', scale: 1, yOffset: 0, cameraFov: 26, cameraDistance: 2.45, cameraTargetY: 0.52 },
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
  snapshot.sessions[0].project = { name: '私有项目' };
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
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('review', expect.any(Number)));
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

it('按气泡真实按钮位置发布命中，并忽略上一会话晚到的原生点击', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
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
    revision: 3, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => { update = receive; return () => {}; });
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const navigate = vi.spyOn(api, 'openSession').mockResolvedValue({ status: 'requested' });
  const canvas = document.querySelector('canvas')!;
  canvas.width = 480;
  canvas.height = 640;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  try {
    handle.pose({ width: 480, height: 640, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    await vi.waitFor(() => expect(poses.mock.lastCall?.[0].bubbleInput?.buttons).toEqual([
      { bubble: 0, action: 'close', rect: { x: 424, y: 120, width: 36, height: 36 } },
      { bubble: 0, action: 'session', rect: { x: 24, y: 204, width: 120, height: 40 } },
      { bubble: 0, action: 'application', rect: { x: 152, y: 204, width: 120, height: 40 } },
      { bubble: 0, action: 'copy', rect: { x: 280, y: 204, width: 112, height: 40 } },
    ]));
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
    changed.sessions[0].key.sessionId = '新会话';
    update(changed);
    const after = poses.mock.lastCall![0].bubbleInput!.stamp;
    expect(after).toBeGreaterThan(before);
    deliverBubbleAction(before, 'session');
    expect(navigate).not.toHaveBeenCalled();
    deliverBubbleAction(after, 'session');
    expect(navigate).toHaveBeenCalledWith(changed.sessions[0].key, 'session');
    await vi.waitFor(() => expect(document.querySelector('aside')?.textContent).toContain('已发送打开请求'));
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('缩放或 DPI 变化及气泡按钮越界时按新掩码重测并裁剪，避免命中错位或校验拒绝', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  let cssWidth = 360, cssHeight = 480;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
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
    revision: 3, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'chatgpt-dragon-3d',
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  try {
    handle.pose({ width: 720, height: 960, runs: [] }, { x: 0, y: 0, width: 360, height: 480 });
    await vi.waitFor(() => expect(poses.mock.lastCall?.[0].bubbleInput?.buttons.length).toBe(4));
    // 右边界越界按钮必须被裁剪在 mask.width 以内
    const initialCopy = poses.mock.lastCall![0].bubbleInput!.buttons[3];
    expect(initialCopy.rect.x + initialCopy.rect.width).toBeLessThanOrEqual(720);

    // 模拟从 150% (360x480 @2x = 720x960) 缩小为 100% (240x320 @1x = 240x320)，且 ResizeObserver 未在新 mask 后再次触发
    cssWidth = 240;
    cssHeight = 320;
    canvas.width = 240;
    canvas.height = 320;
    handle.pose({ width: 240, height: 320, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    const shrunk = poses.mock.lastCall![0];
    expect(shrunk.mask.width).toBe(240);
    expect(shrunk.bubbleInput?.buttons[1]).toEqual({ bubble: 0, action: 'session', rect: { x: 12, y: 98, width: 60, height: 20 } });
    expect(shrunk.bubbleInput?.buttons[2]).toEqual({ bubble: 0, action: 'application', rect: { x: 76, y: 98, width: 60, height: 20 } });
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 320);
    if (this.localName === 'aside') return rect(4, 54, 232, 80);
    if (this.dataset.action === 'close') return rect(212, 60, 18, 18);
    if (this.dataset.action === 'session') return rect(12, 102, 60, 20);
    if (this.dataset.action === 'application') return rect(76, 102, 60, 20);
    return rect(140, 102, 56, 20);
  });
  const snapshot = singleAttentionSnapshot();
  const prefs: Settings = {
    revision: 3, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const navigate = vi.spyOn(api, 'openSession')
    .mockResolvedValueOnce({ status: 'application_only', opened: true })
    .mockResolvedValueOnce({ status: 'application_only', opened: false });
  const canvas = document.querySelector('canvas')!;
  canvas.width = 480;
  canvas.height = 640;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  try {
    handle.pose({ width: 480, height: 640, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    await vi.waitFor(() => expect(poses.mock.lastCall?.[0].bubbleInput?.buttons.map(b => b.action)).toEqual([
      'close', 'session', 'application', 'copy',
    ]));
    const initialStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    // 直接点击「打开应用」无需先点「打开会话」即可一步唤起应用
    deliverBubbleAction(initialStamp, 'application');
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenLastCalledWith(snapshot.sessions[0].key, 'application');
    await vi.waitFor(() => expect(document.querySelector('aside')?.textContent).toContain('已发送打开应用请求'));

    // 点击「打开会话」在不支持深链时仍只提示而不隐式唤起应用
    const currentStamp = poses.mock.lastCall![0].bubbleInput!.stamp;
    deliverBubbleAction(currentStamp, 'session');
    expect(navigate).toHaveBeenLastCalledWith(snapshot.sessions[0].key, 'session');
    await vi.waitFor(() => expect(document.querySelector('aside')?.textContent).toContain('可以打开应用'));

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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 320);
    if (this.localName === 'aside') return rect(4, 54, 232, 80);
    if (this.dataset.action === 'close') return rect(212, 60, 18, 18);
    return this.dataset.action === 'session' ? rect(12, 102, 60, 20) : rect(76, 102, 56, 20);
  });
  let update!: (value: PetSnapshot) => void;
  const snapshot = singleAttentionSnapshot();
  const prefs: Settings = {
    revision: 3, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => { update = receive; return () => {}; });
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 320;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    handle.pose({ width: 240, height: 320, runs: [[200, 80, 160]] }, { x: 0, y: 0, width: 240, height: 320 });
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
    fresh.sessions[0].pending = [{ id: 'req-new', reason: 'answer', summary: '请确认下一步' }];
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 320);
    if (this.localName === 'aside') return rect(4, 70, 232, 64);
    return rect(212, 76, 18, 18);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const prefs: Settings = {
    revision: 1, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'missing-pet',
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
  const handle = bindReminder(canvas, { renderer, mountDefault } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    handle.pose({ width: 240, height: 320, runs: [] }, { x: 0, y: 0, width: 240, height: 320 });
    await vi.waitFor(() => expect(stack.hidden).toBe(false));
    expect(stack.textContent).toContain('无法加载所选桌宠');
    expect(canvas.getAttribute('aria-label')).toBe('ChatGPT娘');
    expect(poses.mock.lastCall?.[0].bubbleInput?.buttons.map(b => b.action)).toEqual(['close']);
    deliverBubbleAction(poses.mock.lastCall![0].bubbleInput!.stamp, 'close');
    expect(stack.hidden).toBe(true);
    expect(poses.mock.lastCall?.[0].bubbleInput).toBeUndefined();
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('任务完成动作播完后自动切回待机或运行中，无关刷新不重播，新完成或失败再触发一次', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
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
    setState: vi.fn(), setFps: vi.fn(), setEdgePeekUrgent: vi.fn(), setMouseReactionEnabled: vi.fn(),
  };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('waving', expect.any(Number)));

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
        { key: keyB, turnId: 't2', status: 'running', pending: [], unread: false, lastEventAtMs: 200 },
      ],
    };
    update(runningB);
    expect(renderer.setState).toHaveBeenLastCalledWith('running', expect.any(Number));

    // 会话 B 完成时触发新的 waving，并在播完后回到 idle
    const endedB: PetSnapshot = {
      revision: 4,
      sessions: [
        initial.sessions[0],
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
        { key: keyB, turnId: 't3', status: 'failed', pending: [], unread: true, lastEventAtMs: 400 },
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
      sessions: [{ ...failedB.sessions[0], unread: false }],
      notifications: [{ ...failedB.notifications[0], read: true }],
    });
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', expect.any(Number));

    const stopped = {
      ...failedB.sessions[0], status: 'interrupted' as const, turnId: 't4', lastEventAtMs: 500,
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
      ...stopped, status: 'needs_attention' as const, pending: [{ id: 'q1', reason: 'answer' as const }],
    };
    update({ revision: 9, sessions: [question], notifications: [] });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number));
    update({ revision: 10, sessions: [question], notifications: [] });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number));
    update({ revision: 11, sessions: [{ ...question, pending: [{ ...question.pending[0], id: 'q2' }] }], notifications: [] });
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

it('支持点击桌宠触发部位互动、双击快捷面板按钮及真实任务提醒与互动气泡共存叠加', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(4, 174 - idx * 86, 232, 80);
    }
    const parent = this.closest('aside') as HTMLElement | null;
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
    revision: 1, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => { update = receive; return () => {}; });
  vi.spyOn(api, 'snapshot').mockResolvedValue(idleSnapshot);
  const openNotifications = vi.spyOn(api, 'openNotifications').mockResolvedValue(undefined);
  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const poses = vi.fn<(pose: import('./pet-bindings').InputPose) => void>();
  const renderer = { setState: vi.fn(), setFps: vi.fn(), triggerInteractionEffect: vi.fn() };
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const deliverEvent = (name: string, payload: unknown) => {
    const call = [...vi.mocked(listen).mock.calls].reverse().find(([eventName]) => eventName === name);
    if (!call) throw new Error(`缺少 ${name} 事件监听`);
    call[1]({ event: name, id: 1, payload });
  };
  try {
    handle.pose({ width: 240, height: 440, runs: [[300, 80, 160]] }, { x: 0, y: 0, width: 240, height: 440 });
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));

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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const deliverEvent = (name: string, payload: unknown) => {
    const call = [...vi.mocked(listen).mock.calls].reverse().find(([eventName]) => eventName === name);
    if (!call) throw new Error(`缺少 ${name} 事件监听`);
    call[1]({ event: name, id: 1, payload });
  };
  try {
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));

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
    deliverEvent('pet:activity', { id: 'deepseek-activity:2', phase: 'start', state: 'running-left' });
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

it('气泡按是否包含操作按钮切换 has-actions 类，并在多行发言增高时同步最新背景与热区', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  let bubbleTop = 140;
  let bubbleHeight = 64;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, bubbleTop - idx * (bubbleHeight + 6), 228, bubbleHeight);
    }
    const parent = this.closest('aside') as HTMLElement | null;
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const deliverEvent = (name: string, payload: unknown) => {
    const call = [...vi.mocked(listen).mock.calls].reverse().find(([eventName]) => eventName === name);
    if (!call) throw new Error(`缺少 ${name} 事件监听`);
    call[1]({ event: name, id: 1, payload });
  };
  try {
    handle.pose({ width: 240, height: 440, runs: [[300, 80, 160]] }, { x: 0, y: 0, width: 240, height: 440 });
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));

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
    const reminderBubble = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble')).find((el) =>
      el.textContent?.includes('待审批'),
    )!;
    expect(reminderBubble.classList.contains('has-actions')).toBe(true);

    for (const closeBtn of Array.from(stack.querySelectorAll<HTMLButtonElement>('button[data-action="close"]'))) {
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      // 模拟 column-reverse：index 越大越靠上（y 越小），4 层都在窗口内
      return rect(6, 186 - idx * 60, 228, 54);
    }
    if (this.dataset.action === 'close_all') return rect(158, 250, 76, 22);
    const parent = this.closest('aside') as HTMLElement | null;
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const deliverEvent = (name: string, payload: unknown) => {
    const call = [...vi.mocked(listen).mock.calls].reverse().find(([eventName]) => eventName === name);
    if (!call) throw new Error(`缺少 ${name} 事件监听`);
    call[1]({ event: name, id: 1, payload });
  };
  try {
    handle.pose({ width: 240, height: 440, runs: [[300, 80, 160]] }, { x: 0, y: 0, width: 240, height: 440 });
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));
    update(endedA);
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1));
    expect(stack.classList.contains('is-stacked')).toBe(false);
    expect(stack.querySelectorAll('aside.bubble')[0].textContent).toContain('任务 A 已完成');

    // 任务 A 招手动画播完回到 idle，但任务 A 气泡仍未关闭
    handle.animationEnded('waving', 700);
    expect(renderer.setState).toHaveBeenLastCalledWith('idle', 700);

    // 1. 第二个任务完成：向上叠加第 2 层气泡，两层同时可见
    update({
      revision: 2,
      sessions: [
        endedA.sessions[0],
        { key: keyB, turnId: 't2', status: 'ended', pending: [], unread: true, lastEventAtMs: 200 },
      ],
      notifications: [
        endedA.notifications[0],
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
    expect(bubbles[0].textContent).toContain('任务 A 已完成');
    expect(bubbles[1].textContent).toContain('任务 B 已完成');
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
    expect(bubbles[2].textContent).toContain('任务做完啦，我去逛一圈~');

    // 3. 点击桌宠产生新的互动对话：向上叠加第 4 层气泡
    handle.click({ x: 0.5, y: 0.68, clickCount: 1 });
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(4);
    expect(bubbles[3].textContent).toContain('摸摸头');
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
    expect(bubbles[0].textContent).toContain('任务 B 已完成');
    expect(bubbles[0].dataset.bubbleIndex).toBe('0');
    expect(bubbles[1].textContent).toContain('任务做完啦，我去逛一圈~');
    expect(bubbles[1].dataset.bubbleIndex).toBe('1');
    expect(bubbles[2].textContent).toContain('摸摸头');
    expect(bubbles[2].dataset.bubbleIndex).toBe('2');
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
  };
}

it('关闭历史信息气泡后标为已读并持久化关闭状态，重新打开宠物不再重新出现，新提醒仍正常弹出', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  const storage = createMemoryStorage();
  vi.stubGlobal('document', document);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.dataset.action === 'close_all') return rect(158, 250, 76, 22);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, 186 - idx * 66, 228, 60);
    }
    const parent = this.closest('aside') as HTMLElement | null;
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = 186 - idx * 66;
    if (this.dataset.action === 'close') return rect(210, top + 6, 18, 18);
    return rect(14, top + 34, 60, 20);
  });

  const keyHistory = { source: 'codex' as const, installationId: 'i1', sessionId: 'history-session' };
  const keyAttention = { source: 'deepseek' as const, installationId: 'i2', sessionId: 'attention-session' };
  const initialSnapshot: PetSnapshot = {
    revision: 1,
    sessions: [
      { key: keyHistory, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 100 },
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
  let handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  try {
    let stack = document.querySelector<HTMLElement>('.bubble-stack')!;
    // 启动时仅展示仍在等待审批的请求，不把历史已结束任务弹成气泡
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(1));
    expect(stack.textContent).toContain('旧审批请求');
    expect(stack.textContent).not.toContain('历史任务完成');
    expect(stack.querySelector('button[data-action="close_all"]')).toBeNull();

    // 关闭待审批气泡会标为已读并持久化忽略状态
    const attentionClose = stack.querySelector<HTMLButtonElement>('aside.bubble[data-bubble-index="0"] button[data-action="close"]')!;
    attentionClose.click();
    expect(markRead).toHaveBeenCalledWith(keyAttention);
    expect(stack.hidden).toBe(true);

    // 模拟退出并重新打开宠物：历史已完成任务与已关闭的旧待审批请求均不再重现
    handle.stop();
    renderer.setState.mockClear();
    renderer.setFps.mockClear();
    handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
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
        { key: keyHistory, turnId: 't3', status: 'ended', pending: [], unread: true, lastEventAtMs: 300 },
        initialSnapshot.sessions[1],
      ],
      notifications: [
        initialSnapshot.notifications[0],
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
    const liveClose = stack.querySelector<HTMLButtonElement>('aside.bubble[data-bubble-index="0"] button[data-action="close"]')!;
    liveClose.click();
    expect(markRead).toHaveBeenCalledWith(keyHistory);
    expect(stack.hidden).toBe(true);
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.dataset.action === 'close_all') return rect(150, 250, 84, 22);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, 186 - idx * 60, 228, 54);
    }
    const parent = this.closest('aside') as HTMLElement | null;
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
  let handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  try {
    handle.pose({ width: 240, height: 440, runs: [[300, 80, 160]] }, { x: 0, y: 0, width: 240, height: 440 });
    let stack = document.querySelector<HTMLElement>('.bubble-stack')!;
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));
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
    expect(markReadMany.mock.calls[0][0]).toHaveLength(5);

    // 重新打开宠物后，即使后端仍含这 5 条历史记录，也全部保持关闭状态
    handle.stop();
    snapshotSpy.mockResolvedValue(manySnapshot);
    renderer.setState.mockClear();
    renderer.setFps.mockClear();
    handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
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
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);

  // 模拟真实 flex-direction: column-reverse 布局：bottom 固定在 75vw + 6px，max-height = 100vh - 75vw - 10px
  let canvasWidth = 240;
  let canvasHeight = 440;
  let bubbleHeight = 92;
  const gap = 4;
  const closeAllHeight = 20;

  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, canvasWidth, canvasHeight);
    const petStageHeight = canvasWidth * 0.75;
    const stackBottom = canvasHeight - petStageHeight - 6;
    const stackMaxHeight = canvasHeight - petStageHeight - 10;
    const bubbleNodes = Array.from(document.querySelectorAll<HTMLElement>('.bubble-stack aside.bubble:not([hidden])'));
    const closeAllNode = document.querySelector<HTMLElement>('.bubble-stack button[data-action="close_all"]:not([hidden])');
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
    const parent = this.closest('aside') as HTMLElement | null;
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = baseBottom - idx * (bubbleHeight + gap) - bubbleHeight;
    if (this.dataset.action === 'close') return rect(canvasWidth - 28, top + 6, 16, 16);
    return rect(14, top + bubbleHeight - 24, 56, 18);
  });

  const keyOld = { source: 'codex' as const, installationId: 'i1', sessionId: 'old-ended' };
  const keyUrgent = { source: 'deepseek' as const, installationId: 'i2', sessionId: 'urgent-approval' };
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    handle.pose({ width: canvasWidth, height: canvasHeight, runs: [[300, 80, 160]] }, { x: 0, y: 0, width: canvasWidth, height: canvasHeight });
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));
    update(threeBubblesSnapshot);
    // 1. 240x440 可用高度 250px，3 个 92px 气泡 + 全部关闭按钮合计 308px，会自动裁剪为 2 个（保留紧急审批 + 最新任务）
    await vi.waitFor(() => expect(stack.querySelectorAll('aside.bubble')).toHaveLength(2));
    let bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles[0].textContent).toContain('需要审批的命令');
    expect(bubbles[0].dataset.bubbleIndex).toBe('0');
    expect(bubbles[1].textContent).toContain('最新任务完成');
    expect(bubbles[1].dataset.bubbleIndex).toBe('1');
    expect(stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent).toBe('全部关闭 (3)');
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
    expect(bubbles[0].textContent).toContain('旧任务完成');
    expect(bubbles[1].textContent).toContain('需要审批的命令');
    expect(bubbles[2].textContent).toContain('最新任务完成');

    // 3. 窗口缩小到 75%（180x330，可用高度 185px）时，连 2 个 92px 气泡也会溢出（212px > 185px），自动裁剪为 1 个紧急气泡且仍保留“全部关闭 (3)”
    canvasWidth = 180;
    canvasHeight = 330;
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    resizeCallback?.();
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0].textContent).toContain('需要审批的命令');
    expect(stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent).toBe('全部关闭 (3)');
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
    expect(bubbles[0].textContent).toContain('需要审批的命令');
    expect(bubbles[1].textContent).toContain('最新任务完成');

    // 关闭“最新任务完成”后，排队中的“旧任务完成”自动补位显示
    bubbles[1].querySelector<HTMLButtonElement>('button[data-action="close"]')!.click();
    bubbles = Array.from(stack.querySelectorAll<HTMLElement>('aside.bubble'));
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0].textContent).toContain('旧任务完成');
    expect(bubbles[1].textContent).toContain('需要审批的命令');
    expect(stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent).toBe('全部关闭 (2)');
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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.localName === 'aside') return rect(6, 180, 228, 60);
    if (this.dataset.action === 'close') return rect(210, 186, 18, 18);
    if (this.dataset.action === 'session') return rect(14, 214, 60, 20);
    return rect(78, 214, 56, 20);
  });

  const keyA = { source: 'codex' as const, installationId: 'i1', sessionId: 'auto-close-a' };
  const initial: PetSnapshot = {
    revision: 1,
    sessions: [{ key: keyA, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 100 }],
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, poses, vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };
  try {
    handle.pose({ width: 240, height: 440, runs: [[300, 80, 160]] }, { x: 0, y: 0, width: 240, height: 440 });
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
      sessions: [{ key: keyA, turnId: 't2', status: 'ended', pending: [], unread: true, lastEventAtMs: 200 }],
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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.dataset.action === 'close_all') return rect(150, 250, 84, 22);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, 186 - idx * 60, 228, 54);
    }
    const parent = this.closest('aside') as HTMLElement | null;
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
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
    expect(remaining[0].textContent).toContain('排队任务 1');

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

it('按独立音效开关触发桌面互动、同一自由活动去重轻音效与分级任务提醒音', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  const deliverEvent = (name: string, payload: unknown) => {
    const call = [...vi.mocked(listen).mock.calls].reverse().find(([eventName]) => eventName === name);
    if (!call) throw new Error(`缺少 ${name} 事件监听`);
    call[1]({ event: name, id: 1, payload });
  };

  try {
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));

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
      { key: mainKey, turnId: 't1', status: 'running', pending: [], unread: false, lastEventAtMs: 100 },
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
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('running', expect.any(Number)));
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
        { key: mainKey, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 300 },
        withSubagentDone.sessions[1],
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

it('自动待机编排服从运行、待审批、点击和拖拽动作的优先级', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  let update!: (value: PetSnapshot) => void;
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1, fps: 30, sound: false, interactionSound: false, autostart: false, mutedSources: [],
    petId: 'chatgpt-dragon-3d', placement: { x: 0, y: 0, scale: 1, monitorId: null },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => { update = receive; return () => {}; });
  const renderer = {
    setState: vi.fn(), setFps: vi.fn(), setIdleChoreographyEnabled: vi.fn(), interruptIdleAction: vi.fn(),
  };
  const handle = bindReminder(document.querySelector('canvas')!, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  try {
    await vi.waitFor(() => expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number)));
    const urgent = singleAttentionSnapshot();
    update({
      ...idle, revision: 2,
      sessions: [{ ...urgent.sessions[0], status: 'running', pending: [], unread: false }],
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
    const drag = [...vi.mocked(listen).mock.calls].reverse().find(([name]) => name === 'pet:drag-end');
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

it('同步启动停靠，忽略晚到的状态，并按边缘行为处理拖放、单双击与紧急通知', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1, fps: 30, sound: false, interactionSound: false, autostart: false, mutedSources: [],
    petId: 'chatgpt-dragon-3d', placement: { x: 0, y: 0, scale: 1, monitorId: 'left' },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  let update!: (snapshot: PetSnapshot) => void;
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => { update = receive; return () => {}; });
  let resolveState!: (state: EdgePeekState) => void;
  vi.mocked(api.getEdgeState).mockImplementation(() => new Promise((resolve) => { resolveState = resolve; }));
  const undock = vi.spyOn(api, 'undockPetEdge').mockResolvedValue(true);
  const reposition = vi.spyOn(api, 'repositionPetEdge').mockResolvedValue(true);
  const renderer = {
    setState: vi.fn(), setFps: vi.fn(), setEdgePeek: vi.fn(), setEdgePeekUrgent: vi.fn(),
    triggerEdgePeekStartle: vi.fn(), triggerInteractionEffect: vi.fn(),
  };
  const handle = bindReminder(document.querySelector('canvas')!, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  const stack = document.querySelector('.bubble-stack')!;
  const deliver = (name: string, payload: unknown) => {
    const listener = [...vi.mocked(listen).mock.calls].reverse().find(([event]) => event === name);
    listener![1]({ event: name, id: 1, payload });
  };
  try {
    await vi.waitFor(() => expect(resolveState).toBeDefined());
    deliver('pet:edge-state', { side: 'left', dragging: true });
    resolveState({ side: 'right', dragging: false });
    await Promise.resolve();
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith({ side: 'left', dragging: true }, expect.any(Number));

    deliver('pet:drag-end', { edge: 'left', dx: -200, dy: 0 });
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith({ side: 'left', dragging: false }, expect.any(Number));
    expect(stack.textContent).toContain('深海隐身术启动');
    expect(renderer.setState).not.toHaveBeenCalledWith('jumping', expect.any(Number), true);

    handle.click({ x: 0.08, y: 0.71, clickCount: 1 });
    expect(renderer.triggerEdgePeekStartle).toHaveBeenCalledTimes(1);
    expect(stack.textContent).toContain('被抓包啦');
    await vi.waitFor(() => expect(reposition).toHaveBeenCalledTimes(1), { timeout: 1000 });

    handle.edgeRecoiled('left', performance.now() + 20_000);
    expect(stack.textContent).toContain('光标雷达');

    handle.click({ x: 0.08, y: 0.71, clickCount: 2 });
    expect(undock).toHaveBeenCalledOnce();
    deliver('pet:edge-state', { side: null, dragging: false });
    await vi.waitFor(() => expect(stack.textContent).toContain('浮出水面'));
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith({ side: null, dragging: false }, expect.any(Number));

    update({ ...singleAttentionSnapshot(), revision: 2 });
    expect(renderer.setEdgePeekUrgent).toHaveBeenLastCalledWith('attention', expect.any(Number));
    update({ revision: 3, sessions: [], notifications: [] });
    expect(renderer.setEdgePeekUrgent).toHaveBeenLastCalledWith(false, expect.any(Number));
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['deep-3d', 'deepseek', 'deep-dance', 'deep-bubble-blow', 4200, '深海舞台亮灯啦！', 'ambient_murmur'],
  ['mio-3d', 'Mio', 'mio-zephyr-dance', 'mio-flute-serenade', 5000, '来，陪我踩完这四拍。', 'mio_dance'],
] as const)('%s 的菜单专属动作即时替换自主活动或互动步骤', async (petId, petName, dance, second, secondDurationMs, thought, cue) => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const prefs: Settings = {
    revision: 1, fps: 30, sound: false, ambientSound: true, autostart: false, mutedSources: [],
    petId, placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let changeSettings!: (value: Settings) => void;
  let changeSnapshot!: (value: PetSnapshot) => void;
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (receive) => { changeSettings = receive; return () => {}; });
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => { changeSnapshot = receive; return () => {}; });
  const interruptActivity = vi.spyOn(api, 'interruptPetActivity').mockResolvedValue(undefined);
  const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    mount: vi.fn().mockResolvedValue(undefined), setFps: vi.fn(), setState: vi.fn(() => true),
    setIdleChoreographyEnabled: vi.fn(), interruptIdleAction: vi.fn(), playIdleAction: vi.fn(() => true),
  };
  const handle = bindReminder(document.querySelector('canvas')!, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  const deliver = (name: string, payload: unknown) => {
    const listener = [...vi.mocked(listen).mock.calls].reverse().find(([event]) => event === name);
    listener![1]({ event: name, id: 1, payload });
  };
  const menu = {
    id: 'menu-action:1', phase: 'update', idleAction: dance, idleActionDurationMs: 4800,
    thought,
  } satisfies PetActivityEvent;
  try {
    await vi.waitFor(() => expect(document.querySelector('canvas')?.getAttribute('aria-label')).toBe(petName));
    deliver('pet:activity', { id: 'roam', phase: 'start', state: 'running-right' });
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    deliver('pet:activity', menu);
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith(dance, expect.any(Number), 4800);
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number));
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
    deliver('pet:activity', { ...menu, id: 'menu-action:2', idleAction: second, idleActionDurationMs: secondDurationMs });
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith(second, expect.any(Number), secondDurationMs);
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number));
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
    for (const edge of [{ side: 'left', dragging: false }, { side: null, dragging: true }]) {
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
});

it('Mio 菜单响应任一音效开关，DeepSeek 自主表演只响应环境音效开关', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const prefs: Settings = {
    revision: 1, fps: 30, sound: false, interactionSound: true, ambientSound: false,
    autostart: false, mutedSources: [], petId: 'mio-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let changeSettings!: (value: Settings) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (receive) => { changeSettings = receive; return () => {}; });
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    mount: vi.fn().mockResolvedValue(undefined), setFps: vi.fn(), setState: vi.fn(() => true),
    setIdleChoreographyEnabled: vi.fn(), interruptIdleAction: vi.fn(), playIdleAction: vi.fn(() => true),
  };
  const canvas = document.querySelector('canvas')!;
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  const deliver = (payload: PetActivityEvent) => {
    const listener = [...vi.mocked(listen).mock.calls].reverse().find(([name]) => name === 'pet:activity');
    listener![1]({ event: 'pet:activity', id: 1, payload });
  };
  const flute = { id: 'menu-action:flute', phase: 'update', idleAction: 'mio-flute-serenade', idleActionDurationMs: 5000 } as const;
  const diary = { id: 'menu-action:diary', phase: 'update', idleAction: 'mio-diary-jot', idleActionDurationMs: 4600 } as const;
  const autonomy = {
    id: 'deepseek-activity:1', phase: 'start', state: 'jumping', idleAction: 'mio-ring-flourish',
    idleActionDurationMs: 4400, thought: '双环准备好了。',
  } as const;
  try {
    await vi.waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('Mio'));

    deliver(flute);
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith('mio-flute-serenade', expect.any(Number), 5000);
    deliver(diary);
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith('mio-diary-jot', expect.any(Number), 4600);
    expect(sound.mock.calls).toEqual([['mio_flute'], ['mio_diary']]);
    handle.idleActionEnded(performance.now());

    sound.mockClear();
    deliver(autonomy);
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith('mio-ring-flourish', expect.any(Number), 4400);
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  let update!: (value: PetSnapshot) => void;
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1, fps: 30, sound: false, ambientSound: false, autostart: false, mutedSources: [],
    petId: 'chatgpt-dragon-3d', placement: { x: 0, y: 0, scale: 1, monitorId: null },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => { update = receive; return () => {}; });
  const renderer = {
    setState: vi.fn(), setFps: vi.fn(), setIdleChoreographyEnabled: vi.fn(), interruptIdleAction: vi.fn(),
    playIdleAction: vi.fn(() => true),
    triggerInteractionEffect: vi.fn(),
  };
  const handle = bindReminder(document.querySelector('canvas')!, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  const deliver = (payload: import('../types').PetActivityEvent) => {
    const activity = [...vi.mocked(listen).mock.calls].reverse().find(([name]) => name === 'pet:activity');
    activity![1]({ event: 'pet:activity', id: 1, payload });
  };
  try {
    await vi.waitFor(() => expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number)));
    const effect = { x: 0.5, y: 0.6, kind: 'bubble' } as const;
    deliver({ id: 'rich', phase: 'start', state: 'waiting', idleAction: 'doze', idleActionDurationMs: 4400, effect });
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith('doze', expect.any(Number), 4400);
    expect(renderer.triggerInteractionEffect).toHaveBeenCalledExactlyOnceWith(effect, expect.any(Number), true);
    expect(renderer.setState).not.toHaveBeenCalledWith('waiting', expect.any(Number), true);
    update({ ...idle, revision: 2 });
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenCalledTimes(2);
    expect(renderer.interruptIdleAction).not.toHaveBeenCalled();

    deliver({ id: 'rich', phase: 'update', idleAction: 'spin-peek' });
    expect(renderer.playIdleAction).toHaveBeenLastCalledWith('spin-peek', expect.any(Number), undefined);
    deliver({ id: 'old', phase: 'end' });
    expect(renderer.interruptIdleAction).not.toHaveBeenCalled();
    deliver({ id: 'rich', phase: 'end' });
    expect(renderer.interruptIdleAction).toHaveBeenCalledExactlyOnceWith(expect.any(Number));
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number));

    renderer.playIdleAction.mockReturnValue(false);
    deliver({ id: 'fallback', phase: 'start', state: 'waiting', idleAction: 'daydream' });
    expect(renderer.setState).toHaveBeenLastCalledWith('waiting', expect.any(Number), true, { taskFeedback: false });
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('转发原生指针的有效分区，遵守音效和高优先级状态，并同步原有点击', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.mocked(listen).mockClear();
  let updateSettings!: (settings: Settings) => void;
  let updateSnapshot!: (snapshot: PetSnapshot) => void;
  const prefs: Settings = {
    revision: 1, fps: 30, sound: false, autostart: false, mutedSources: [], petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  const idle: PetSnapshot = { revision: 1, sessions: [], notifications: [] };
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (callback) => { updateSettings = callback; return () => {}; });
  vi.spyOn(api, 'snapshot').mockResolvedValue(idle);
  vi.spyOn(api, 'snapshots').mockImplementation(async (callback) => { updateSnapshot = callback; return () => {}; });
  const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    mount: vi.fn().mockResolvedValue(undefined), setFps: vi.fn(), setState: vi.fn(),
    setMouseReactionEnabled: vi.fn(), handlePointer: vi.fn().mockReturnValue('pet_head'),
    handlePointerClick: vi.fn(), triggerInteractionEffect: vi.fn(),
  };
  const pet = { renderer } as unknown as ReturnType<typeof mountPet>;
  const canvas = document.querySelector('canvas')!;
  const handle = bindReminder(canvas, pet, vi.fn(), vi.fn());
  const pointer = { x: 0.5, y: 0.68, dx: 0, dy: -11, hoveringPet: true, hoveringBubble: false, pressed: false };
  const deliver = (event: string, payload: unknown) => {
    const listener = vi.mocked(listen).mock.calls.find(([name]) => name === event)?.[1];
    expect(listener).toBeTypeOf('function');
    listener!({ event, id: 1, payload });
  };
  try {
    await vi.waitFor(() => expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(true, false));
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
    expect(renderer.handlePointerClick).toHaveBeenCalledWith({ x: pointer.x, y: pointer.y }, expect.any(Number));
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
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
  vi.spyOn(api, 'snapshots').mockImplementation(async (callback) => { updateSnapshot = callback; return () => {}; });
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
    const listener = [...vi.mocked(listen).mock.calls].reverse().find(([name]) => name === event)?.[1];
    listener!({ event, id: 1, payload });
  };
  try {
    await vi.waitFor(() => expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(true, expect.any(Number)));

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

    const pointer = { x: 0.5, y: 0.68, dx: 0, dy: -10, hoveringPet: true, hoveringBubble: false, pressed: false };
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const prefs: Settings = {
    revision: 1, fps: 30, sound: false, interactionSound: true, ambientSound: true,
    autostart: false, mutedSources: [], petId: 'mio-3d', deepseekEnabled: false,
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  };
  let changeSettings!: (value: Settings) => void;
  vi.spyOn(api, 'settings').mockResolvedValue(prefs);
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (receive) => { changeSettings = receive; return () => {}; });
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  const sound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    mount: vi.fn().mockResolvedValue(undefined), setFps: vi.fn(), setState: vi.fn(),
    setIdleChoreographyEnabled: vi.fn(),
  };
  const canvas = document.querySelector('canvas')!;
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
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

it('启动时不弹出历史已结束或失败任务气泡，即使设置晚到或切换子代理开关也不复活；全部关闭不误标未弹出的历史任务', async () => {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  const storage = createMemoryStorage();
  vi.stubGlobal('document', document);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.localName === 'canvas') return rect(0, 0, 240, 440);
    if (this.dataset.action === 'close_all') return rect(150, 250, 84, 22);
    if (this.localName === 'aside') {
      const idx = Number(this.dataset.bubbleIndex ?? 0);
      return rect(6, 186 - idx * 66, 228, 60);
    }
    const parent = this.closest('aside') as HTMLElement | null;
    const idx = Number(parent?.dataset.bubbleIndex ?? 0);
    const top = 186 - idx * 66;
    if (this.dataset.action === 'close') return rect(210, top + 6, 18, 18);
    return rect(14, top + 34, 60, 20);
  });

  const histEndedKey = { source: 'codex' as const, installationId: 'i1', sessionId: 'hist-ended' };
  const histFailedKey = { source: 'antigravity' as const, installationId: 'i2', sessionId: 'hist-failed' };
  const histSubKey = { source: 'codex' as const, installationId: 'i1', sessionId: 'hist-subagent' };
  const activeAttentionKey = { source: 'deepseek' as const, installationId: 'i3', sessionId: 'active-attention' };
  const liveTaskKey = { source: 'codex' as const, installationId: 'i1', sessionId: 'live-task' };

  const initial: PetSnapshot = {
    revision: 1,
    sessions: [
      { key: histEndedKey, turnId: 't1', status: 'ended', pending: [], unread: true, lastEventAtMs: 100 },
      { key: histFailedKey, turnId: 't2', status: 'failed', pending: [], unread: true, lastEventAtMs: 110 },
      { key: histSubKey, isSubagent: true, turnId: 't3', status: 'ended', pending: [], unread: true, lastEventAtMs: 120 },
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
  vi.spyOn(api, 'settings').mockImplementation(() => new Promise((resolve) => { resolveSettings = resolve; }));
  vi.spyOn(api, 'settingsEvents').mockImplementation(async (cb) => {
    receiveSettings = cb;
    return () => {};
  });
  vi.spyOn(api, 'snapshot').mockResolvedValue(initial);
  vi.spyOn(api, 'snapshots').mockImplementation(async (cb) => {
    receiveSnapshot = cb;
    return () => {};
  });
  const markReadMany = vi.spyOn(api, 'markReadMany').mockResolvedValue({ ...initial, revision: 99 });

  const canvas = document.querySelector('canvas')!;
  canvas.width = 240;
  canvas.height = 440;
  const renderer = { setState: vi.fn(), setFps: vi.fn() };
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
  const stack = document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    // 快照先于设置到达：随后设置加载完毕，仅展示仍在等待审批的请求，不弹出 3 条历史结束/失败任务
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('review', expect.any(Number)));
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
        { key: liveTaskKey, turnId: 't-live', status: 'ended', pending: [], unread: true, lastEventAtMs: 500 },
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
    expect(stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')?.textContent).toBe('全部关闭 (2)');

    // 点击全部关闭仅批量标读当前展示的 2 个会话，不误标未弹出的 3 个历史未读会话
    stack.querySelector<HTMLButtonElement>('button[data-action="close_all"]')!.click();
    expect(stack.hidden).toBe(true);
    expect(markReadMany).toHaveBeenCalledTimes(1);
    expect(markReadMany.mock.calls[0][0]).toEqual([activeAttentionKey, liveTaskKey]);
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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height } as DOMRect);
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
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
  const handle = bindReminder(canvas, { renderer } as unknown as ReturnType<typeof mountPet>, vi.fn(), vi.fn());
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
      expect(bubbles[0].textContent).toContain(`任务 ${i} 完成`);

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
    const multiTurnKey = { source: 'deepseek' as const, installationId: 'i2', sessionId: 'multi-turn' };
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
        { key: multiTurnKey, turnId: '1', status: 'ended', pending: [], unread: true, lastEventAtMs: 9000 },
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
        { key: multiTurnKey, turnId: '2', status: 'running', pending: [], unread: true, lastEventAtMs: 9200 },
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

it('拖拽移动桌宠时转发 pet:drag-move、暂停待机编排与指针反应，并打断自主活动与在松手后恢复', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1, fps: 30, sound: false, interactionSound: false, ambientSound: false, autostart: false,
    mutedSources: [], petId: 'chatgpt-dragon-3d', placement: { x: 0, y: 0, scale: 1, monitorId: null },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setEdgePeek: vi.fn(),
    setEdgePeekUrgent: vi.fn(),
    setIdleChoreographyEnabled: vi.fn(),
    setMouseReactionEnabled: vi.fn(),
    interruptIdleAction: vi.fn(),
    handlePointer: vi.fn(),
    handleDragMove: vi.fn(),
    triggerInteractionEffect: vi.fn(),
  };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
  const deliver = (name: string, payload: unknown) => {
    const listener = [...vi.mocked(listen).mock.calls].reverse().find(([event]) => event === name);
    if (!listener) throw new Error(`缺少 ${name} 监听`);
    listener[1]({ event: name, id: 1, payload });
  };
  try {
    await vi.waitFor(() => expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)));

    // 自主漫步进行中被用户抓起拖拽：应立刻切入拖拽提起并打断自主活动
    deliver('pet:activity', { id: 'act-1', phase: 'start', state: 'running-right' });
    expect(renderer.setState).toHaveBeenLastCalledWith('running-right', expect.any(Number), true);

    deliver('pet:edge-state', { side: null, dragging: true });
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith({ side: null, dragging: true }, expect.any(Number));
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(false, false);

    // 拖拽中转发速度位移并忽略悬停指针事件
    deliver('pet:drag-move', { dx: 24, dy: -4 });
    expect(renderer.handleDragMove).toHaveBeenLastCalledWith({ dx: 24, dy: -4 }, expect.any(Number));
    deliver('pet:pointer', { x: 0.5, y: 0.7, dx: 0, dy: 0, hoveringPet: true, hoveringBubble: false, pressed: true });
    expect(renderer.handlePointer).not.toHaveBeenCalled();

    // 即使 drag-end 未携带 edge 字段也应可靠复位 dragging=false
    deliver('pet:drag-end', {});
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith({ side: null, dragging: false }, expect.any(Number));
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
