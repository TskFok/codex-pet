import { afterEach, expect, it, vi } from 'vitest';
import type { PetManifest } from '../types';
import { PetEffects } from './effects';
import * as dragLiftDrawing from './drag-lift';
import { PetRenderer } from './renderer';
import * as workSceneDrawing from './work-scene';

const manifest: PetManifest = {
  version: 1,
  id: 'yueying',
  name: '月影测试',
  atlas: { path: 'atlas.webp', width: 30, height: 10, cellWidth: 10, cellHeight: 10 },
  animations: {
    idle: {
      loopStart: 0,
      frames: [
        { rect: { x: 0, y: 0, width: 10, height: 10 }, durationMs: 100 },
        { rect: { x: 10, y: 0, width: 10, height: 10 }, durationMs: 170 },
      ],
    },
    waving: { frames: [{ rect: { x: 20, y: 0, width: 10, height: 10 }, durationMs: 200 }] },
  },
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function browser() {
  const callbacks = new Map<number, FrameRequestCallback>();
  const images: ImageStub[] = [];
  const pendingDecode = new Map<string, Promise<void>>();
  let frameId = 0;
  let now = 0;
  class ImageStub {
    src = '';
    constructor() { images.push(this); }
    decode = vi.fn(() => pendingDecode.get(this.src) ?? Promise.resolve());
  }
  vi.stubGlobal('Image', ImageStub);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  function canvas() {
    const drawImage = vi.fn();
    const context = { clearRect: vi.fn(), drawImage };
    const node = { width: 100, height: 100, getContext: () => context } as unknown as HTMLCanvasElement;
    return { node, drawImage };
  }
  function frame(timestamp: number) {
    now = timestamp;
    const batch = [...callbacks.keys()];
    for (const id of batch) {
      const callback = callbacks.get(id);
      callbacks.delete(id);
      callback?.(timestamp);
    }
  }
  return { callbacks, images, pendingDecode, canvas, frame };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('默认 30 FPS 只画 0、34ms，卡顿后只画当前姿态并复用已解码图集', async () => {
  const { images, canvas, frame, callbacks } = browser();
  const target = canvas();
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: () => '/bundled-atlas.webp', onDraw });
  await renderer.mount(target.node, manifest);
  renderer.setVisible(true, 0);
  [0, 16, 34].forEach(frame);
  expect(onDraw.mock.calls.map(([ms]) => ms)).toEqual([0, 34]);

  frame(5000);
  expect(target.drawImage.mock.calls.map(([, x]) => x)).toEqual([0, 0, 10]);
  expect(callbacks.size).toBe(1);
  renderer.setState('waving', 5001);
  frame(5034);
  expect(target.drawImage).toHaveBeenLastCalledWith(images[0], 20, 0, 10, 10, 0, 0, 100, 100);
  expect(images.map((image) => image.src)).toEqual(['/bundled-atlas.webp']);
  expect(images[0].decode).toHaveBeenCalledTimes(1);
});

it('切换 60 FPS 保留动作时间基准，回到 30 FPS 后仍只有一条循环', async () => {
  const { canvas, frame, callbacks } = browser();
  const target = canvas();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path });
  await renderer.mount(target.node, manifest);
  renderer.setVisible(true, 0);
  frame(90);
  renderer.setFps(60);
  [100, 116.7, 133.4].forEach(frame);
  expect(target.drawImage.mock.calls.map(([, x]) => x)).toEqual([0, 10, 10, 10]);
  renderer.setFps(30);
  [150, 166, 184].forEach(frame);
  expect(target.drawImage).toHaveBeenCalledTimes(6);
  expect(callbacks.size).toBe(1);
});

it('隐藏立即取消待执行回调，恢复时以当前状态从动作开头播放', async () => {
  const { canvas, frame, callbacks } = browser();
  const target = canvas();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path });
  await renderer.mount(target.node, manifest);
  renderer.setVisible(true, 0);
  frame(150);
  renderer.setVisible(false, 160);
  expect(callbacks.size).toBe(0);
  frame(600);
  expect(target.drawImage).toHaveBeenCalledTimes(1);
  renderer.setVisible(true, 600);
  renderer.setVisible(true, 620);
  frame(690);
  frame(708);
  frame(724);
  expect(target.drawImage.mock.calls.map(([, x]) => x)).toEqual([10, 0, 10]);
  renderer.dispose();
  renderer.dispose();
  expect(callbacks.size).toBe(0);
});

it('解码期间的重复挂载与替换只允许最后一次挂载启动，卸载可使待完成的挂载失效', async () => {
  const { canvas, frame, images, pendingDecode, callbacks } = browser();
  const first = canvas();
  const second = canvas();
  const third = canvas();
  const old = deferred();
  const latest = deferred();
  pendingDecode.set('atlas.webp', old.promise);
  pendingDecode.set('new.webp', latest.promise);
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path });
  renderer.setVisible(true, 0);
  const older = renderer.mount(first.node, manifest);
  const repeated = renderer.mount(first.node, manifest);
  const next = renderer.mount(second.node, { ...manifest, atlas: { ...manifest.atlas, path: 'new.webp' } });
  latest.resolve();
  await next;
  old.resolve();
  await Promise.all([older, repeated]);
  frame(0);
  expect(first.drawImage).not.toHaveBeenCalled();
  expect(second.drawImage).toHaveBeenCalledTimes(1);
  expect(images.map((image) => image.src)).toEqual(['atlas.webp', 'new.webp']);
  expect(callbacks.size).toBe(1);
  const loading = deferred();
  pendingDecode.set('third.webp', loading.promise);
  const pending = renderer.mount(third.node, { ...manifest, atlas: { ...manifest.atlas, path: 'third.webp' } });
  renderer.dispose();
  loading.resolve();
  await pending;
  frame(36);
  expect(third.drawImage).not.toHaveBeenCalled();
  expect(callbacks.size).toBe(0);
  await renderer.mount(third.node, manifest);
  renderer.setVisible(true, 36);
  frame(36);
  expect(third.drawImage).toHaveBeenCalledTimes(1);
  expect(callbacks.size).toBe(1);
});

