import { afterEach, expect, it, vi } from 'vitest';
import type { PetManifest } from '../types';
import { petFrame } from './pet-frame';
import { PetRenderer } from './renderer';
import type { LoadedVrmAsset } from './vrm/vrm-loader';

const manifest: PetManifest = {
  version: 2,
  id: 'test-pet',
  name: '测试桌宠',
  model: {
    path: 'model.vrm',
    scale: 1,
    yOffset: 0,
    cameraFov: 26,
    cameraDistance: 2.45,
    cameraTargetY: 0.52,
  },
  expressionMap: {
    happy: 'happy',
    sleepy: 'relaxed',
    surprised: 'surprised',
    angry: 'angry',
  },
};

function setupRaf() {
  const frames: Array<(ts: number) => void> = [];
  vi.stubGlobal('requestAnimationFrame', (cb: (ts: number) => void) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const canvas = {
    width: 240,
    height: 440,
    clientWidth: 240,
    clientHeight: 440,
    getContext: () => null,
  } as unknown as HTMLCanvasElement;
  return { frames, canvas };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('挂载 3D 清单并支持全套坐姿、工位、拖拽与边缘探头动作调度', async () => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const onPose = vi.fn();
  const renderer = new PetRenderer({
    resolveModelUrl: () => 'model.vrm',
    viewport: (w, h) => ({
      x: w * (40 / 240),
      y: h - h * (180 / 440),
      width: w * (160 / 240),
      height: h * (180 / 440),
    }),
    onDraw,
    onPose,
  });

  await renderer.mount(canvas, manifest, 'model.vrm');
  expect(renderer.hasAnimation('idle')).toBe(true);
  expect(renderer.hasAnimation('sit-idle')).toBe(true);
  expect(renderer.hasAnimation('work-typing')).toBe(true);
  expect(renderer.hasAnimation('nonexistent')).toBe(false);

  renderer.setVisible(true, 0);
  frames.shift()!(100);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('idle');
  expect(onPose).toHaveBeenCalledTimes(1);

  // 触发坐下晃脚待机动作：进入 -> 坐姿晃脚 -> 起身
  expect(renderer.playIdleAction('sit-rest', 200, 1000)).toBe(true);
  frames.shift()!(240);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('sit-enter');
  frames.shift()!(650);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('sit-idle');
  frames.shift()!(1150);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('sit-exit');

  // 触发蜷缩打盹
  expect(renderer.playIdleAction('nap', 1300, 1000)).toBe(true);
  frames.shift()!(1700);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('sleep-curl');

  // 切入运行态 3D 深海全息工位六段式：work-enter -> work-typing -> work-sprint -> work-think -> work-confirm -> work-exit
  expect(renderer.hasAnimation('work-enter')).toBe(true);
  expect(renderer.hasAnimation('work-exit')).toBe(true);
  renderer.setState('running', 2000);
  frames.shift()!(2200);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-enter');
  frames.shift()!(2600);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-typing');
  frames.shift()!(6000);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-sprint');
  frames.shift()!(8300);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-think');
  frames.shift()!(10600);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-confirm');

  // 优雅退出工作态：先播放 work-exit，播完自然回到 idle
  renderer.setState('idle', 11000);
  frames.shift()!(11150);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-exit');
  frames.shift()!(11450);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('idle');

  // 拖拽提溜悬空挣扎（从工作态直接拖拽会立即中断进入 drag-dangle）
  renderer.setState('running', 11600);
  frames.shift()!(11750);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-enter');
  renderer.setState('idle', 11800);
  renderer.setEdgePeek({ side: null, dragging: true }, 11800);
  frames.shift()!(11900);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('drag-dangle');

  // 边缘吸附捉迷藏：先深藏扒边 -> 抓包惊跳 -> 二段抓包认输招手
  renderer.setEdgePeek({ side: 'left', dragging: false }, 12500);
  frames.shift()!(12600);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('edge-hide-left');

  expect(renderer.triggerEdgePeekCaught(13200)).toBe('startle');
  frames.shift()!(13280);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('edge-peek-left');

  expect(renderer.triggerEdgePeekCaught(14000)).toBe('surrender');
  frames.shift()!(14120);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('edge-caught-left');

  renderer.dispose();
});

it.each([
  ['deep-3d', 'deep-dance', 'mio-zephyr-dance'],
  ['mio-3d', 'mio-zephyr-dance', 'deep-dance'],
] as const)(
  '%s 只能播放自己的专属 VRMA，动作结束后回到待机',
  async (petId, clipId, otherClipId) => {
    const { frames, canvas } = setupRaf();
    const onDraw = vi.fn();
    const onIdleActionEnd = vi.fn();
    const renderer = new PetRenderer({ onDraw, onIdleActionEnd });
    await renderer.mount(canvas, manifest, 'model.vrm');
    renderer.setVisible(true, 0);
    frames.shift()!(50);
    expect(renderer.playIdleAction(clipId, 100)).toBe(false);
    expect(renderer.hasAnimation(clipId)).toBe(false);
    frames.length = 0;
    await renderer.mount(canvas, { ...manifest, id: petId }, 'exclusive.vrm');
    renderer.setIdleChoreographyEnabled(true, 100);
    expect(renderer.hasAnimation(otherClipId)).toBe(false);
    expect(renderer.playIdleAction(otherClipId, 100)).toBe(false);
    expect(renderer.playIdleAction(clipId, 100)).toBe(true);
    frames.shift()!(150);
    expect(onDraw.mock.lastCall?.[2].clipId).toBe(clipId);
    frames.shift()!(4880);
    expect(onDraw.mock.lastCall?.[2].clipId).toBe(clipId);
    frames.shift()!(4930);
    expect(onDraw.mock.lastCall?.[2].clipId).toBe('idle');
    expect(renderer.getActiveIdleAction()).toBeUndefined();
    expect(onIdleActionEnd).toHaveBeenCalledExactlyOnceWith(4930);
    renderer.dispose();
  },
);

it('一次性动作播完触发 onAnimationEnd，隐藏时停止循环', async () => {
  const { frames, canvas } = setupRaf();
  const onAnimationEnd = vi.fn();
  const renderer = new PetRenderer({ resolveModelUrl: () => 'model.vrm', onAnimationEnd });
  await renderer.mount(canvas, manifest, 'model.vrm');
  renderer.setVisible(true, 0);
  renderer.setState('waving', 100);
  frames.shift()!(400);
  expect(onAnimationEnd).not.toHaveBeenCalled();
  frames.shift()!(1700);
  expect(onAnimationEnd).toHaveBeenCalledWith('waving', 1700);

  renderer.setVisible(false, 1800);
  expect(vi.mocked(cancelAnimationFrame)).toHaveBeenCalled();
  renderer.dispose();
});

it('在宠物外原地按下或松开鼠标不会开始或续期 3D 视线跟随', async () => {
  const { frames, canvas } = setupRaf();
  const renderer = new PetRenderer({ resolveModelUrl: () => 'model.vrm' });
  await renderer.mount(canvas, manifest, 'model.vrm');
  const mount = renderer['mounted']!;
  const update = vi.fn();
  // 在无 WebGL 的环境下观察实际传给动画器的姿态指令。
  Object.assign(mount, {
    asset: {},
    animator: { update },
    rig: {
      workScene: { update: vi.fn() },
      shadowMesh: { scale: { set: vi.fn() }, position: { set: vi.fn() } },
      renderer: { render: vi.fn() },
      hitMask: { projectAnchors: vi.fn() },
    },
  });
  renderer.setIdleChoreographyEnabled(false);
  renderer.setVisible(true, 0);
  const outside = {
    x: 1.1,
    y: 0.72,
    dx: 144,
    dy: 0,
    hoveringPet: false,
    hoveringBubble: false,
    pressed: false,
  };
  const frameAt = (ts: number) => {
    update.mockClear();
    frames.shift()!(ts);
    return update.mock.lastCall?.[1];
  };
  try {
    renderer.handlePointer({ ...outside, pressed: true }, undefined, 50);
    expect(frameAt(100)).toMatchObject({ lookActive: false });
    renderer.handlePointer(outside, undefined, 150);
    expect(frameAt(200)).toMatchObject({ lookActive: false });

    const moved = { ...outside, x: 1.2, dx: 168 };
    renderer.handlePointer(moved, undefined, 250);
    expect(frameAt(300)).toMatchObject({ lookActive: true, lookX: 0.6 });
    expect(frameAt(2700)).toMatchObject({ lookActive: false });
    renderer.handlePointer({ ...moved, pressed: true }, undefined, 2750);
    expect(frameAt(2800)).toMatchObject({ lookActive: false });
    renderer.handlePointer(moved, undefined, 2850);
    expect(frameAt(2900)).toMatchObject({ lookActive: false });
  } finally {
    Object.assign(mount, { asset: undefined, animator: undefined, rig: undefined });
    renderer.dispose();
  }
});

it('边缘探头时，原地点按宠物旁的透明区域不会打断悬停动作', async () => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ resolveModelUrl: () => 'model.vrm', onDraw });
  await renderer.mount(canvas, manifest, 'model.vrm');
  renderer.setVisible(true, 0);
  renderer.setEdgePeek({ side: 'left', dragging: false }, 0);
  const outside = {
    x: 0.7,
    y: 0.72,
    dx: 48,
    dy: 0,
    hoveringPet: false,
    hoveringBubble: false,
    pressed: false,
  };
  const clipAt = (ts: number) => {
    frames.shift()!(ts);
    return onDraw.mock.lastCall?.[2].clipId;
  };
  try {
    renderer.handlePointer(outside, undefined, 500);
    const nearby = { ...outside, x: 0.71, dx: 50 };
    renderer.handlePointer(nearby, undefined, 1500);
    expect(clipAt(1600)).toBe('edge-peek-left');
    renderer.handlePointer({ ...nearby, pressed: true }, undefined, 1650);
    expect(clipAt(1700)).toBe('edge-peek-left');
    renderer.handlePointer(nearby, undefined, 1750);
    expect(clipAt(1800)).toBe('edge-peek-left');
  } finally {
    renderer.dispose();
  }
});

