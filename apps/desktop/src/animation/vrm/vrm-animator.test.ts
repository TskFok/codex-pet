import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { expect, it, vi } from 'vitest';
import type { VrmClipId } from '../../assets/animations';
import type { PetManifest } from '../../types';
import { VrmAnimator } from './vrm-animator';
import type { LoadedVrmAsset } from './vrm-loader';

const manifest: PetManifest = {
  version: 2,
  id: 'test-pet',
  name: '测试桌宠',
  model: {
    path: 'model.vrm',
    scale: 1.06,
    yOffset: 0,
    cameraFov: 26,
    cameraDistance: 2.45,
    cameraTargetY: 0.5,
  },
};

function createStubAsset() {
  const root = new THREE.Group();
  const vrmScene = new THREE.Group();
  const head = new THREE.Object3D();
  head.name = 'Normalized_Head';
  head.position.set(0, 0.72, 0);
  vrmScene.add(head);
  root.add(vrmScene);

  // 构造常量头部关键帧（模拟躲藏静止段或 LoopOnce 钳位后 Three.js 跳过覆写）
  const baseQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.16, -0.17, 'XYZ'));
  const constantHeadTrack = new THREE.QuaternionKeyframeTrack(
    'Normalized_Head.quaternion',
    [0, 0.5, 1.0],
    [
      baseQuat.x,
      baseQuat.y,
      baseQuat.z,
      baseQuat.w,
      baseQuat.x,
      baseQuat.y,
      baseQuat.z,
      baseQuat.w,
      baseQuat.x,
      baseQuat.y,
      baseQuat.z,
      baseQuat.w,
    ],
  );

  const clips = new Map<VrmClipId, THREE.AnimationClip>([
    ['edge-hide-left', new THREE.AnimationClip('edge-hide-left', 1.0, [constantHeadTrack.clone()])],
    [
      'edge-recoil-left',
      new THREE.AnimationClip('edge-recoil-left', 0.38, [constantHeadTrack.clone()]),
    ],
  ]);

  const vrm = {
    scene: vrmScene,
    humanoid: {
      getNormalizedBoneNode: (name: string) => (name === 'head' ? head : null),
      getRawBoneNode: () => null,
      update: vi.fn(),
    },
    expressionManager: null,
    lookAt: null,
    springBoneManager: null,
    update: vi.fn(),
  } as unknown as VRM;

  const asset: LoadedVrmAsset = {
    vrm,
    root,
    clips,
    normalizedHeight: 1.06,
    dispose: vi.fn(),
  };

  return { asset, head, baseQuat };
}

it.each([
  ['deep-3d', 'deep-dance'],
  ['mio-3d', 'mio-zephyr-dance'],
] as const)('%s 的专属动作在丢帧后仍跟随编排进度', (id, clipId) => {
  const scene = new THREE.Scene();
  const { asset, head } = createStubAsset();
  const track = new THREE.VectorKeyframeTrack(
    'Normalized_Head.position',
    [0, 4.8],
    [0, 0.7, 0, 0, 0.9, 0],
  );
  asset.clips.set(clipId, new THREE.AnimationClip(clipId, 4.8, [track]));
  scene.add(asset.root);
  const animator = new VrmAnimator(asset, { ...manifest, id }, scene);
  try {
    animator.update(1 / 60, { clipId, clipProgress: 0 });
    expect(head.position.y).toBeCloseTo(0.7);
    animator.update(0.65, { clipId, clipProgress: 0.75 });
    expect(head.position.y).toBeCloseTo(0.85);
    animator.update(1 / 60, { clipId, clipProgress: 1 });
    expect(head.position.y).toBeCloseTo(0.9);
    animator.update(1 / 60, { clipId, clipProgress: 0 }, true);
    expect(head.position.y).toBeCloseTo(0.7);
  } finally {
    animator.dispose(scene);
  }
});

it('Mio 的专属动作加强猫耳与短发横向惯性，裙摆沿用通用惯性', () => {
  const { asset } = createStubAsset();
  const scene = new THREE.Scene();
  const joints = ['ear_L_01', 'ear_R_01', 'hair_L_01', 'skirt_F_01'].map((name) => ({
    bone: { name },
    settings: { gravityDir: new THREE.Vector3(0, -1, 0), gravityPower: 0.01 },
  }));
  Object.defineProperty(asset.vrm, 'springBoneManager', {
    value: { joints, reset: vi.fn(), update: vi.fn() },
  });
  const animator = new VrmAnimator(asset, { ...manifest, id: 'mio-3d' }, scene);
  const observed: number[][] = [];
  vi.mocked(asset.vrm.update).mockImplementation(() => {
    observed.push(joints.map(({ settings }) => settings.gravityPower * settings.gravityDir.x));
  });
  try {
    animator.update(1 / 60, { clipId: 'mio-ear-twitch', inertiaX: 0.6 });
    animator.update(1 / 60, { clipId: 'mio-ear-twitch', inertiaX: -0.6 });
    animator.update(1 / 60, { clipId: 'idle', inertiaX: 0.6 });
    animator.update(1 / 60, { clipId: 'idle' });
    [-0.042, -0.042, -0.024].forEach((value, i) => expect(observed[0]![i]).toBeCloseTo(value));
    expect(observed[1]).toEqual(observed[0]!.map((x) => -x));
    expect(observed[2]).toEqual(Array(4).fill(observed[0]![3]));
    expect(observed[3]).toEqual([0, 0, 0, 0]);
    expect(joints.every(({ settings }) => settings.gravityPower === 0.01)).toBe(true);
  } finally {
    animator.dispose(scene);
  }
});