it('静止诊断每次显示只画首帧，保留真正绘制回调的时间', async () => {
  const { images, canvas, callbacks, frame } = browser();
  const target = canvas();
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, staticFrame: true, onDraw });
  await renderer.mount(target.node, manifest);
  renderer.setVisible(true, 0);
  renderer.setIdleChoreographyEnabled(true, 0);
  expect(renderer.playIdleAction('spin-peek', 0)).toBe(false);
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  frame(0);
  expect(target.drawImage).toHaveBeenCalledExactlyOnceWith(images[0], 0, 0, 10, 10, 0, 0, 100, 100);
  expect(callbacks.size).toBe(0);
  frame(400);
  expect(onDraw.mock.calls.map(([ms]) => ms)).toEqual([0]);
});

it('指定桌宠视口后只绘制并采样底部桌宠区域，上方留白保持透明', async () => {
  const { images, frame } = browser();
  const drawImage = vi.fn();
  const getImageData = vi.fn((_x: number, _y: number, w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4).fill(255),
  }));
  const context = { clearRect: vi.fn(), drawImage, getImageData };
  const node = { width: 240, height: 320, getContext: () => context } as unknown as HTMLCanvasElement;
  const onPose = vi.fn();
  const renderer = new PetRenderer({
    resolveAtlasUrl: (atlas) => atlas.path,
    viewport: () => ({ x: 40, y: 140, width: 160, height: 180 }),
    onPose,
    staticFrame: true,
  });
  await renderer.mount(node, manifest);
  renderer.setVisible(true, 0);
  frame(0);
  expect(drawImage).toHaveBeenLastCalledWith(images[0], 0, 0, 10, 10, 40, 150, 160, 160);
  expect(getImageData).toHaveBeenCalledWith(40, 150, 160, 160);
  expect(onPose).toHaveBeenCalledTimes(1);
  const [mask] = onPose.mock.calls[0];
  expect(mask.width).toBe(240);
  expect(mask.height).toBe(320);
  expect(mask.runs[0]).toEqual([150, 40, 200]);
  expect(mask.runs[mask.runs.length - 1]).toEqual([309, 40, 200]);
});

it('单次动作播放结束后触发结束回调并可在同一帧切回循环动作，避免卡死在末帧', async () => {
  const { images, canvas, frame } = browser();
  const target = canvas();
  const drawn: Array<{ state: string; frameIndex: number }> = [];
  const ended = vi.fn((_state: string, timestamp: number) => {
    renderer.setState('idle', timestamp);
  });
  const renderer = new PetRenderer({
    resolveAtlasUrl: (atlas) => atlas.path,
    onAnimationEnd: ended,
    onDraw: (_ms, state, sample) => drawn.push({ state, frameIndex: sample.frameIndex }),
  });
  await renderer.mount(target.node, manifest);
  renderer.setVisible(true, 0);
  renderer.setIdleChoreographyEnabled(false, 0);
  renderer.setState('waving', 0);

  frame(0);
  frame(100);
  expect(ended).not.toHaveBeenCalled();
  expect(target.drawImage).toHaveBeenLastCalledWith(images[0], 20, 0, 10, 10, 0, 0, 100, 100);

  // waving 总时长 200ms，到达 200ms 时切回 idle 并立刻绘制 idle 首帧，随后继续按 idle 推进
  frame(200);
  expect(ended).toHaveBeenCalledTimes(1);
  expect(ended).toHaveBeenCalledWith('waving', 200);
  expect(target.drawImage).toHaveBeenLastCalledWith(images[0], 0, 0, 10, 10, 0, 0, 100, 100);

  frame(310);
  expect(target.drawImage).toHaveBeenLastCalledWith(images[0], 10, 0, 10, 10, 0, 0, 100, 100);
  expect(drawn).toEqual([
    { state: 'waving', frameIndex: 0 },
    { state: 'waving', frameIndex: 0 },
    { state: 'idle', frameIndex: 0 },
    { state: 'idle', frameIndex: 1 },
  ]);

  // 进行中的单次动作显式重播时重新计时，结束后再次触发回调
  renderer.setState('waving', 400);
  frame(450);
  renderer.setState('waving', 500, true);
  frame(650);
  expect(ended).toHaveBeenCalledTimes(1);
  frame(700);
  expect(ended).toHaveBeenCalledTimes(2);
  expect(ended).toHaveBeenLastCalledWith('waving', 700);
});

it('点击弹跳与粒子特效不污染命中掩码缓存，静止诊断模式忽略互动特效', async () => {
  const { frame } = browser();
  const drawImage = vi.fn();
  const getImageData = vi.fn((_x: number, _y: number, w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4).fill(255),
  }));
  const save = vi.fn();
  const restore = vi.fn();
  const context = {
    clearRect: vi.fn(),
    drawImage,
    getImageData,
    save,
    restore,
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  };
  const node = { width: 200, height: 200, getContext: () => context } as unknown as HTMLCanvasElement;
  const onPose = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onPose });
  await renderer.mount(node, manifest);
  renderer.setVisible(true, 0);

  // 在首帧未缓存掩码时就触发弹跳特效：仍必须先用原始姿态采样掩码，再用弹跳姿态绘制
  renderer.triggerInteractionEffect({ x: 0.5, y: 0.5, kind: 'heart', bounce: 1 }, 0);
  frame(40);
  expect(onPose).toHaveBeenCalledTimes(1);
  expect(getImageData).toHaveBeenCalledTimes(1);
  // 首帧未命中缓存时会先画原姿态供采样，再重画弹跳姿态
  expect(drawImage).toHaveBeenCalledTimes(2);
  const [canonical, bounced] = drawImage.mock.calls;
  expect(canonical[7]).toBe(200);
  expect(bounced[7]).toBeGreaterThan(200);
  expect(bounced[8]).toBeLessThan(200);
  // 粒子已绘制
  expect(save).toHaveBeenCalled();

  // 下一帧同帧掩码已缓存：不再重复调用 getImageData，也只绘制一次弹跳姿态
  frame(80);
  expect(getImageData).toHaveBeenCalledTimes(1);
  expect(drawImage).toHaveBeenCalledTimes(3);
  expect(renderer.hasAnimation('idle')).toBe(true);
  expect(renderer.hasAnimation('missing')).toBe(false);
});

