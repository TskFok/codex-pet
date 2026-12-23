import * as THREE from 'three';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { VrmClipId } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import { VrmAnimator, type VrmPoseCommand } from './vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

const manifest = builtinPets.get('deep-3d')!.manifest;
const chain = ['tail_01', 'tail_02', 'tail_03', 'tail_04', 'tail_05', 'tail_06'] as const;
const flukes = ['tail_fluke_L_01', 'tail_fluke_L_02', 'tail_fluke_R_01', 'tail_fluke_R_02'];

// 逐帧模拟真实模型较耗 CPU，全量测试并行时默认的 5 秒不够。
vi.setConfig({ testTimeout: 30_000 });

let asset: LoadedVrmAsset;
let scene: THREE.Scene;
let bones: THREE.Object3D[];
let rest: THREE.Quaternion[];

const bone = (name: string) => {
  const found = asset.vrm.scene.getObjectByName(name);
  if (!found) throw new Error(`模型缺少骨骼 ${name}`);
  return found;
};

beforeAll(async () => {
  mockVrmAssetFetch();
  asset = await loadVrmAsset(manifest, 'model:deep-3d');
  scene = new THREE.Scene();
  scene.add(asset.root);
  bones = [...chain, ...flukes].map(bone);
  rest = bones.map(({ quaternion }) => quaternion.clone());
}, 30_000);

beforeEach(() => {
  asset.vrm.humanoid.resetNormalizedPose();
  asset.vrm.humanoid.update();
  asset.root.updateMatrixWorld(true);
  asset.vrm.springBoneManager!.reset();
});

afterAll(() => {
  asset.dispose();
  vi.unstubAllGlobals();
});

type Drive = (seconds: number) => Omit<VrmPoseCommand, 'clipId'>;

/** 预热后采样各尾骨的局部旋转，以及尾尖相对髋部的横向位置。 */
function record(clipId: VrmClipId, seconds: number, fps = 60, drive: Drive = () => ({})) {
  const animator = new VrmAnimator(asset, manifest, scene);
  const hips = asset.vrm.humanoid.getNormalizedBoneNode('hips')!;
  const tip = bone('tail_06_tip');
  const poses: THREE.Quaternion[][] = bones.map(() => []);
  const tipX: number[] = [];
  try {
    for (let frame = -2 * fps; frame < seconds * fps; frame++) {
      animator.update(1 / fps, { clipId, ...(frame < 0 ? {} : drive(frame / fps)) });
      if (frame < 0) continue;
      asset.root.updateMatrixWorld(true);
      bones.forEach(({ quaternion }, i) => poses[i]!.push(quaternion.clone()));
      tipX.push(hips.worldToLocal(tip.getWorldPosition(new THREE.Vector3())).x);
    }
  } finally {
    animator.dispose(scene);
  }
  return { poses, tipX };
}

/** 每根骨骼在采样期间出现过的最大相互转角（度）。 */
function ranges(poses: THREE.Quaternion[][], stride = 4): number[] {
  return poses.map((samples) => {
    let max = 0;
    for (let i = 0; i < samples.length; i += stride)
      for (let j = i + stride; j < samples.length; j += stride)
        max = Math.max(max, samples[i]!.angleTo(samples[j]!));
    return THREE.MathUtils.radToDeg(max);
  });
}

const spread = (values: number[]) => Math.max(...values) - Math.min(...values);

it('鲸尾主干分为六节，没有独占大半条尾巴的长骨，左右尾鳍挂在尾柄末节', () => {
  const lengths = [...chain.slice(1), 'tail_06_tip'].map((name) => bone(name).position.length());
  const total = lengths.reduce((sum, length) => sum + length, 0);
  for (const [i, length] of lengths.entries()) expect(length / total, chain[i]).toBeLessThan(0.25);
  for (const side of ['L', 'R']) expect(bone(`tail_fluke_${side}_01`).parent?.name).toBe('tail_04');

  const joints = [...asset.vrm.springBoneManager!.joints].map((joint) => joint.bone.name);
  expect(joints).toEqual(expect.arrayContaining([...chain.slice(1), ...flukes]));
});

