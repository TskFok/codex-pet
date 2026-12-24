import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SHARED_VRMA_CLIPS } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import { loadVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

beforeAll(() => mockVrmAssetFetch());
afterAll(() => {
  vi.unstubAllGlobals();
});

it.each([...builtinPets.keys()])('%s 走路时着地脚匀速后移，双脚交替踩地', async (petId) => {
  const { manifest } = builtinPets.get(petId)!;
  const asset = await loadVrmAsset(manifest, `model:${petId}`);
  try {
    const strides = asset.strides!;
    expect(strides['walking-left']).toBeCloseTo(strides['walking-right']!, 1);
    expect(strides['running-left']).toBeCloseTo(strides['running-right']!, 1);
    expect(strides['running-right']).toBeGreaterThan(strides['walking-right']!);

    // 测量步幅后应恢复静止姿态，不影响后续标定。
    const hips = asset.vrm.humanoid.getNormalizedBoneNode('hips')!;
    expect(hips.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0);

    const clip = asset.clips.get('walking-right')!;
    expect(clip.duration).toBeCloseTo(SHARED_VRMA_CLIPS['walking-right'].durationMs / 1000);
    const mixer = new THREE.AnimationMixer(asset.vrm.scene);
    mixer.clipAction(clip).play();
    const feet = (['leftFoot', 'rightFoot'] as const).map((name) =>
      asset.vrm.humanoid.getNormalizedBoneNode(name)!,
    );
    const steps = 48;
    const x = Array.from({ length: steps }, (_, i) => {
      mixer.setTime((clip.duration * i) / steps);
      return feet.map((foot) => foot.getWorldPosition(new THREE.Vector3()).x);
    });
    // 朝右走：着地脚相对身体向左移动。
    const retreating = feet.map(
      (_, foot) => x.filter((now, i) => x[(i + 1) % steps]![foot]! < now[foot]!).length,
    );
    for (const count of retreating) {
      expect(count / steps).toBeGreaterThan(0.5);
      expect(count / steps).toBeLessThan(0.72);
    }
    expect(
      x.every((now, i) => feet.some((_, foot) => x[(i + 1) % steps]![foot]! < now[foot]!)),
    ).toBe(true);
    mixer.stopAllAction();
  } finally {
    asset.dispose();
  }
});
