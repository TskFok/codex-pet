import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { builtinPets } from '../../assets/builtin-pets';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

const manifest = builtinPets.get('deep-3d')!.manifest;
const dt = 1 / 60;

beforeAll(() => mockVrmAssetFetch());
afterAll(() => vi.unstubAllGlobals());

it('真实 deepseek 裙摆在静止时不偏折，切换动作时不突然甩动', async () => {
  const asset = await loadVrmAsset(manifest, 'model:deep-3d');
  const scene = new THREE.Scene();
  scene.add(asset.root);
  const animator = new VrmAnimator(asset, manifest, scene);

  try {
    const skirt = [...asset.vrm.springBoneManager!.joints]
      .filter(({ bone }) => bone.name.startsWith('skirt_'))
      .map(({ bone }) => ({ bone, rest: bone.quaternion.clone(), last: bone.quaternion.clone() }));
    expect(skirt).toHaveLength(16);

    for (let frame = 0; frame < 60; frame++) {
      asset.vrm.update(dt);
      for (const { bone, rest } of skirt) {
        expect(THREE.MathUtils.radToDeg(rest.angleTo(bone.quaternion)), bone.name).toBeLessThan(5);
      }
    }

    for (const clipId of ['idle', 'running', 'sit-enter', 'sit-idle', 'work-typing', 'work-exit', 'idle'] as const) {
      for (let frame = 0; frame < 90; frame++) {
        animator.update(dt, { clipId });
        for (const { bone, rest, last } of skirt) {
          const angle = THREE.MathUtils.radToDeg(rest.angleTo(bone.quaternion));
          const step = THREE.MathUtils.radToDeg(last.angleTo(bone.quaternion));
          expect(angle, `${clipId} ${bone.name}`).toBeLessThan(15);
          expect(step, `${clipId} ${bone.name}`).toBeLessThan(8);
          last.copy(bone.quaternion);
        }
      }
    }
    // 拖拽方向反转时裙摆仍会响应惯性。
    for (let frame = 0; frame < 60; frame++) animator.update(dt, { clipId: 'drag-dangle', inertiaX: 1 });
    const dragPose = skirt.map(({ bone }) => bone.quaternion.clone());
    for (let frame = 0; frame < 60; frame++) animator.update(dt, { clipId: 'drag-dangle', inertiaX: -1 });
    const swing = Math.max(...skirt.map(({ bone }, i) => THREE.MathUtils.radToDeg(dragPose[i].angleTo(bone.quaternion))));
    expect(swing).toBeGreaterThan(0.1);
    expect(swing).toBeLessThan(15);
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
}, 30_000);