it.each([
  ['failed', 'failed'],
  ['interrupted', 'interrupted'],
  ['waiting', 'ask-call'],
  ['review', 'ask-call'],
  ['waving', 'waving'],
])('展开工位后切换 %s 时先收工，再从头播放 %s', async (state, clip) => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const onAnimationEnd = vi.fn();
  const renderer = new PetRenderer({ onDraw, onAnimationEnd });
  await renderer.mount(canvas, manifest);
  renderer.setVisible(true, 0);
  renderer.setState('running', 100);
  frames.shift()!(600);

  expect(renderer.setState(state, 700)).toBe(true);
  frames.shift()!(800);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('work-exit');
  frames.shift()!(1100);
  expect(onDraw.mock.lastCall?.[2]).toMatchObject({ clipId: clip, frameIndex: 0 });
  expect(onAnimationEnd).not.toHaveBeenCalled();
  if (state === 'interrupted') {
    frames.shift()!(2400);
    expect(onAnimationEnd).not.toHaveBeenCalled();
    frames.shift()!(2520);
    frames.shift()!(2560);
    expect(onAnimationEnd).toHaveBeenCalledExactlyOnceWith('interrupted', 2520);
  }
  renderer.dispose();
});

it('失败蹲下后维持失落，回调一次并在回到待机前起身', async () => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const onAnimationEnd = vi.fn((state: string, ts: number) => {
    if (state === 'failed') renderer.setState('idle', ts);
  });
  const renderer = new PetRenderer({ onDraw, onAnimationEnd });
  await renderer.mount(canvas, manifest);
  renderer.setVisible(true, 0);
  renderer.setIdleChoreographyEnabled(false);
  renderer.setState('failed', 100);
  frames.shift()!(120);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('failed');
  frames.shift()!(1650);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('failed-loop');
  expect(onAnimationEnd).not.toHaveBeenCalled();
  frames.shift()!(2500);
  expect(onAnimationEnd).toHaveBeenCalledExactlyOnceWith('failed', 2500);
  frames.shift()!(2540);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('failed-recover');
  frames.shift()!(3200);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('idle');
  expect(onAnimationEnd).toHaveBeenCalledTimes(1);
  renderer.dispose();
});