it('Mio 吹笛中段轻闭双眼，收势前恢复角色表情', () => {
  const { asset } = createStubAsset();
  const setValue = vi.fn();
  const expressionManager = {
    getExpression: (name: string) =>
      name === 'blink' || name === 'relaxed' ? { isBinary: true } : undefined,
    setValue,
  };
  Object.defineProperty(asset.vrm, 'expressionManager', { value: expressionManager });
  const scene = new THREE.Scene();
  const animator = new VrmAnimator(
    asset,
    { ...manifest, id: 'mio-3d', expressionMap: { shy: 'relaxed' } },
    scene,
  );
  try {
    animator.update(1 / 60, {
      clipId: 'mio-flute-serenade',
      clipProgress: 0.27,
      expression: 'shy',
    });
    expect(setValue).toHaveBeenCalledWith('relaxed', 1);
    setValue.mockClear();
    animator.update(1 / 60, {
      clipId: 'mio-flute-serenade',
      clipProgress: 0.43,
      expression: 'shy',
    });
    expect(setValue).toHaveBeenCalledWith('relaxed', 0);
    expect(setValue).toHaveBeenLastCalledWith('blink', 1);
    setValue.mockClear();
    animator.update(1 / 60, {
      clipId: 'mio-flute-serenade',
      clipProgress: 0.54,
      expression: 'shy',
    });
    expect(setValue).toHaveBeenCalledWith('relaxed', 1);
    expect(setValue).toHaveBeenLastCalledWith('blink', 0);
  } finally {
    animator.dispose(scene);
  }
});

it('关键帧静止与 LoopOnce 钳位期间叠加视线追踪不会导致头部无限累加旋转', () => {
  const scene = new THREE.Scene();
  const { asset, head, baseQuat } = createStubAsset();
  scene.add(asset.root);
  const animator = new VrmAnimator(asset, manifest, scene);

  // 连续 120 帧播放常量头部关键帧（edge-hide-left）+ 开启视线追踪
  for (let i = 0; i < 120; i++) {
    animator.update(1 / 30, {
      clipId: 'edge-hide-left',
      lookActive: true,
      lookX: 0.7,
      lookY: 0.1,
    });
  }

  // 头部最终四元数应严格等于 baseQuat * lookOffset，与 baseQuat 夹角远小于 25°
  const angleAfterHide =
    (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
  expect(angleAfterHide).toBeGreaterThan(5);
  expect(angleAfterHide).toBeLessThan(20);

  // 切到一次性钳位动作（edge-recoil-left）并播完后继续运行 90 帧，同样不得产生旋转漂移
  for (let i = 0; i < 90; i++) {
    animator.update(1 / 30, {
      clipId: 'edge-recoil-left',
      lookActive: true,
      lookX: -0.8,
      lookY: 0.2,
    });
  }
  const angleAfterRecoil =
    (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
  expect(angleAfterRecoil).toBeGreaterThan(5);
  expect(angleAfterRecoil).toBeLessThan(22);

  // 关闭视线追踪并收敛后，头部平滑回到动画基础姿态
  for (let i = 0; i < 90; i++) {
    animator.update(1 / 30, {
      clipId: 'edge-hide-left',
      lookActive: false,
    });
  }
  const residualAngle =
    (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
  expect(residualAngle).toBeLessThan(0.5);

  animator.dispose(scene);
});

it('expressionPoses 仅在自由站立动作叠加捧腹大笑，不干扰边缘动作且关闭后无漂移', () => {
  const scene = new THREE.Scene();
  const { asset, head, baseQuat } = createStubAsset();
  const idleTrack = asset.clips.get('edge-hide-left')!.tracks[0]!.clone();
  asset.clips.set('idle', new THREE.AnimationClip('idle', 1.0, [idleTrack]));
  scene.add(asset.root);
  const laughManifest: PetManifest = {
    ...manifest,
    expressionPoses: { surprised: 'belly-laugh' },
  };
  const animator = new VrmAnimator(asset, laughManifest, scene);
  try {
    // 受约束动作（edge-hide-left）下触发 surprised 不应叠加捧腹大笑头部后仰
    for (let i = 0; i < 30; i++) {
      animator.update(1 / 30, { clipId: 'edge-hide-left', expression: 'surprised' });
    }
    const edgeAngle =
      (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
    expect(edgeAngle).toBeLessThan(0.5);

    // 自由站立动作（idle）下触发 surprised 时产生明显后仰颤笑且不漂移累积
    for (let i = 0; i < 60; i++) {
      animator.update(1 / 30, { clipId: 'idle', expression: 'surprised' });
    }
    const laughAngle =
      (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
    expect(laughAngle).toBeGreaterThan(3);
    expect(laughAngle).toBeLessThan(15);

    // 退出 surprised 后平滑复位到基础姿态
    for (let i = 0; i < 60; i++) {
      animator.update(1 / 30, { clipId: 'idle' });
    }
    const resetAngle =
      (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
    expect(resetAngle).toBeLessThan(0.5);
  } finally {
    animator.dispose(scene);
  }
});

it('清单未覆盖时将失落表情映射到 VRM 的 sad 预设', () => {
  const scene = new THREE.Scene();
  const { asset } = createStubAsset();
  const setValue = vi.fn();
  Object.assign(asset.vrm, {
    expressionManager: { getExpression: (name: string) => (name === 'sad' ? {} : null), setValue },
  });
  const animator = new VrmAnimator(asset, manifest, scene);
  animator.update(1 / 30, { clipId: 'edge-hide-left', expression: 'sad' });
  expect(setValue.mock.calls.some(([name, weight]) => name === 'sad' && weight > 0)).toBe(true);
  animator.dispose(scene);
});
