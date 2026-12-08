import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SHARED_VRMA_CLIPS } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import { IDLE_ACTIONS } from '../idle-actions';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

const manifest = builtinPets.get('deep-3d')!.manifest;
const actions = [
  'deep-dance', 'deep-bubble-blow', 'deep-think-eureka', 'deep-maid-curtsy', 'deep-tail-boogie',
] as const;
const baseline = process.env.VRMA_CLEARANCE_BASELINE;
const report = Boolean(baseline || process.env.VRMA_CLEARANCE_REPORT);
const cell = 0.012;
const regionWeight = 0.75;

const regions = ['L', 'R', 'L_upper', 'R_upper', 'head', 'hair', 'torso', 'skirt', 'legs', 'tail'] as const;
type Region = typeof regions[number];
const bits = new Map(regions.map((region, i) => [region, 1 << i]));
const pairs: [Region, Region][] = [
  ...(['L', 'R', 'L_upper', 'R_upper'] as const).flatMap((arm) =>
    (['head', 'hair', 'torso', 'skirt'] as const).map((body): [Region, Region] => [arm, body])),
  ['L', 'R'], ['L', 'R_upper'], ['L_upper', 'R'], ['L_upper', 'R_upper'],
  ['legs', 'skirt'], ['legs', 'tail'],
];

function regionOf(bone: string): Region | undefined {
  if (/^left(LowerArm|Hand)$/.test(bone)) return 'L';
  if (/^right(LowerArm|Hand)$/.test(bone)) return 'R';
  if (bone === 'leftUpperArm') return 'L_upper';
  if (bone === 'rightUpperArm') return 'R_upper';
  if (bone === 'head') return 'head';
  if (/^(hair|ahoge)_/.test(bone)) return 'hair';
  if (/^(hips|spine|chest|upperChest|neck)$/.test(bone)) return 'torso';
  if (bone.startsWith('skirt_')) return 'skirt';
  if (/^(left|right)(UpperLeg|LowerLeg|Foot|Toes)$/.test(bone)) return 'legs';
  if (bone.startsWith('tail_')) return 'tail';
}

function collectSurfaces(asset: LoadedVrmAsset) {
  const surfaces: SkinnedSurface[] = [];
  const coverage = new Map<Region, number>();
  asset.vrm.scene.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
    const surface = new SkinnedSurface(mesh);
    surface.regionCounts.forEach((count, i) => {
      const region = regions[i];
      coverage.set(region, (coverage.get(region) ?? 0) + count);
    });
    surfaces.push(surface);
  });
  for (const region of regions) expect(coverage.get(region), region).toBeGreaterThan(0);
  return surfaces;
}

const pairMasks = pairs.map(([a, b]) => bits.get(a)! | bits.get(b)!);
const pairNames = pairs.map(([a, b]) => `${a}:${b}`);