it('静态帧与尚未展开的工位直接切入目标动作', async () => {
  for (const staticFrame of [true, false]) {
    const { frames, canvas } = setupRaf();
    const onDraw = vi.fn();
    const renderer = new PetRenderer({ staticFrame, onDraw });
    await renderer.mount(canvas, manifest);
    renderer.setVisible(true, 0);
    renderer.setState('running', 100);
    renderer.setState('interrupted', 150);
    frames.shift()!(160);
    expect(onDraw.mock.lastCall?.[2].clipId).toBe('interrupted');
    renderer.dispose();
  }
});

it('自主活动复用普通审阅动作，同名任务到达时开始招呼和催促', async () => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ onDraw });
  await renderer.mount(canvas, manifest);
  renderer.setVisible(true, 0);
  renderer.setState('review', 100, true, { taskFeedback: false });
  frames.shift()!(120);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('review');
  renderer.setState('review', 200);
  frames.shift()!(220);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('ask-call');
  frames.shift()!(1400);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('review');
  frames.shift()!(6600);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('ask-nudge');
  renderer.dispose();
});

it('提着桌宠时跳过工位退场，放手后从头播放中断反馈', async () => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const onAnimationEnd = vi.fn();
  const renderer = new PetRenderer({ onDraw, onAnimationEnd });
  await renderer.mount(canvas, manifest);
  renderer.setVisible(true, 0);
  renderer.setState('running', 100);
  frames.shift()!(600);
  renderer.setEdgePeek({ side: null, dragging: true }, 700);
  renderer.setState('interrupted', 710);
  frames.shift()!(2400);
  expect(onDraw.mock.lastCall?.[2].clipId).toBe('drag-dangle');
  expect(onAnimationEnd).not.toHaveBeenCalled();

  renderer.setEdgePeek({ side: null, dragging: false }, 2500);
  frames.shift()!(3100);
  expect(onDraw.mock.lastCall?.[2]).toMatchObject({ clipId: 'interrupted', frameIndex: 0 });
  frames.shift()!(4600);
  expect(onAnimationEnd).toHaveBeenCalledExactlyOnceWith('interrupted', 4600);
  renderer.dispose();
});

