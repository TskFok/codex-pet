import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { expect, it, vi } from 'vitest';
import type { VrmClipId } from '../../assets/animations';
import type { PetManifest } from '../../types';
import { VrmAnimator } from './vrm-animator';
import type { LoadedVrmAsset } from './vrm-loader';

const manifest: PetManifest = {
  version: 2,
  id: 'deepseek-whale-maid-3d',
  name: 'DeepSeek娘',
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
      baseQuat.x, baseQuat.y, baseQuat.z, baseQuat.w,
      baseQuat.x, baseQuat.y, baseQuat.z, baseQuat.w,
      baseQuat.x, baseQuat.y, baseQuat.z, baseQuat.w,
    ],
  );

  const clips = new Map<VrmClipId, THREE.AnimationClip>([
    ['edge-hide-left', new THREE.AnimationClip('edge-hide-left', 1.0, [constantHeadTrack.clone()])],
    ['edge-recoil-left', new THREE.AnimationClip('edge-recoil-left', 0.38, [constantHeadTrack.clone()])],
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
  const angleAfterHide = (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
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
  const angleAfterRecoil = (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
  expect(angleAfterRecoil).toBeGreaterThan(5);
  expect(angleAfterRecoil).toBeLessThan(22);

  // 关闭视线追踪并收敛后，头部平滑回到动画基础姿态
  for (let i = 0; i < 90; i++) {
    animator.update(1 / 30, {
      clipId: 'edge-hide-left',
      lookActive: false,
    });
  }
  const residualAngle = (2 * Math.acos(Math.min(1, Math.abs(head.quaternion.dot(baseQuat)))) * 180) / Math.PI;
  expect(residualAngle).toBeLessThan(0.5);

  animator.dispose(scene);
});