it('v2 待机使用独立方向帧与脚底变换，命中缓存只采样原始精灵', async () => {
  const { frame, images } = browser();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const ctx = {
    clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(),
    translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4).fill(255),
    })),
  };
  const node = { width: 100, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
  const onPose = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onPose });
  const lookDirections = Array.from({ length: 16 }, (_, index) => ({ x: index * 10, y: 10, width: 10, height: 10 }));
  await renderer.mount(node, { ...manifest, lookDirections });
  renderer.setVisible(true, 0);
  expect(renderer.playIdleAction('curious-peek', 0)).toBe(true);
  renderer.triggerInteractionEffect({ x: 0.5, y: 0.6, kind: 'question' }, 850, true);
  frame(900);
  expect(ctx.fillText).not.toHaveBeenCalled();
  expect(ctx.drawImage).toHaveBeenNthCalledWith(1, images[0], 20, 10, 10, 10, 0, 0, 100, 100);
  expect(ctx.getImageData).toHaveBeenCalledWith(0, 0, 100, 100);
  expect(ctx.getImageData.mock.invocationCallOrder[0]).toBeLessThan(ctx.save.mock.invocationCallOrder[0]);
  expect(ctx.translate).toHaveBeenCalledWith(53.2, 100);
  expect(ctx.rotate).toHaveBeenCalledWith(0.15);
  expect(ctx.scale).toHaveBeenCalledWith(1.05, 1.05);
  expect(ctx.drawImage).toHaveBeenLastCalledWith(images[0], 20, 10, 10, 10, -50, -100, 100, 100);

  frame(940);
  expect(ctx.getImageData).toHaveBeenCalledTimes(1);
  expect(ctx.drawImage).toHaveBeenCalledTimes(3);
  expect(onPose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ width: 100, height: 100 }), lookDirections[2]);
  expect(ctx.fillText).toHaveBeenCalledExactlyOnceWith('?', 0, 0);
});

it('显式动作可在关闭自动编排时播放，待机精灵结束不触发业务回调', async () => {
  const { canvas, frame } = browser();
  const target = canvas();
  const onAnimationEnd = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onAnimationEnd });
  await renderer.mount(target.node, manifest);
  renderer.setVisible(true, 0);
  renderer.setIdleChoreographyEnabled(false, 0);
  expect(renderer.playIdleAction('happy-wiggle', 0)).toBe(true);
  frame(300);
  frame(600);
  expect(target.drawImage.mock.calls.map(([, x]) => x)).toEqual([20, 20]);
  expect(onAnimationEnd).not.toHaveBeenCalled();

  renderer.setState('waving', 600);
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  expect(renderer.playIdleAction('stretch', 600)).toBe(true);
  frame(840);
  expect(onAnimationEnd).toHaveBeenCalledExactlyOnceWith('waving', 840);
  expect(renderer.getActiveIdleAction()).toBe('stretch');
});

it('中断、关闭编排、隐藏、换宠和卸载都会清除待机动作', async () => {
  const { canvas, frame, callbacks, images } = browser();
  const target = canvas();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path });
  await renderer.mount(target.node, manifest);
  renderer.setVisible(true, 0);
  renderer.playIdleAction('pacing', 0);
  renderer.interruptIdleAction(200);
  frame(200);
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  expect(target.drawImage).toHaveBeenLastCalledWith(images[0], 10, 0, 10, 10, 0, 0, 100, 100);
  renderer.playIdleAction('stretch', 200);
  renderer.setIdleChoreographyEnabled(false, 250);
  expect(renderer.getActiveIdleAction()).toBeUndefined();

  renderer.playIdleAction('mini-hop', 300);
  renderer.setVisible(false, 350);
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  expect(callbacks.size).toBe(0);
  renderer.setVisible(true, 400);
  renderer.playIdleAction('daydream', 400);
  await renderer.mount(target.node, { ...manifest, id: 'another-pet' });
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  renderer.playIdleAction('doze', 400);
  renderer.dispose();
  expect(renderer.getActiveIdleAction()).toBeUndefined();
});

it('退出长时间任务或恢复自动编排时重新等待一个冷却周期', async () => {
  const { canvas, frame } = browser();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path });
  await renderer.mount(canvas().node, manifest);
  renderer.setVisible(true, 0);
  frame(0);
  renderer.setIdleChoreographyEnabled(false, 30);
  frame(5000);

  renderer.setIdleChoreographyEnabled(true, 5100);
  frame(5100);
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  frame(8900);
  expect(renderer.getActiveIdleAction()).toBe('glance-around');

  renderer.setState('waving', 9000);
  frame(14_000);
  renderer.setState('idle', 14_100);
  frame(14_100);
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  frame(17_900);
  expect(renderer.getActiveIdleAction()).toBe('stretch');
});

it('导入包缺少 idle 时用首个可用动画承载自动待机，并保留静止诊断首帧', async () => {
  const { canvas, frame, images } = browser();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const imported = { ...manifest, animations: { waiting: manifest.animations.waving } };
  const target = canvas();
  const onAnimationEnd = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onAnimationEnd });
  await renderer.mount(target.node, imported);
  expect(renderer.setState('idle', 0)).toBe(true);
  renderer.setVisible(true, 0);
  frame(0);
  expect(target.drawImage).toHaveBeenLastCalledWith(images[0], 20, 0, 10, 10, 0, 0, 100, 100);
  frame(3800);
  expect(renderer.getActiveIdleAction()).toBe('glance-around');
  expect(onAnimationEnd).not.toHaveBeenCalled();

  const frozen = canvas();
  const onDraw = vi.fn();
  const staticRenderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, staticFrame: true, onDraw });
  await staticRenderer.mount(frozen.node, imported);
  staticRenderer.setVisible(true, 3800);
  frame(3900);
  expect(frozen.drawImage).toHaveBeenCalledExactlyOnceWith(images[1], 20, 0, 10, 10, 0, 0, 100, 100);
  expect(onDraw).toHaveBeenCalledExactlyOnceWith(3900, 'waiting', expect.objectContaining({ frameIndex: 0 }));
});

