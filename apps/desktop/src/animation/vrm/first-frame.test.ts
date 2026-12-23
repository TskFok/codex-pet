import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { VrmClipId } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

vi.setConfig({ testTimeout: 30_000 });

beforeAll(() => mockVrmAssetFetch());
afterAll(() => {
  vi.unstubAllGlobals();
});

/** 与渲染器一致：重新加载模型，首帧步长为 0，随后播放一秒。 */
async function playFirstSecond(
  petId: string,
  clipId: VrmClipId,
  onFrame: (asset: LoadedVrmAsset, frame: number) => void,
) {
  const { manifest } = builtinPets.get(petId)!;
  const asset = await loadVrmAsset(manifest, `model:${petId}`);
  const scene = new THREE.Scene();
  scene.add(asset.root);
  const animator = new VrmAnimator(asset, manifest, scene);
  try {
    for (let frame = 0; frame <= 60; frame++) {
      animator.update(frame ? 1 / 60 : 0, { clipId });
      asset.root.updateMatrixWorld(true);
      onFrame(asset, frame);
    }
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
}

it.each(['idle', 'sit-idle', 'work-typing', 'drag-dangle', 'sleep-curl'] as const)(
  '加载后首帧起鲸尾就在身后，不会翻到身前再甩回（%s）',
  async (clipId) => {
    // 被提起时尾巴会主动垂落：向后伸出的距离略短，移动也比其他动作稍快。
    const [maxZ, maxStep] = clipId === 'drag-dangle' ? [-0.85, 0.035] : [-1.3, 0.03];
    let previous: THREE.Vector3 | undefined;
    await playFirstSecond('deep-3d', clipId, ({ vrm }, frame) => {
      // 以髋部为参照：尾长约 1.3，身后为 -Z。
      const tip = vrm.scene.getObjectByName('tail_06_tip')!.getWorldPosition(new THREE.Vector3());
      vrm.scene.getObjectByName('hips')!.worldToLocal(tip);
      expect(tip.z, `帧 ${frame} 尾尖前后位置`).toBeLessThan(maxZ);
      if (previous) expect(tip.distanceTo(previous), `帧 ${frame} 尾尖位移`).toBeLessThan(maxStep);
      previous = tip;
    });
  },
);

it.each([
  ['chatgpt-dragon-3d', 'idle'],
  ['chatgpt-dragon-3d', 'work-typing'],
  ['nero-padoru-3d', 'idle'],
  ['nero-padoru-3d', 'work-typing'],
  ['dark-angel-3d', 'idle'],
  ['dark-angel-3d', 'work-typing'],
  ['mio-3d', 'idle'],
  ['mio-3d', 'sit-idle'],
  ['mio-3d', 'work-typing'],
] as const)('%s 以 %s 开场时弹簧骨骼没有甩动', async (petId, clipId) => {
  const previous = new Map<THREE.Object3D, THREE.Quaternion>();
  await playFirstSecond(petId, clipId, ({ vrm }, frame) => {
    for (const { bone } of vrm.springBoneManager!.joints) {
      const last = previous.get(bone);
      if (last) {
        const step = THREE.MathUtils.radToDeg(last.angleTo(bone.quaternion));
        expect(step, `帧 ${frame} ${bone.name}`).toBeLessThan(25);
      }
      previous.set(bone, bone.quaternion.clone());
    }
  });
});