it('只有提着桌宠来回晃动才会晃晕，松手时取走一次眩晕', async () => {
  const { frames, canvas } = setupRaf();
  const renderer = new PetRenderer();
  await renderer.mount(canvas, manifest);
  renderer.setVisible(true, 0);
  const shake = (from: number) =>
    Array.from({ length: 10 }, (_, i) =>
      renderer.handleDragMove({ dx: i % 2 ? 70 : -70, dy: 0 }, from + i * 90),
    ).filter(Boolean).length;
  expect(shake(100)).toBe(0);

  renderer.setEdgePeek({ side: null, dragging: true }, 1100);
  expect(shake(1200)).toBe(1);
  frames.shift()!(2100);
  renderer.setEdgePeek({ side: null, dragging: false }, 2200);
  expect(renderer.takeDragDizzy(2210)).toBe(true);
  expect(renderer.takeDragDizzy(2220)).toBe(false);

  renderer.setEdgePeek({ side: 'left', dragging: false }, 3000);
  expect(shake(3100)).toBe(0);
  renderer.dispose();
});

it('模型加载期间收到待回答任务时，首帧仍会从头招呼', async () => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const asset = { dispose: vi.fn() } as unknown as LoadedVrmAsset;
  let resolveAsset!: (asset: LoadedVrmAsset) => void;
  const renderer = new PetRenderer({
    onDraw,
    loadAsset: () =>
      new Promise((resolve) => {
        resolveAsset = resolve;
      }),
  });
  const ready = renderer.mount(canvas, manifest);
  renderer.setVisible(true, 0);
  renderer.setState('waiting', 100);
  resolveAsset(asset);
  await ready;
  frames.shift()!(5000);
  expect(onDraw.mock.lastCall?.[2]).toMatchObject({ clipId: 'ask-call', frameIndex: 0 });
  renderer.dispose();
});

