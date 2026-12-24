import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { listen } from '@tauri-apps/api/event';
import { api } from '../api';
import type { PetSnapshot } from '../types';
import { bubbleRoom, placeBubblesBelow } from './bubble-layout';
import { mountPet } from './pet';
import { bindReminder, type InputPose } from './pet-bindings';
import { singleAttentionSnapshot } from './pet-bindings-test-support';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

const TOP = 236 / 440;

beforeEach(() => {
  vi.spyOn(api, 'getEdgeState').mockResolvedValue({ side: null, dragging: false });
  vi.spyOn(api, 'settings').mockResolvedValue({
    revision: 1,
    fps: 30,
    sound: false,
    interactionSound: false,
    autostart: false,
    mutedSources: [],
    petId: 'chatgpt-dragon-3d',
    placement: { x: 0, y: -236, scale: 1, monitorId: null },
  });
  vi.spyOn(api, 'settingsEvents').mockResolvedValue(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(snapshot: PetSnapshot) {
  const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(api, 'snapshot').mockResolvedValue(snapshot);
  vi.spyOn(api, 'snapshots').mockResolvedValue(() => {});
  // 画布上移 236 点；气泡在桌宠脚下，仍处于窗口范围内。
  let raised = 0;
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height }) as DOMRect;
  vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.localName === 'canvas') return rect(0, -raised, 240, 440);
    const bubbleTop = raised > 0 ? 208 : 154;
    if (this.localName === 'aside') return rect(6, bubbleTop, 228, 100);
    if (this.dataset.action === 'close') return rect(210, bubbleTop + 8, 18, 18);
    if (this.dataset.action) return rect(16, bubbleTop + 70, 50, 20);
    return rect(6, bubbleTop, 228, 220);
  });
  const canvas = document.querySelector('canvas')!;
  Object.defineProperty(canvas, 'clientHeight', { value: 440 });
  const renderer = {
    setState: vi.fn(),
    setFps: vi.fn(),
    setEdgePeek: vi.fn(),
    setDragGrip: vi.fn(),
    getDragLift: vi.fn(() => 0.1),
    handlePointer: vi.fn(),
  };
  const poses = vi.fn<(pose: InputPose) => void>();
  const handle = bindReminder(
    canvas,
    { renderer } as unknown as ReturnType<typeof mountPet>,
    poses,
    vi.fn(),
  );
  return {
    document,
    renderer,
    poses,
    handle,
    raise(points: number, rest = points) {
      raised = points;
      handle.rise(points / 440, rest / 440);
    },
    deliver(name: string, payload: unknown) {
      const listener = [...vi.mocked(listen).mock.calls]
        .reverse()
        .find(([event]) => event === name);
      listener![1]({ event: name, id: 1, payload });
    },
  };
}

it('桌宠停在顶端时气泡改到脚下，掩码、底板与按钮都换算到窗口坐标', async () => {
  const pet = mount(singleAttentionSnapshot());
  const stack = pet.document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    pet.handle.pose(
      { width: 480, height: 880, runs: [[872, 100, 200]] },
      { x: 80, y: 520, width: 320, height: 360 },
    );
    await vi.waitFor(() => expect(pet.poses.mock.lastCall?.[0].bubbleInput).toBeDefined());
    expect(stack.classList.contains('is-below')).toBe(false);

    pet.raise(236);
    expect(stack.classList.contains('is-below')).toBe(true);
    const pose = pet.poses.mock.lastCall![0];
    expect(pose.petMask!.runs).toEqual([[400, 100, 200]]);
    expect(pose.frame.y).toBe(48);
    expect(pose.bubbleInput!.backdrops).toEqual([
      { x: 12, y: 416, width: 456, height: 200, radius: 28 },
    ]);
    const close = pose.bubbleInput!.buttons.find((button) => button.action === 'close')!;
    expect(close.rect).toEqual({ x: 420, y: 432, width: 36, height: 36 });
    // 原生窗口使用的合并热区同时盖住桌宠与脚下的气泡。
    const rows = pose.mask.runs.map(([row]) => row);
    expect(rows).toContain(400);
    expect(rows).toContain(500);
    expect(rows).not.toContain(872);

    pet.raise(0);
    expect(stack.classList.contains('is-below')).toBe(false);
    expect(pet.poses.mock.lastCall![0].petMask!.runs).toEqual([[872, 100, 200]]);
  } finally {
    pet.handle.stop();
  }
});

it('松手后按将要停下的位置安排气泡，途中只跟着平移', async () => {
  const pet = mount(singleAttentionSnapshot());
  const stack = pet.document.querySelector<HTMLElement>('.bubble-stack')!;
  try {
    await vi.waitFor(() => expect(stack.hidden).toBe(false));
    pet.raise(44, 0);
    expect(stack.classList.contains('is-below')).toBe(false);
    expect(Number.parseFloat(stack.style.getPropertyValue('--pet-transit'))).toBeCloseTo(-10);
    expect(Number.parseFloat(stack.style.getPropertyValue('--pet-rise'))).toBe(0);
    pet.raise(0);
    expect(Number.parseFloat(stack.style.getPropertyValue('--pet-transit'))).toBe(0);
  } finally {
    pet.handle.stop();
  }
});

it('抬高后指针与点击换算到画布坐标，提起时上报抬高的距离', async () => {
  const pet = mount({ revision: 1, sessions: [], notifications: [] });
  const report = vi.spyOn(api, 'reportDragLift').mockResolvedValue();
  try {
    await vi.waitFor(() => expect(pet.renderer.setState).toHaveBeenCalled());
    pet.raise(236);
    pet.deliver('pet:pointer', {
      x: 0.5,
      y: 0.2,
      dx: 0,
      dy: -230,
      hoveringPet: true,
      hoveringBubble: false,
      pressed: true,
    });
    const [pointer] = pet.renderer.handlePointer.mock.lastCall as unknown as [
      { y: number; dy: number },
    ];
    expect(pointer.y).toBeCloseTo(0.2 + TOP);
    expect(pointer.dy).toBeCloseTo(6);

    const state = { side: null, rise: TOP, restRise: TOP };
    pet.deliver('pet:edge-state', { ...state, dragging: true });
    expect(pet.renderer.setDragGrip.mock.lastCall).toEqual([
      { x: 0.5, y: expect.closeTo(0.2 + TOP) },
    ]);
    // 按住期间的后续更新不重复上报。
    pet.deliver('pet:edge-state', { ...state, rise: 0.6, dragging: true });
    expect(report).toHaveBeenCalledExactlyOnceWith(0.1);
    // drag-end 晚到时保留最近的抬高量。
    pet.deliver('pet:drag-end', { edge: 'left', moved: false });
    expect(pet.renderer.setEdgePeek).toHaveBeenLastCalledWith(
      { side: 'left', dragging: false, rise: 0.6, restRise: TOP },
      expect.any(Number),
    );
  } finally {
    pet.handle.stop();
  }
});

it('上下两种位置在切换点附近都留有放下单个气泡的空间，且不会来回跳', () => {
  let below = false;
  for (let points = 0; points <= 236; points++) {
    below = placeBubblesBelow(points / 440, below);
    expect(bubbleRoom(points / 440, below) * 440).toBeGreaterThan(115);
  }
  expect(below).toBe(true);
  expect(placeBubblesBelow(130 / 440, true)).toBe(true);
  expect(placeBubblesBelow(130 / 440, false)).toBe(false);
});
