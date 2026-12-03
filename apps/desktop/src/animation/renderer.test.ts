import { afterEach, expect, it, vi } from 'vitest';
import type { PetManifest } from '../types';
import { PetRenderer } from './renderer';

const manifest: PetManifest = {
  version: 2,
  id: 'deepseek-whale-maid-3d',
  name: 'DeepSeek娘',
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
    viewport: (w, h) => ({ x: w * (40 / 240), y: h - h * (180 / 440), width: w * (160 / 240), height: h * (180 / 440) }),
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