it('显式待机的附带粒子不产生弹跳，取消动作时立即清掉粒子', async () => {
  const { frame, images } = browser();
  const ctx = {
    clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(),
    translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(),
  };
  const node = { width: 100, height: 100, getContext: () => ctx } as unknown as HTMLCanvasElement;
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path });
  await renderer.mount(node, manifest);
  renderer.setVisible(true, 0);
  renderer.setIdleChoreographyEnabled(false, 0);
  renderer.playIdleAction('stretch', 40);
  renderer.triggerInteractionEffect({ kind: 'question', x: 0.5, y: 0.7, bounce: 1, count: 1 }, 0, true);
  frame(40);
  expect(ctx.fillText).toHaveBeenCalledExactlyOnceWith('?', 0, 0);
  expect(ctx.drawImage).toHaveBeenLastCalledWith(images[0], 0, 0, 10, 10, 0, 0, 100, 100);
  renderer.interruptIdleAction(80);
  frame(80);
  expect(ctx.fillText).toHaveBeenCalledTimes(1);
});

it('全局指针接管待机方向并复用姿态遮罩，回正后恢复待机编排', async () => {
  const { frame } = browser();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const lookDirections = Array.from({ length: 16 }, (_, i) => ({ x: 30 + i * 10, y: 0, width: 10, height: 10 }));
  const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray(100 * 100 * 4).fill(255) }));
  const context = { clearRect: vi.fn(), drawImage: vi.fn(), getImageData };
  const canvas = { width: 100, height: 100, getContext: () => context } as unknown as HTMLCanvasElement;
  const onDraw = vi.fn();
  const onPose = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onDraw, onPose });
  await renderer.mount(canvas, { ...manifest, lookDirections });
  renderer.setVisible(true, 0);
  frame(0);

  const east = { x: 1.4, y: 0.71, dx: 216, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false };
  renderer.handlePointer(east, undefined, 3700);
  frame(3800);
  frame(3900);
  expect(onDraw).toHaveBeenLastCalledWith(3900, 'idle', expect.objectContaining({ rect: lookDirections[4] }));
  expect(renderer.getActiveIdleAction()).toBeUndefined();
  expect(getImageData).toHaveBeenCalledTimes(2);
  expect(onPose).toHaveBeenCalledTimes(2);

  frame(6100);
  expect(onDraw.mock.lastCall?.[2].rect).not.toBe(lookDirections[4]);
  frame(10000);
  expect(renderer.getActiveIdleAction()).toBeDefined();
});

it('边缘热区随平滑姿态横移、裁切和回中，稳定姿态沿用缓存', async () => {
  const { frame } = browser();
  const onPose = vi.fn();
  const onIdleActionStart = vi.fn();
  const drawImage = vi.fn();
  const getImageData = vi.fn((x: number, y: number, width: number, height: number) => {
    const [, , , , , left, top, spriteWidth, spriteHeight] = drawImage.mock.lastCall!;
    const alpha = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      if (y + row < top || y + row >= top + spriteHeight) continue;
      for (let col = 0; col < width; col++) {
        if (x + col >= left && x + col < left + spriteWidth) alpha[(row * width + col) * 4 + 3] = 255;
      }
    }
    return { data: alpha };
  });
  const context = { clearRect: vi.fn(), drawImage, getImageData };
  const canvas = { width: 240, height: 440, getContext: () => context } as unknown as HTMLCanvasElement;
  const renderer = new PetRenderer({
    resolveAtlasUrl: (atlas) => atlas.path, onPose, onIdleActionStart,
    viewport: () => ({ x: 40, y: 260, width: 160, height: 180 }),
  });
  await renderer.mount(canvas, {
    ...manifest, animations: { idle: { loopStart: 0, frames: [manifest.animations.idle.frames[0]] } },
  });
  renderer.setVisible(true, 0);
  frame(0);
  const centered = onPose.mock.lastCall?.[0];
  expect(centered.runs[0]).toEqual([270, 40, 200]);

  renderer.setEdgePeek({ side: 'left', dragging: true }, 20);
  frame(100);
  frame(260);
  const left = onPose.mock.lastCall?.[0];
  expect(left.runs[0][1]).toBe(0);
  expect(left.runs[0][2]).toBeLessThan(80);
  const reads = getImageData.mock.calls.length;
  [310, 360, 4000, 8000].forEach(frame);
  expect(getImageData).toHaveBeenCalledTimes(reads);
  expect(onIdleActionStart).not.toHaveBeenCalled();

  renderer.setEdgePeek({ side: null, dragging: false }, 8010);
  frame(8100);
  const exiting = onPose.mock.lastCall?.[0];
  expect(exiting.runs[0][1]).toBeGreaterThan(0);
  expect(exiting.runs[0][1]).toBeLessThan(40);
  frame(8250);
  expect(onPose.mock.lastCall?.[0]).toBe(centered);

  renderer.setEdgePeek({ side: 'right', dragging: true }, 8300);
  frame(8550);
  expect(onPose.mock.lastCall?.[0].runs[0][1]).toBeGreaterThan(160);
  expect(onPose.mock.lastCall?.[0].runs[0][2]).toBe(240);
});