it.each([
  ['idle', 5, 40],
  ['sit-idle', 4, 40],
  ['sit-doze', 2.5, 40],
  ['work-typing', 4, 40],
  ['running', 5, 60],
] as const)('%s 时每节鲸尾都在柔和摆动', (clipId, min, max) => {
  const result = ranges(record(clipId, clipId === 'running' ? 2 : 6).poses);
  // 尾根埋在裙摆下，幅度较小。
  expect(result[0], 'tail_01').toBeGreaterThan(1.5);
  expect(result[0], 'tail_01').toBeLessThan(6);
  for (let i = 1; i < result.length; i++) {
    expect(result[i], bones[i]!.name).toBeGreaterThan(min * 0.7);
    expect(result[i], bones[i]!.name).toBeLessThan(max);
  }
  expect(Math.max(...result.slice(1))).toBeGreaterThan(min * 1.5);
});

it('跑步比待机摆得更快', () => {
  const crossings = (clipId: VrmClipId) => {
    const { tipX } = record(clipId, 7);
    const middle = (Math.max(...tipX) + Math.min(...tipX)) / 2;
    return tipX.filter((x, i) => i > 0 && x > middle !== tipX[i - 1]! > middle).length;
  };
  const idle = crossings('idle');
  expect(idle).toBeGreaterThanOrEqual(3);
  expect(crossings('running')).toBeGreaterThan(idle * 2);
});

it('摆动从尾根向尾尖逐节滞后', () => {
  const fps = 60;
  const { poses } = record('idle', 3.5, fps);
  // 相对初始姿态的旋转在髋部横向上的分量，峰值时刻即该节摆到一侧尽头的时刻。
  const peakAt = (i: number) => {
    const inverse = rest[i]!.clone().invert();
    const signal = poses[i]!.map((pose) => {
      const delta = inverse.clone().multiply(pose);
      return 2 * Math.asin(THREE.MathUtils.clamp(delta.z * Math.sign(delta.w || 1), -1, 1));
    });
    return signal.indexOf(Math.max(...signal)) / fps;
  };
  const period = 1 / 0.32;
  const lag = (peakAt(4) - peakAt(1) + period) % period;
  expect(lag).toBeGreaterThan(0.1);
  expect(lag).toBeLessThan(period / 2);
});

it('摆幅不随帧率变化', () => {
  for (const clipId of ['idle', 'running'] as const) {
    const at60 = record(clipId, 4, 60);
    const at30 = record(clipId, 4, 30);
    expect(spread(at30.tipX) / spread(at60.tipX), clipId).toBeCloseTo(1, 1);
  }
});

it('切换动作时鲸尾不突跳', () => {
  const animator = new VrmAnimator(asset, manifest, scene);
  const last = bones.map(({ quaternion }) => quaternion.clone());
  const clips = [
    'idle',
    'running',
    'idle',
    'work-typing',
    'work-sprint',
    'sit-doze',
    'deep-tail-boogie',
    'idle',
    'drag-dangle',
    'idle',
  ] as const;
  try {
    for (const clipId of clips) {
      for (let frame = 0; frame < 75; frame++) {
        animator.update(1 / 60, { clipId });
        bones.forEach(({ quaternion, name }, i) => {
          const step = THREE.MathUtils.radToDeg(last[i]!.angleTo(quaternion));
          expect(step, `${clipId} 帧 ${frame} ${name}`).toBeLessThan(4);
          last[i]!.copy(quaternion);
        });
      }
    }
  } finally {
    animator.dispose(scene);
  }
});

it('拖拽时鲸尾明显甩向移动的反方向', () => {
  const settled = (inertiaX: number) =>
    record('drag-dangle', 3, 60, () => ({ inertiaX })).tipX.slice(60);
  const mean = (values: number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;
  const right = mean(settled(2));
  const left = mean(settled(-2));
  expect(right).toBeLessThan(-0.1);
  expect(left).toBeGreaterThan(0.1);
});

it('专属舞步自带尾部节奏，不叠加日常摆动', () => {
  const { poses } = record('deep-tail-boogie', 2, 60, () => ({ clipProgress: 0.5 }));
  for (const [i, range] of ranges(poses).entries()) expect(range, bones[i]!.name).toBeLessThan(0.5);
});

it('销毁后还原尾根姿态与弹簧重力', () => {
  const powers = [...asset.vrm.springBoneManager!.joints].map((j) => j.settings.gravityPower);
  record('idle', 1);
  expect(bone('tail_01').quaternion.toArray()).toEqual(rest[0]!.toArray());
  expect([...asset.vrm.springBoneManager!.joints].map((j) => j.settings.gravityPower)).toEqual(
    powers,
  );
});
