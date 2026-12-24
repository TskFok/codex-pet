import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { builtinPets } from '../../assets/builtin-pets';
import { DRAG_FACING_YAW } from '../drag-lift';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

vi.setConfig({ testTimeout: 30_000 });

beforeAll(() => mockVrmAssetFetch());
afterAll(() => {
  vi.unstubAllGlobals();
});

it.each([...builtinPets.keys()])('%s 被提起时以腰部为支点，上身与双腿垂在两侧', async (petId) => {
  const { manifest } = builtinPets.get(petId)!;
  const asset = await loadVrmAsset(manifest, `model:${petId}`);
  const scene = new THREE.Scene();
  scene.add(asset.root);
  const animator = new VrmAnimator(asset, manifest, scene);
  const at = (name: Parameters<typeof asset.vrm.humanoid.getNormalizedBoneNode>[0]) =>
    asset.vrm.humanoid.getNormalizedBoneNode(name)!.getWorldPosition(new THREE.Vector3());
  try {
    let grip: THREE.Vector3 | undefined;
    for (let frame = 0; frame < 60; frame++) {
      animator.update(frame ? 1 / 60 : 0, {
        clipId: 'drag-dangle',
        position: { x: 0.1, y: 0.4, z: 0 },
        rotation: { x: 0, y: DRAG_FACING_YAW, z: 0 },
        waistPivotAngle: 0.3 * Math.sin(frame / 5),
        scaleX: 0.97,
        scaleY: 1.05,
      });
      asset.root.updateMatrixWorld(true);
      // 摆动与拉伸时，腰部始终停在抓取点上。
      const waist = at('hips');
      expect(waist.y - animator.waistPivot.y, `帧 ${frame} 提起高度`).toBeCloseTo(0.4, 2);
      grip ??= waist;
      expect(waist.distanceTo(grip), `帧 ${frame} 腰部偏移`).toBeLessThan(0.001);
    }

    animator.update(0, {
      clipId: 'drag-dangle',
      rotation: { x: 0, y: DRAG_FACING_YAW, z: 0 },
      waistPivotAngle: 0,
    });
    asset.root.updateMatrixWorld(true);
    const hips = at('hips');
    // 上身折向屏幕左侧，双手与双脚都低于腰部。
    expect(at('head').x).toBeLessThan(hips.x - 0.05);
    for (const name of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'] as const)
      expect(at(name).y, name).toBeLessThan(hips.y);
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
});

it('被晃晕时脑袋打转、四肢放慢，缓过来后姿态完全复原', async () => {
  const petId = 'chatgpt-dragon-3d';
  const { manifest } = builtinPets.get(petId)!;
  const asset = await loadVrmAsset(manifest, `model:${petId}`);
  const scene = new THREE.Scene();
  scene.add(asset.root);
  const dizzied = new VrmAnimator(asset, manifest, scene);
  const head = asset.vrm.humanoid.getNormalizedBoneNode('head')!;
  const update = (dizzy: boolean) =>
    dizzied.update(1 / 60, { clipId: 'drag-dangle', clipProgress: 0.25, dizzy });
  try {
    for (let i = 0; i < 30; i++) update(false);
    const rest = head.quaternion.clone();
    const angles: number[] = [];
    const rolls: number[] = [];
    for (let i = 0; i < 180; i++) {
      update(true);
      angles.push(THREE.MathUtils.radToDeg(rest.angleTo(head.quaternion)));
      rolls.push(rest.clone().invert().multiply(head.quaternion).z);
    }
    // 持续打转时左右都会歪到，且幅度不会逐帧累积。
    expect(Math.max(...angles)).toBeLessThan(14);
    expect(Math.min(...angles.slice(60))).toBeGreaterThan(8);
    expect(Math.min(...rolls)).toBeLessThan(-0.05);
    expect(Math.max(...rolls)).toBeGreaterThan(0.05);

    for (let i = 0; i < 90; i++) update(false);
    expect(rest.angleTo(head.quaternion)).toBeLessThan(1e-3);
  } finally {
    dizzied.dispose(scene);
    asset.dispose();
  }
});