it('靠左探头时用偏移后的眼睛位置看向鼠标', async () => {
  const { canvas, frame } = browser();
  const onDraw = vi.fn();
  const lookDirections = Array.from({ length: 16 }, (_, i) => ({ x: 30 + i * 10, y: 0, width: 10, height: 10 }));
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onDraw });
  await renderer.mount(canvas().node, { ...manifest, lookDirections });
  renderer.setVisible(true, 0);
  renderer.setEdgePeek({ side: 'left', dragging: false }, 0);
  frame(250);
  // 鼠标在窗口中心以左，但在贴左边缘的眼睛右侧。
  renderer.handlePointer({ x: 0.2, y: 0.28, dx: -30, dy: 0, hoveringPet: true, hoveringBubble: false, pressed: false }, undefined, 260);
  frame(300);
  expect(onDraw.mock.lastCall?.[2].rect).toBe(lookDirections[4]);
});

it('优先播放任务和自主活动，宠物点击只在短暂交互结束后补上朝向', async () => {
  const { canvas, frame } = browser();
  const lookDirections = Array.from({ length: 16 }, (_, i) => ({ x: 30 + i * 10, y: 0, width: 10, height: 10 }));
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onDraw });
  await renderer.mount(canvas().node, {
    ...manifest, lookDirections, animations: { ...manifest.animations, review: manifest.animations.waving },
  });
  renderer.setVisible(true, 0);
  const east = { x: 1.4, y: 0.28, dx: 90, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: false };
  renderer.handlePointer(east, undefined, 5);
  renderer.setState('review', 10);
  renderer.handlePointer(east, undefined, 15);
  frame(60);
  expect(onDraw).toHaveBeenLastCalledWith(60, 'review', expect.objectContaining({ rect: manifest.animations.waving.frames[0].rect }));

  renderer.setState('idle', 70);
  renderer.playIdleAction('stretch', 70);
  renderer.handlePointer(east, undefined, 80);
  frame(150);
  expect(renderer.getActiveIdleAction()).toBe('stretch');
  expect(onDraw.mock.lastCall?.[2].rect).not.toBe(lookDirections[4]);
  renderer.interruptIdleAction(200);

  renderer.setState('waving', 200);
  renderer.setMouseReactionEnabled(false, true);
  renderer.handlePointerClick({ x: 0.25, y: 0.28 }, 200);
  frame(240);
  expect(onDraw).toHaveBeenLastCalledWith(240, 'waving', expect.objectContaining({ rect: manifest.animations.waving.frames[0].rect }));
  renderer.setState('idle', 450);
  renderer.setMouseReactionEnabled(true);
  frame(460);
  expect(onDraw).toHaveBeenLastCalledWith(460, 'idle', expect.objectContaining({ rect: lookDirections[12] }));

  renderer.setVisible(false, 470);
  renderer.handlePointer(east, undefined, 475);
  renderer.handlePointerClick({ x: 1, y: 0.28 }, 475);
  renderer.setVisible(true, 500);
  frame(530);
  expect(onDraw.mock.lastCall?.[2].rect).toBe(manifest.animations.idle.frames[0].rect);
});

it('静态帧忽略指针事件和点击位置', async () => {
  const { canvas, frame } = browser();
  const lookDirections = Array.from({ length: 16 }, (_, i) => ({ x: 30 + i * 10, y: 0, width: 10, height: 10 }));
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onDraw, staticFrame: true });
  await renderer.mount(canvas().node, { ...manifest, lookDirections });
  renderer.setVisible(true, 0);
  renderer.handlePointer({ x: 2, y: 0.28, dx: 150, dy: 0, hoveringPet: false, hoveringBubble: false, pressed: true, click: 'left' }, undefined, 5);
  renderer.handlePointerClick({ x: 1, y: 0.28 }, 10);
  frame(100);
  expect(onDraw).toHaveBeenLastCalledWith(100, 'idle', expect.objectContaining({ rect: manifest.animations.idle.frames[0].rect }));
});

it('仅自动待机动作开始时触发一次 onIdleActionStart，显式待机动作不重复触发', async () => {
  const { canvas, frame } = browser();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const onIdleActionStart = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onIdleActionStart });
  await renderer.mount(canvas().node, manifest);
  renderer.setVisible(true, 0);

  // 显式播放（来自 DeepSeek）不触发本地自动待机碎碎念回调
  renderer.playIdleAction('doze', 0, 1000);
  frame(100);
  expect(onIdleActionStart).not.toHaveBeenCalled();

  // 中断后回到自动待机：首次达到冷却点时触发一次，同动作持续期间不重复触发
  renderer.interruptIdleAction(1000);
  frame(4750);
  expect(onIdleActionStart).not.toHaveBeenCalled();
  frame(4800);
  expect(onIdleActionStart).toHaveBeenCalledTimes(1);
  expect(onIdleActionStart).toHaveBeenLastCalledWith('glance-around', 4800);
  frame(4900);
  expect(onIdleActionStart).toHaveBeenCalledTimes(1);
});

const workManifest: PetManifest = {
  ...manifest,
  animations: {
    idle: { loopStart: 0, frames: [manifest.animations.idle.frames[0]] },
    running: { ...manifest.animations.waving, loopStart: 0 },
    review: { frames: [manifest.animations.idle.frames[1]] },
  },
};

function workCanvas() {
  const fill = vi.fn();
  const drawImage = vi.fn();
  const clearRect = vi.fn(() => fill.mockClear());
  const getImageData = vi.fn((_x: number, y: number, width: number, height: number) => {
    const data = new Uint8ClampedArray(width * height * 4);
    // 用独立像素表示精灵和只在工作遮罩中出现的桌面。
    data[(y === 260 ? 10 * width : 0) * 4 + 3] = 255;
    if (fill.mock.calls.length && width === 240 && y <= 426 && y + height > 426) {
      data[((426 - y) * width + 10) * 4 + 3] = 255;
      data[((426 - y) * width + 220) * 4 + 3] = 255;
    }
    return { data };
  });
  const createRadialGradient = vi.fn(() => ({ addColorStop: vi.fn() }));
  const fillText = vi.fn();
  const context = {
    clearRect, drawImage, getImageData, createRadialGradient, fill, fillText, strokeText: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), rotate: vi.fn(), transform: vi.fn(),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(), bezierCurveTo: vi.fn(), closePath: vi.fn(),
    rect: vi.fn(), clip: vi.fn(), stroke: vi.fn(), fillRect: vi.fn(), ellipse: vi.fn(), globalAlpha: 1,
  };
  const target = { width: 240, height: 440, getContext: () => context } as unknown as HTMLCanvasElement;
  return { target, context };
}

