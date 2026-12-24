import { beforeEach, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { api } from '../api';
import { listen } from '@tauri-apps/api/event';
import { bindReminder } from './pet-bindings';
import { mountPet } from './pet';
import type { EdgePeekState, PetSnapshot } from '../types';
import { singleAttentionSnapshot } from './pet-bindings-test-support';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

beforeEach(() => {
  vi.spyOn(api, 'getEdgeState').mockResolvedValue({ side: null, dragging: false });
});

it('同步启动停靠，忽略晚到的状态，并按边缘行为处理拖放、单双击与紧急通知', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1,
    fps: 30,
    sound: false,
    interactionSound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: 'left' },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  let update!: (snapshot: PetSnapshot) => void;
  vi.spyOn(api, 'snapshots').mockImplementation(async (receive) => {
    update = receive;
    return () => {};
  });
  let resolveState!: (state: EdgePeekState) => void;
  vi.mocked(api.getEdgeState).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveState = resolve;
      }),
  );
  const undock = vi.spyOn(api, 'undockPetEdge').mockResolvedValue(true);
  const reposition = vi.spyOn(api, 'repositionPetEdge').mockResolvedValue(true);
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setEdgePeek: vi.fn(),
    setEdgePeekUrgent: vi.fn(),
    triggerEdgePeekStartle: vi.fn(),
    triggerInteractionEffect: vi.fn(),
  };
  const handle = bindReminder(
    document.querySelector('canvas')!,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    vi.fn(),
    vi.fn(),
  );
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
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith(
      { side: 'left', dragging: true },
      expect.any(Number),
    );

    deliver('pet:drag-end', { edge: 'left', dx: -200, dy: 0 });
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith(
      { side: 'left', dragging: false },
      expect.any(Number),
    );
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
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith(
      { side: null, dragging: false },
      expect.any(Number),
    );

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

it('拖拽移动桌宠时转发 pet:drag-move、暂停待机编排与指针反应，并打断自主活动与在松手后恢复', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1,
    fps: 30,
    sound: false,
    interactionSound: false,
    ambientSound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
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
    setDragGrip: vi.fn(),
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
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)),
    );

    // 自主漫步进行中被用户抓起拖拽：应立刻切入拖拽提起并打断自主活动
    deliver('pet:activity', { id: 'act-1', phase: 'start', state: 'running-right' });
    expect(renderer.setState).toHaveBeenLastCalledWith('running-right', expect.any(Number), true);

    // 自主活动期间不响应悬停，但仍要记住鼠标抓在哪里，提起时让腰部对准它
    deliver('pet:pointer', {
      x: 0.42,
      y: 0.8,
      dx: 0,
      dy: 0,
      hoveringPet: true,
      hoveringBubble: false,
      pressed: true,
    });
    deliver('pet:edge-state', { side: null, dragging: true });
    expect(renderer.setDragGrip).toHaveBeenCalledExactlyOnceWith({ x: 0.42, y: 0.8 });
    const [gripOrder] = renderer.setDragGrip.mock.invocationCallOrder;
    const peekOrders = renderer.setEdgePeek.mock.invocationCallOrder;
    expect(gripOrder).toBeLessThan(peekOrders[peekOrders.length - 1]!);
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith(
      { side: null, dragging: true },
      expect.any(Number),
    );
    expect(renderer.setIdleChoreographyEnabled).toHaveBeenLastCalledWith(false, expect.any(Number));
    expect(renderer.setMouseReactionEnabled).toHaveBeenLastCalledWith(false, false);

    // 拖拽中转发速度位移并忽略悬停指针事件
    deliver('pet:drag-move', { dx: 24, dy: -4 });
    expect(renderer.handleDragMove).toHaveBeenLastCalledWith(
      { dx: 24, dy: -4 },
      expect.any(Number),
    );
    deliver('pet:pointer', {
      x: 0.5,
      y: 0.7,
      dx: 0,
      dy: 0,
      hoveringPet: true,
      hoveringBubble: false,
      pressed: true,
    });
    expect(renderer.handlePointer).not.toHaveBeenCalled();

    // 即使 drag-end 未携带 edge 字段也应可靠复位 dragging=false
    deliver('pet:drag-end', {});
    expect(renderer.setEdgePeek).toHaveBeenLastCalledWith(
      { side: null, dragging: false },
      expect.any(Number),
    );
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('提着晃晕时立即播放一次音效，松手后瘫坐并冒出台词', async () => {
  const { document } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1,
    fps: 30,
    sound: false,
    interactionSound: true,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: 0, scale: 1, monitorId: null },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
  vi.spyOn(api, 'snapshot').mockResolvedValue({ revision: 1, sessions: [], notifications: [] });
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  const playSound = vi.spyOn(api, 'playPetSound').mockResolvedValue(undefined);
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setEdgePeek: vi.fn(),
    setExpression: vi.fn(),
    handleDragMove: vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true),
    takeDragDizzy: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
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
    listener![1]({ event: name, id: 1, payload });
  };
  try {
    await vi.waitFor(() =>
      expect(renderer.setState).toHaveBeenCalledWith('idle', expect.any(Number)),
    );
    deliver('pet:edge-state', { side: null, dragging: true });
    deliver('pet:drag-move', { dx: 60, dy: 0 });
    expect(playSound).not.toHaveBeenCalled();
    deliver('pet:drag-move', { dx: -60, dy: 0 });
    deliver('pet:drag-move', { dx: 60, dy: 0 });
    expect(playSound).toHaveBeenCalledExactlyOnceWith('dizzy');

    // 原生端先推送拖拽结束的状态，再发松手事件。
    deliver('pet:edge-state', { side: null, dragging: false });
    deliver('pet:drag-end', { edge: null, moved: true });
    expect(renderer.setState).toHaveBeenLastCalledWith('failed', expect.any(Number), true, {
      taskFeedback: false,
    });
    expect(renderer.setExpression).toHaveBeenLastCalledWith(
      'dizzy',
      expect.any(Number),
      expect.anything(),
    );
    expect(document.querySelector('.bubble-stack')!.textContent).toContain('转晕啦');
    expect(playSound).toHaveBeenCalledOnce();
  } finally {
    handle.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