/** 缓存每根骨骼的蒙皮矩阵及稀疏形态差值，供整段 60 Hz 采样。 */
class SkinnedSurface {
  readonly regionCounts = new Uint32Array(regions.length);
  private readonly bindPositions: Float32Array;
  private readonly morphPositions: Float32Array;
  private readonly skinnedPositions: Float64Array;
  private readonly regions: Uint16Array;
  private readonly boneOffsets: Uint16Array;
  private readonly weights: Float32Array;
  private readonly matrices: Float64Array;
  private readonly surfaceSamples: { a: number; b: number; c: number; wb: number; wc: number; bit: number }[] = [];
  private readonly morphs: { index: number; offsets: Uint32Array; deltas: Float32Array }[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly toWorld = new THREE.Matrix4();

  constructor(private readonly mesh: THREE.SkinnedMesh) {
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    this.bindPositions = new Float32Array(position.count * 3);
    this.morphPositions = new Float32Array(this.bindPositions.length);
    this.skinnedPositions = new Float64Array(this.bindPositions.length);
    this.regions = new Uint16Array(position.count);
    this.boneOffsets = new Uint16Array(position.count * 4);
    this.weights = new Float32Array(this.boneOffsets.length);
    this.matrices = new Float64Array(mesh.skeleton.bones.length * 16);
    const zoneIndices = mesh.skeleton.bones.map((bone) => {
      const region = regionOf(bone.name);
      return region === undefined ? -1 : regions.indexOf(region);
    });
    const regionWeights = new Float32Array(position.count * regions.length);
    for (let i = 0; i < position.count; i++) {
      for (let j = 0; j < 3; j++) this.bindPositions[i * 3 + j] = position.getComponent(i, j);
      for (let j = 0; j < 4; j++) {
        const bone = skinIndex.getComponent(i, j);
        const weight = skinWeight.getComponent(i, j);
        this.boneOffsets[i * 4 + j] = bone * 16;
        this.weights[i * 4 + j] = weight;
        const zone = zoneIndices[bone];
        if (zone >= 0) regionWeights[i * regions.length + zone] += weight;
      }
      for (let zone = 0; zone < regions.length; zone++) {
        if (regionWeights[i * regions.length + zone] < regionWeight) continue;
        // 关节的混合权重带是相连表面，按部位的蒙皮权重识别独立表面。
        this.regions[i] = 1 << zone;
        this.regionCounts[zone]++;
      }
    }
    const indices = mesh.geometry.getIndex()!;
    const scale = mesh.matrixWorld.getMaxScaleOnAxis();
    const edge = (a: number, b: number) => Math.hypot(
      this.bindPositions[a] - this.bindPositions[b],
      this.bindPositions[a + 1] - this.bindPositions[b + 1],
      this.bindPositions[a + 2] - this.bindPositions[b + 2],
    ) * scale;
    for (let i = 0; i < indices.count; i += 3) {
      const a = indices.getX(i);
      const b = indices.getX(i + 1);
      const c = indices.getX(i + 2);
      const candidates = this.regions[a] | this.regions[b] | this.regions[c];
      if (!candidates) continue;
      // 补采稀疏袖面、衣褶和鞋面。跨区三角面按采样点的插值权重归属。
      const steps = Math.ceil(Math.max(edge(a * 3, b * 3), edge(b * 3, c * 3), edge(c * 3, a * 3)) / cell);
      if (steps < 2) continue;
      for (let j = 0; j < steps; j++) {
        for (let k = 0; k <= steps - j; k++) {
          if (k === steps || j + k === 0) continue;
          const wb = j / steps, wc = k / steps, wa = 1 - wb - wc;
          for (let zone = 0; zone < regions.length; zone++) {
            const bit = 1 << zone;
            if (!(candidates & bit)) continue;
            const weight = wa * regionWeights[a * regions.length + zone]
              + wb * regionWeights[b * regions.length + zone]
              + wc * regionWeights[c * regions.length + zone];
            if (weight >= regionWeight) this.surfaceSamples.push({ a: a * 3, b: b * 3, c: c * 3, wb, wc, bit });
          }
        }
      }
    }
    mesh.geometry.morphAttributes.position?.forEach((attribute, index) => {
      const offsets: number[] = [];
      const deltas: number[] = [];
      for (let i = 0; i < position.count; i++) {
        for (let j = 0; j < 3; j++) {
          const offset = i * 3 + j;
          const delta = attribute.getComponent(i, j)
            - (mesh.geometry.morphTargetsRelative ? 0 : this.bindPositions[offset]);
          if (delta === 0) continue;
          offsets.push(offset);
          deltas.push(delta);
        }
      }
      if (offsets.length) this.morphs.push({ index, offsets: Uint32Array.from(offsets), deltas: Float32Array.from(deltas) });
    });
  }

  sample(occupy: (x: number, y: number, z: number, bit: number) => void): void {
    const { mesh, matrices, skinnedPositions } = this;
    this.toWorld.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
    const { bones, boneInverses } = mesh.skeleton;
    bones.forEach((bone, i) => {
      this.matrix.multiplyMatrices(bone.matrixWorld, boneInverses[i]).multiply(mesh.bindMatrix).premultiply(this.toWorld);
      matrices.set(this.matrix.elements, i * 16);
    });

    let positions = this.bindPositions;
    for (const { index, offsets, deltas } of this.morphs) {
      const influence = mesh.morphTargetInfluences?.[index] ?? 0;
      if (!influence) continue;
      if (positions === this.bindPositions) {
        positions = this.morphPositions;
        positions.set(this.bindPositions);
      }
      for (let i = 0; i < offsets.length; i++) positions[offsets[i]] += influence * deltas[i];
    }

    for (let i = 0; i < this.regions.length; i++) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      let sx = 0, sy = 0, sz = 0;
      for (let j = i * 4; j < i * 4 + 4; j++) {
        const weight = this.weights[j];
        if (!weight) continue;
        const m = this.boneOffsets[j];
        sx += weight * (matrices[m] * x + matrices[m + 4] * y + matrices[m + 8] * z + matrices[m + 12]);
        sy += weight * (matrices[m + 1] * x + matrices[m + 5] * y + matrices[m + 9] * z + matrices[m + 13]);
        sz += weight * (matrices[m + 2] * x + matrices[m + 6] * y + matrices[m + 10] * z + matrices[m + 14]);
      }
      skinnedPositions[i * 3] = sx;
      skinnedPositions[i * 3 + 1] = sy;
      skinnedPositions[i * 3 + 2] = sz;
      if (this.regions[i]) occupy(sx, sy, sz, this.regions[i]);
    }
    for (const { a, b, c, wb, wc, bit } of this.surfaceSamples) {
      const wa = 1 - wb - wc;
      occupy(
        wa * skinnedPositions[a] + wb * skinnedPositions[b] + wc * skinnedPositions[c],
        wa * skinnedPositions[a + 1] + wb * skinnedPositions[b + 1] + wc * skinnedPositions[c + 1],
        wa * skinnedPositions[a + 2] + wb * skinnedPositions[b + 2] + wc * skinnedPositions[c + 2],
        bit,
      );
    }
  }
}