const workViewport = () => ({ x: 40, y: 260, width: 160, height: 180 });

it('绘制顺序为后景、精灵、前景，工作遮罩横跨两边并按帧缓存，退出时立即恢复', async () => {
  const { frame } = browser();
  const { target, context } = workCanvas();
  const backdrop = vi.spyOn(workSceneDrawing, 'drawWorkBackdrop');
  const foreground = vi.spyOn(workSceneDrawing, 'drawWorkForeground');
  const onPose = vi.fn();
  const onDraw = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, viewport: workViewport, onPose, onDraw });
  await renderer.mount(target, workManifest);
  renderer.setVisible(true, 0);
  renderer.setIdleChoreographyEnabled(false, 0);
  frame(0);
  const [originalMask, originalRect] = onPose.mock.lastCall!;
  expect(originalMask.runs).toEqual([[270, 40, 41]]);

  expect(renderer.setState('running', 40)).toBe(true);
  frame(40);
  expect(context.createRadialGradient).not.toHaveBeenCalled();
  frame(80);
  expect(onDraw).toHaveBeenLastCalledWith(80, 'running', expect.objectContaining({ rect: originalRect }));
  frame(120);
  expect(context.getImageData).toHaveBeenCalledTimes(2);
  frame(260);
  const workMask = onPose.mock.lastCall?.[0];
  expect(workMask.runs).toEqual([[270, 0, 1], [426, 10, 11], [426, 220, 221]]);
  expect(context.getImageData).toHaveBeenLastCalledWith(0, 260, 240, 180);
  [300, 380, 500].forEach(frame);
  expect(context.rect).toHaveBeenCalledWith(0, 260, 240, 180);
  expect(context.getImageData).toHaveBeenCalledTimes(3);
  expect(onPose).toHaveBeenCalledTimes(3);
  const spriteOrder = context.drawImage.mock.invocationCallOrder.slice(-1)[0]!;
  expect(backdrop.mock.invocationCallOrder.slice(-1)[0]).toBeLessThan(spriteOrder);
  expect(foreground.mock.invocationCallOrder.slice(-1)[0]).toBeGreaterThan(spriteOrder);

  renderer.setState('idle', 505);
  expect(onPose).toHaveBeenLastCalledWith(originalMask, originalRect);
  expect(context.drawImage.mock.lastCall!.slice(5)).toEqual([40, 270, 160, 160]);
  frame(540);

  renderer.setState('running', 570);
  frame(810);
  expect(onPose).toHaveBeenLastCalledWith(workMask, originalRect);
  expect(context.getImageData).toHaveBeenCalledTimes(3);
});

it('反光只画在独立精灵层，调整为异形尺寸时重新采样全宽并裁掉气泡区', async () => {
  const { frame } = browser();
  const { target, context } = workCanvas();
  const spriteLayer = workCanvas();
  Object.assign(spriteLayer.context, { canvas: spriteLayer.target });
  const createElement = vi.fn(() => spriteLayer.target);
  Object.assign(target, { ownerDocument: { createElement } });
  const viewport = (width: number, height: number) => ({
    x: width / 6, y: height / 2 + 0.25, width: width * 2 / 3, height: height / 2 - 0.25,
  });
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, viewport, onPose: vi.fn() });
  await renderer.mount(target, workManifest);
  renderer.setVisible(true, 0);
  renderer.setState('running', 0);

  frame(240);
  expect(createElement).toHaveBeenCalledExactlyOnceWith('canvas');
  expect(spriteLayer.context).toHaveProperty('globalCompositeOperation', 'source-atop');
  expect(context).not.toHaveProperty('globalCompositeOperation', 'source-atop');
  expect(spriteLayer.context.fillRect).toHaveBeenCalledWith(77, 6, 100, 144);
  expect(context.drawImage).toHaveBeenLastCalledWith(spriteLayer.target, 0, 221);
  expect(context.rect).toHaveBeenCalledWith(0, 221, 240, 219);

  renderer.resize(301, 391);
  frame(280);
  expect(createElement).toHaveBeenCalledTimes(1);
  expect(spriteLayer.target).toMatchObject({ width: 301, height: 195 });
  expect(context.drawImage).toHaveBeenLastCalledWith(spriteLayer.target, 0, 196);
  expect(context.getImageData).toHaveBeenLastCalledWith(0, 195, 301, 196);
  expect(context.rect).toHaveBeenCalledWith(0, 196, 301, 195);
  frame(320);
  expect(context.getImageData).toHaveBeenCalledTimes(2);
});

it('没有 running 素材的导入包仍可工作，并安全使用最精简的绘图上下文', async () => {
  const { canvas, frame } = browser();
  const onDraw = vi.fn();
  const onPose = vi.fn();
  const onAnimationEnd = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, onDraw, onPose, onAnimationEnd });
  await renderer.mount(canvas().node, { ...manifest, animations: { custom: manifest.animations.waving } });
  renderer.setVisible(true, 0);
  expect(renderer.setState('running', 0)).toBe(true);
  [0, 230, 3650, 7200].forEach(frame);
  expect(onDraw.mock.calls.map(([, state]) => state)).toEqual(['running', 'running', 'running', 'running']);
  expect(onDraw.mock.lastCall?.[2].rect).toBe(manifest.animations.waving.frames[0].rect);
  expect(onPose).not.toHaveBeenCalled();
  expect(onAnimationEnd).not.toHaveBeenCalled();
});