it('画布比定位框大时，舞台仍对齐定位框；贴边期间只裁掉朝向屏幕外的一侧', async () => {
  const { frames, canvas } = setupRaf();
  const style = { clipPath: '', transform: '' };
  Object.assign(canvas, { width: 400, height: 472, clientWidth: 400, clientHeight: 472, style });
  const onPose = vi.fn();
  const renderer = new PetRenderer({
    resolveModelUrl: () => 'model.vrm',
    frame: petFrame,
    // 舞台比定位框左右各宽 40，用来观察裁切。
    viewport: (width, height) => ({ x: -40, y: height - 180, width: width + 80, height: 180 }),
    onPose,
  });
  await renderer.mount(canvas, manifest, 'model.vrm');
  renderer.setVisible(true, 0);
  frames.shift()!(100);
  const columns = () => onPose.mock.lastCall![0].runs[0].slice(1);
  expect(onPose.mock.lastCall![1]).toEqual({ x: 40, y: 260, width: 320, height: 180 });
  expect(columns()).toEqual([40, 360]);
  expect(style.clipPath).toBe('');

  renderer.setEdgePeek({ side: 'left', dragging: false }, 200);
  frames.shift()!(400);
  expect(style.clipPath).toBe('inset(0 0.000% 0 20.000%)');
  expect(columns()).toEqual([80, 360]);

  renderer.setEdgePeek({ side: null, dragging: false }, 1000);
  frames.shift()!(5000);
  expect(style.clipPath).toBe('');
  expect(columns()).toEqual([40, 360]);
});

it('自主移动先张望再迈步，到达后回到站姿，后续状态不残留移动参数', async () => {
  const { frames, canvas } = setupRaf();
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ resolveModelUrl: () => 'model.vrm', onDraw });
  await renderer.mount(canvas, manifest, 'model.vrm');
  renderer.setVisible(true, 0);
  const clipAt = (ms: number) => {
    frames.shift()!(ms);
    return onDraw.mock.lastCall?.[2].clipId;
  };
  renderer.setState('walking-left', 1000, true, {
    locomotion: {
      distancePx: 200,
      leadMs: 320,
      rampMs: 320,
      durationMs: 2320,
      from: [-1, 0],
      to: [-1, 0],
    },
  });
  expect(clipAt(1100)).toBe('idle');
  expect(clipAt(1300)).toBe('walking-left');
  // 任务状态刷新不会打断行走。
  renderer.setState('walking-left', 1400);
  expect(clipAt(3600)).toBe('walking-left');
  expect(clipAt(3700)).toBe('idle');

  // 没有移动参数的同名动作照常循环播放。
  renderer.setState('running-left', 4000, true);
  expect(clipAt(4100)).toBe('running-left');
  expect(clipAt(9000)).toBe('running-left');
  renderer.dispose();
});