class SurfaceVoxels {
  private readonly cells = new Uint16Array(256 * 128 * 128);
  private readonly usedCells: number[] = [];
  private readonly surfaces;

  constructor(private readonly asset: LoadedVrmAsset) {
    this.surfaces = collectSurfaces(asset);
  }

  private readonly occupy = (x: number, y: number, z: number, bit: number) => {
    const ix = Math.floor(x / cell) + 64;
    const iy = Math.floor(y / cell) + 16;
    const iz = Math.floor(z / cell) + 128;
    if (!(ix >= 0 && ix < 128 && iy >= 0 && iy < 128 && iz >= 0 && iz < 256)) {
      throw new Error(`蒙皮顶点超出检测范围 (${x}, ${y}, ${z})`);
    }
    const key = ix + 128 * (iy + 128 * iz);
    if (this.cells[key] === 0) this.usedCells.push(key);
    this.cells[key] |= bit;
  };

  sample() {
    this.asset.root.updateMatrixWorld(true);
    for (const surface of this.surfaces) surface.sample(this.occupy);

    const counts = new Uint32Array(pairs.length);
    for (const key of this.usedCells) {
      const occupied = this.cells[key];
      this.cells[key] = 0;
      if ((occupied & (occupied - 1)) === 0) continue;
      for (let i = 0; i < pairMasks.length; i++) {
        if ((occupied & pairMasks[i]) === pairMasks[i]) counts[i]++;
      }
    }
    this.usedCells.length = 0;
    return counts;
  }
}

let asset: LoadedVrmAsset;
let surface: SurfaceVoxels;

beforeAll(async () => {
  mockVrmAssetFetch(baseline);
  const overrides = baseline && Object.fromEntries(actions.map((id) => [id, `baseline:${id}`]));
  asset = await loadVrmAsset(manifest, 'model:deep-3d', overrides || undefined);
  for (const id of ['idle', ...actions] as const) {
    const clip = asset.clips.get(id);
    expect(clip, `${id} 必须成功加载，否则 Animator 会回退至 idle`).toBeDefined();
    expect(clip!.duration, id).toBeCloseTo(SHARED_VRMA_CLIPS[id].durationMs / 1000);
  }
  surface = new SurfaceVoxels(asset);
}, 30_000);