it('工作粒子在道具之后绘制，以舞台为原点并单独裁剪，遮罩复用时也能持续飘动', async () => {
  const { frame } = browser();
  const { target, context } = workCanvas();
  const drawParticles = vi.spyOn(PetEffects.prototype, 'drawParticles');
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, viewport: workViewport, onPose: vi.fn() });
  await renderer.mount(target, workManifest);
  renderer.setVisible(true, 0);
  renderer.setState('running', 0);

  frame(3610);
  frame(3700);
  expect(context.getImageData).toHaveBeenCalledTimes(1);
  expect(context.fillText).toHaveBeenCalledWith('</>', 0, 0);
  expect(context.rect).toHaveBeenLastCalledWith(0, 260, 240, 180);
  const workDraw = drawParticles.mock.calls.findIndex(([, width, height, ms]) => width === 240 && height === 180 && ms === 3700);
  expect(workDraw).toBeGreaterThanOrEqual(0);
  const drawOrder = drawParticles.mock.invocationCallOrder[workDraw];
  const rectCount = context.rect.mock.invocationCallOrder.filter((order) => order < drawOrder).length;
  const lastClipBeforeParticles = context.clip.mock.invocationCallOrder.filter((order) => order < drawOrder).slice(-1)[0];
  expect(context.rect.mock.invocationCallOrder[rectCount - 1]).toBeLessThan(lastClipBeforeParticles);
  expect(context.rect.mock.calls[rectCount - 1]).toEqual([0, 260, 240, 180]);
  const translationsBeforeParticles = context.translate.mock.invocationCallOrder.filter((order) => order < drawOrder);
  expect(context.translate.mock.calls[translationsBeforeParticles.length - 1]).toEqual([0, 260]);
  expect(context.fill.mock.invocationCallOrder.slice(-1)[0]).toBeLessThan(drawOrder);
  expect(context.fillText.mock.invocationCallOrder.slice(-1)[0]).toBeGreaterThan(drawOrder);

  renderer.setState('idle', 3720);
  const symbols = context.fillText.mock.calls.length;
  frame(3740);
  expect(context.fillText).toHaveBeenCalledTimes(symbols);
});

it('工作时使用方向帧和审视精灵，边缘探头期间抑制桌面、粒子与工作遮罩', async () => {
  const { frame } = browser();
  const { target, context } = workCanvas();
  const lookDirections = Array.from({ length: 16 }, (_, i) => ({ x: 30 + i * 10, y: 0, width: 10, height: 10 }));
  const onDraw = vi.fn();
  const onPose = vi.fn();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, viewport: workViewport, onDraw, onPose });
  await renderer.mount(target, { ...workManifest, lookDirections });
  renderer.setVisible(true, 0);
  renderer.setState('running', 0);
  frame(180);
  expect(onDraw).toHaveBeenLastCalledWith(180, 'running', expect.objectContaining({ rect: lookDirections[11] }));
  frame(500);
  expect(onDraw.mock.lastCall?.[2].rect).toBe(lookDirections[12]);
  frame(6000);
  expect(onDraw.mock.lastCall?.[2].rect).toBe(workManifest.animations.review.frames[0].rect);
  frame(7180);
  frame(7320);
  expect(context.fillText).toHaveBeenCalledWith(expect.stringMatching(/^(<\/>|\{\}|01)$/), 0, 0);
  const glows = context.createRadialGradient.mock.calls.length;
  const symbols = context.fillText.mock.calls.length;

  renderer.setEdgePeek({ side: 'left', dragging: true }, 7340);
  frame(7580);
  expect(onDraw.mock.lastCall?.[2].rect).toBe(workManifest.animations.running.frames[0].rect);
  expect(onPose.mock.lastCall?.[0].runs).toEqual([[212, 0, 1]]);
  expect(context.createRadialGradient).toHaveBeenCalledTimes(glows);
  expect(context.fillText).toHaveBeenCalledTimes(symbols);

  renderer.setEdgePeek({ side: null, dragging: false }, 7600);
  frame(7670);
  expect(context.createRadialGradient).toHaveBeenCalledTimes(glows);
  frame(7890);
  expect(onDraw.mock.lastCall?.[2].rect).toBe(lookDirections[11]);
  frame(7930);
  expect(context.createRadialGradient.mock.calls.length).toBeGreaterThan(glows);
  expect(context.fillText).toHaveBeenCalledTimes(symbols);
  expect(onPose.mock.lastCall?.[0].runs).toContainEqual([426, 220, 221]);
});

it('隐藏、切换宠物和销毁清理工作层，显示后重新入场', async () => {
  const { frame, callbacks } = browser();
  const { target, context } = workCanvas();
  const renderer = new PetRenderer({ resolveAtlasUrl: (atlas) => atlas.path, viewport: workViewport });
  await renderer.mount(target, workManifest);
  renderer.setVisible(true, 0);
  renderer.setState('running', 0);
  frame(3640);
  expect(context.fillText).toHaveBeenCalled();
  const symbols = context.fillText.mock.calls.length;
  const initialGlows = context.createRadialGradient.mock.calls.length;
  const clears = context.clearRect.mock.calls.length;
  renderer.setVisible(false, 3650);
  expect(context.clearRect).toHaveBeenCalledTimes(clears + 1);
  expect(callbacks.size).toBe(0);
  renderer.setVisible(true, 4000);
  frame(4000);
  expect(context.createRadialGradient).toHaveBeenCalledTimes(initialGlows);
  frame(4050);
  const resumedGlows = context.createRadialGradient.mock.calls.length;
  expect(resumedGlows).toBeGreaterThan(initialGlows);
  expect(context.fillText).toHaveBeenCalledTimes(symbols);

  const beforeMount = context.clearRect.mock.calls.length;
  await renderer.mount(target, { ...manifest, id: 'replacement' });
  expect(context.clearRect).toHaveBeenCalledTimes(beforeMount + 1);
  frame(4100);
  expect(context.createRadialGradient).toHaveBeenCalledTimes(resumedGlows);
  frame(4150);
  expect(context.createRadialGradient.mock.calls.length).toBeGreaterThan(resumedGlows);
  expect(context.fillText).toHaveBeenCalledTimes(symbols);
  const beforeDispose = context.clearRect.mock.calls.length;
  renderer.dispose();
  expect(context.clearRect).toHaveBeenCalledTimes(beforeDispose + 1);
  expect(callbacks.size).toBe(0);
});

it('静态帧保留 running 首帧，不绘制工作场景或切换工作遮罩', async () => {
  const { frame, callbacks } = browser();
  const { target, context } = workCanvas();
  const onDraw = vi.fn();
  const onPose = vi.fn();
  const renderer = new PetRenderer({
    resolveAtlasUrl: (atlas) => atlas.path, viewport: workViewport, onPose, onDraw, staticFrame: true,
  });
  await renderer.mount(target, workManifest);
  renderer.setState('running', 0);
  renderer.setVisible(true, 0);
  frame(7200);
  const rect = workManifest.animations.running.frames[0].rect;
  expect(onDraw).toHaveBeenCalledExactlyOnceWith(7200, 'running', { rect, frameIndex: 0, finished: false });
  expect(onPose).toHaveBeenCalledExactlyOnceWith({ width: 240, height: 440, runs: [[270, 40, 41]] }, rect);
  expect(context.createRadialGradient).not.toHaveBeenCalled();
  expect(context.fillText).not.toHaveBeenCalled();
  expect(callbacks.size).toBe(0);
});

it('拖拽提起时按投影、后层虚拟手、顶部支点摆动精灵、前层虚拟手顺序绘制，并缓存手部包络遮罩与抑制工位', async () => {
  const { frame } = browser();
  const { target, context } = workCanvas();
  const shadow = vi.spyOn(dragLiftDrawing, 'drawDragGroundShadow');
  const handBack = vi.spyOn(dragLiftDrawing, 'drawDragHandBack');
  const handFront = vi.spyOn(dragLiftDrawing, 'drawDragHandFront');
  const workBackdrop = vi.spyOn(workSceneDrawing, 'drawWorkBackdrop');
  const onPose = vi.fn();
  const onDraw = vi.fn();
  const dragManifest: PetManifest = {
    ...workManifest,
    animations: {
      ...workManifest.animations,
      waving: {
        frames: [
          { rect: { x: 0, y: 20, width: 10, height: 10 }, durationMs: 140 },
          { rect: { x: 10, y: 20, width: 10, height: 10 }, durationMs: 140 },
          { rect: { x: 20, y: 20, width: 10, height: 10 }, durationMs: 140 },
        ],
      },
      jumping: {
        frames: [
          { rect: { x: 0, y: 10, width: 10, height: 10 }, durationMs: 140 },
          { rect: { x: 10, y: 10, width: 10, height: 10 }, durationMs: 140 },
          { rect: { x: 20, y: 10, width: 10, height: 10 }, durationMs: 140 },
          { rect: { x: 30, y: 10, width: 10, height: 10 }, durationMs: 140 },
        ],
      },
    },
  };
  const renderer = new PetRenderer({
    resolveAtlasUrl: (atlas) => atlas.path, viewport: workViewport, onPose, onDraw,
  });
  await renderer.mount(target, dragManifest);
  renderer.setVisible(true, 0);
  renderer.setIdleChoreographyEnabled(false, 0);
  frame(0);
  const originalMask = onPose.mock.lastCall![0];
  expect(context.getImageData).toHaveBeenCalledTimes(1);

  // 工作态中被抓起时：工位暂停，切换至虚拟手提起模式
  renderer.setState('running', 20);
  frame(240);
  const workCallsBeforeDrag = workBackdrop.mock.calls.length;
  expect(workCallsBeforeDrag).toBeGreaterThan(0);

  renderer.setEdgePeek({ side: null, dragging: true }, 260);
  renderer.handleDragMove({ dx: 40, dy: -6 }, 280);
  frame(320);

  // 绘制顺序：投影 < 后层手 < 顶部支点精灵 < 前层手，且未绘制工位后景
  expect(workBackdrop).toHaveBeenCalledTimes(workCallsBeforeDrag);
  const spriteDrawOrder = context.drawImage.mock.invocationCallOrder.slice(-1)[0]!;
  expect(shadow.mock.invocationCallOrder.slice(-1)[0]!).toBeLessThan(handBack.mock.invocationCallOrder.slice(-1)[0]!);
  expect(handBack.mock.invocationCallOrder.slice(-1)[0]!).toBeLessThan(spriteDrawOrder);
  expect(handFront.mock.invocationCallOrder.slice(-1)[0]!).toBeGreaterThan(spriteDrawOrder);

  // 精灵应使用脑后偏右上支点绘制，且播放 waving 挥手挣扎帧
  const lastDraw = context.drawImage.mock.lastCall!;
  expect(lastDraw[5]).toBeCloseTo(-160 * dragLiftDrawing.DRAG_PINCH_PIVOT_X, 4);
  expect(lastDraw[6]).toBeCloseTo(-160 * dragLiftDrawing.DRAG_PINCH_PIVOT_Y, 4);
  expect(onDraw.mock.lastCall?.[2].rect).toEqual(dragManifest.animations.waving.frames[1].rect);

  // 拖拽遮罩覆盖头顶手部区域，且持续拖拽换帧时不重复读回 getImageData
  const maskReads = context.getImageData.mock.calls.length;
  const lastMaskCall = context.getImageData.mock.lastCall!;
  expect(lastMaskCall[1]).toBeLessThan(210);
  frame(460);
  frame(640);
  expect(context.getImageData).toHaveBeenCalledTimes(maskReads);

  // 拖至屏幕边缘时切回边缘探头预览，不再绘制虚拟手
  const frontCallsBeforeEdge = handFront.mock.calls.length;
  renderer.setEdgePeek({ side: 'left', dragging: true }, 660);
  frame(720);
  expect(handFront).toHaveBeenCalledTimes(frontCallsBeforeEdge);

  // 回到空闲态并松手结束过渡后，恢复原始普通遮罩
  renderer.setState('idle', 740);
  renderer.setEdgePeek({ side: null, dragging: false }, 740);
  frame(1050);
  expect(onPose.mock.lastCall?.[0]).toBe(originalMask);
});