afterAll(() => {
  asset?.dispose();
  vi.unstubAllGlobals();
});

function measure(action: typeof actions[number] | undefined, fps: 30 | 60, idleSeconds: number, includeEndpoint: boolean) {
  const dt = 1 / fps;
  const scene = new THREE.Scene();
  scene.add(asset.root);
  asset.vrm.humanoid.resetNormalizedPose();
  asset.vrm.humanoid.update();
  asset.root.updateMatrixWorld(true);
  asset.vrm.springBoneManager!.reset();
  const animator = new VrmAnimator(asset, manifest, scene);

  const peak = new Uint32Array(pairs.length);
  const peakAt = Array<string>(pairs.length).fill('');
  const sample = (at: string) => surface.sample().forEach((value, i) => {
    if (value > peak[i]) {
      peak[i] = value;
      peakAt[i] = at;
    }
  });
  try {
    // 先让 idle 及弹簧稳定，再走实际的 idle → 专属动作 → idle 淡化。
    for (let frame = 0; frame < Math.round(idleSeconds * fps); frame++) animator.update(dt, { clipId: 'idle' });
    if (action) {
      const spec = IDLE_ACTIONS[action];
      const frames = Math.ceil(spec.durationMs / (dt * 1000));
      const context = { petId: manifest.id, hasLookDirections: true, availableStates: new Set(asset.clips.keys()), side: 1 };
      let expression: ReturnType<typeof spec.pose>['expression'];
      let expressionFrames = 0;
      const sampledFrames = frames + Number(includeEndpoint);
      for (let frame = 0; frame < sampledFrames; frame++) {
        const progress = Math.min(1, frame * dt * 1000 / spec.durationMs);
        const pose = spec.pose(progress, context);
        expressionFrames = pose.expression === expression ? expressionFrames + 1 : 0;
        expression = pose.expression;
        animator.update(dt, {
          clipId: pose.clipId ?? 'idle',
          clipProgress: progress,
          expression,
          expressionWeight: Math.min(1, expressionFrames * dt / 0.14),
          lookX: pose.lookX,
          lookY: pose.lookY,
          lookActive: pose.lookX !== undefined || pose.lookY !== undefined,
          inertiaX: pose.inertiaX,
          inertiaY: pose.inertiaY,
        });
        const phase = frame * dt < SHARED_VRMA_CLIPS[action].fadeSec ? '淡入' : '动作';
        sample(`${fps} FPS ${phase} u=${progress.toFixed(3)}`);
      }
    }

    const idleDuration = action ? 0.6 : SHARED_VRMA_CLIPS.idle.durationMs / 1000;
    for (let frame = 0; frame <= Math.ceil(idleDuration * fps); frame++) {
      animator.update(dt, { clipId: 'idle' });
      sample(`${fps} FPS ${action ? '淡出' : 'idle'} 第 ${frame + 1} 帧`);
    }
    return { peak, peakAt };
  } finally {
    animator.dispose(scene);
    scene.remove(asset.root);
  }
}

it.each(['idle', ...actions] as const)('真实 DeepSeek 蒙皮 %s 逐帧避开头、头发、衣裙、另一只手臂和鲸尾', (clipId) => {
  const { peak, peakAt } = measure(clipId === 'idle' ? undefined : clipId, 60, 1.5, true);
  if (clipId !== 'idle') {
    // 默认 30 FPS 下按正常时间结束，并从另一个待机相位开始混合。
    const normalPlayback = measure(clipId, 30, 2.4, false);
    normalPlayback.peak.forEach((value, i) => {
      if (value <= peak[i]) return;
      peak[i] = value;
      peakAt[i] = normalPlayback.peakAt[i];
    });
  }
  const overlaps = Object.fromEntries(pairNames.flatMap((name, i) => peak[i] ? [[name, `${peak[i]}（${peakAt[i]}）`]] : []));
  if (report) console.log(clipId, JSON.stringify(Object.fromEntries(pairNames.map((name, i) => [name, peak[i]]))));
  expect(overlaps).toEqual({});
}, 30_000);
