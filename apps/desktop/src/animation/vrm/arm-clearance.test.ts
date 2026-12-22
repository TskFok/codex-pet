import { readFile, readdir } from 'node:fs/promises';
import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  isVrmClipAvailable,
  SHARED_VRMA_CLIPS,
  VRM_CLIP_IDS,
  type VrmClipId,
} from '../../assets/animations';
import { builtinPets, defaultPet } from '../../assets/builtin-pets';
import type { PetExpressionId, PetManifest } from '../../types';
import { IDLE_ACTIONS, petExclusiveIdleActions } from '../idle-actions';
import { sampleMeshProbe, selectForearmProbes, type MeshProbe } from './arm-clearance-mesh';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm-loader';

import { mockVrmAssetFetch } from './vrm-test-fixture';

const animations = new URL('../../assets/animations/', import.meta.url);
// 可指定一份修改前的动作目录，与当前版本使用同一套测量代码。
const baseline = process.env.VRMA_CLEARANCE_BASELINE;
const report = Boolean(baseline || process.env.VRMA_CLEARANCE_REPORT);
const sides = ['left', 'right'] as const;
const tolerance = 0.015;
const dt = 1 / 60;
const heightBuckets = 128;
const dragonManifest = builtinPets.get('chatgpt-dragon-3d')!.manifest;
const neroManifest = builtinPets.get('nero-padoru-3d')!.manifest;
const deepManifest = builtinPets.get('deep-3d')!.manifest;
const deepBodyMesh = 'Deep_•_Whale_Maid';
const sharedClipIds = VRM_CLIP_IDS.filter((id) => isVrmClipAvailable(id));
const deepActions = petExclusiveIdleActions(deepManifest.id);
const deepClipIds = VRM_CLIP_IDS.filter((id) => deepActions.some((action) => action === id));
const transitionTargets: VrmClipId[] = [
  ...sharedClipIds.filter((id) => id !== 'idle').flatMap((id) => [id, 'idle'] as const),
  'sit-enter',
  'sit-idle',
  'sit-doze',
  'sleep-curl',
  'sit-exit',
  'idle',
  'work-enter',
  'work-typing',
  'work-sprint',
  'work-think',
  'work-confirm',
  'work-exit',
  'idle',
  'work-enter',
  'work-typing',
  'work-exit',
  'failed',
  'failed-loop',
  'failed-recover',
  'idle',
  'ask-call',
  'waiting',
  'ask-nudge',
  'waiting',
  'idle',
  'ask-call',
  'review',
  'ask-nudge',
  'review',
  'idle',
  'edge-hide-left',
  'edge-peek-left',
  'edge-recoil-left',
  'edge-caught-left',
  'idle',
];

beforeAll(() => mockVrmAssetFetch(baseline));
afterAll(() => vi.unstubAllGlobals());

async function loadPet(manifest: PetManifest, measureBaseline = false): Promise<LoadedVrmAsset> {
  const overrides = measureBaseline
    ? Object.fromEntries(sharedClipIds.map((id) => [id, `baseline:${id}`]))
    : undefined;
  return loadVrmAsset(manifest, `model:${manifest.id}`, overrides);
}

class SkinnedSurface {
  private readonly mesh: THREE.SkinnedMesh;
  private readonly hips: THREE.Object3D;
  private readonly inverse = new THREE.Matrix4();
  private readonly toHips = new THREE.Matrix4();
  private readonly toHipsFromBindInv = new THREE.Matrix4();
  private readonly boneMatrix = new THREE.Matrix4();
  private readonly basePositions: Float32Array;
  private readonly workPositions: Float32Array;
  private readonly positions: Float32Array;
  private readonly skinBones: Uint16Array;
  private readonly skinWeights: Float32Array;
  private readonly skinCounts: Uint8Array;
  private readonly usedBones: Uint16Array;
  private readonly boneMatrices: Float32Array;
  private readonly morphs: { index: number; vertices: Uint32Array; deltas: Float32Array }[] = [];
  private readonly faceIndices: Uint32Array;
  private readonly armProbes: MeshProbe[];
  private readonly faceBuckets: Uint8Array;
  private readonly bucketStarts = new Uint32Array(heightBuckets + 1);
  private bucketFaces = new Uint32Array(0);
  private bucketsReady = false;
  private readonly ray = new THREE.Ray();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private readonly hit = new THREE.Vector3();
  private minY = Infinity;
  private maxY = -Infinity;
  private maxR = 0;

  constructor(
    asset: LoadedVrmAsset,
    meshName: string,
    jointPattern: RegExp,
    minSurfaceWeight = 0.15,
    sampleArmMesh = false,
  ) {
    const mesh = asset.vrm.scene.getObjectByName(meshName);
    const hips = asset.vrm.humanoid.getRawBoneNode('hips');
    if (!(mesh instanceof THREE.SkinnedMesh) || !hips) throw new Error('缺少蒙皮网格或髋骨');
    this.mesh = mesh;
    this.hips = hips;
    const { humanoid } = asset.vrm;
    this.armProbes = sampleArmMesh
      ? sides.flatMap((side) =>
          selectForearmProbes(
            asset.vrm,
            humanoid.getRawBoneNode(`${side}LowerArm`)!,
            humanoid.getRawBoneNode(`${side}Hand`)!,
          ),
        )
      : [];
    if (sampleArmMesh) expect(this.armProbes.length).toBeGreaterThan(0);

    const indices = mesh.geometry.getIndex()!;
    const positionAttr = mesh.geometry.getAttribute('position');
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const surfaceJoints = new Set(
      mesh.skeleton.bones.flatMap((bone, index) => (jointPattern.test(bone.name) ? [index] : [])),
    );
    const surfaceVertices = new Set<number>();
    for (let i = 0; i < joints.count; i++) {
      let surfaceWeight = 0;
      for (let j = 0; j < 4; j++) {
        if (surfaceJoints.has(joints.getComponent(i, j)))
          surfaceWeight += weights.getComponent(i, j);
      }
      if (surfaceWeight >= minSurfaceWeight) surfaceVertices.add(i);
    }

    const vertexMap = new Map<number, number>();
    const vertexIds: number[] = [];
    const faces: number[] = [];
    for (let i = 0; i < indices.count; i += 3) {
      const a = indices.getX(i);
      const b = indices.getX(i + 1);
      const c = indices.getX(i + 2);
      if (!surfaceVertices.has(a) && !surfaceVertices.has(b) && !surfaceVertices.has(c)) continue;
      for (const vertex of [a, b, c]) {
        let local = vertexMap.get(vertex);
        if (local === undefined) {
          local = vertexIds.length;
          vertexMap.set(vertex, local);
          vertexIds.push(vertex);
        }
        faces.push(local);
      }
    }
    const faceCount = faces.length / 3;
    expect(faceCount).toBeGreaterThan(8000);
    this.faceIndices = Uint32Array.from(faces);
    this.faceBuckets = new Uint8Array(faceCount * 2);

    const vertexCount = vertexIds.length;
    this.basePositions = new Float32Array(vertexCount * 3);
    this.workPositions = new Float32Array(vertexCount * 3);
    this.positions = new Float32Array(vertexCount * 3);
    this.skinBones = new Uint16Array(vertexCount * 4);
    this.skinWeights = new Float32Array(vertexCount * 4);
    this.skinCounts = new Uint8Array(vertexCount);

    const usedBoneMap = new Map<number, number>();
    const usedBones: number[] = [];
    for (let i = 0; i < vertexCount; i++) {
      const v = vertexIds[i];
      const p = i * 3;
      this.basePositions[p] = positionAttr.getX(v);
      this.basePositions[p + 1] = positionAttr.getY(v);
      this.basePositions[p + 2] = positionAttr.getZ(v);

      let count = 0;
      const skinOffset = i * 4;
      for (let j = 0; j < 4; j++) {
        const w = weights.getComponent(v, j);
        if (w === 0) continue;
        const boneIndex = joints.getComponent(v, j);
        let compactBone = usedBoneMap.get(boneIndex);
        if (compactBone === undefined) {
          compactBone = usedBones.length;
          usedBoneMap.set(boneIndex, compactBone);
          usedBones.push(boneIndex);
        }
        this.skinBones[skinOffset + count] = compactBone;
        this.skinWeights[skinOffset + count] = w;
        count++;
      }
      this.skinCounts[i] = count;
    }
    this.usedBones = Uint16Array.from(usedBones);
    this.boneMatrices = new Float32Array(usedBones.length * 12);

    // 预提取实际影响所选网格顶点的形态键稀疏增量。
    const morphPosition = mesh.geometry.morphAttributes.position;
    if (morphPosition) {
      const relative = mesh.geometry.morphTargetsRelative;
      for (let m = 0; m < morphPosition.length; m++) {
        const attr = morphPosition[m];
        const affected: number[] = [];
        const deltas: number[] = [];
        for (let i = 0; i < vertexCount; i++) {
          const v = vertexIds[i];
          const p = i * 3;
          const dx = attr.getX(v) - (relative ? 0 : this.basePositions[p]!);
          const dy = attr.getY(v) - (relative ? 0 : this.basePositions[p + 1]!);
          const dz = attr.getZ(v) - (relative ? 0 : this.basePositions[p + 2]!);
          if (dx !== 0 || dy !== 0 || dz !== 0) {
            affected.push(i);
            deltas.push(dx, dy, dz);
          }
        }
        if (affected.length > 0) {
          this.morphs.push({
            index: m,
            vertices: Uint32Array.from(affected),
            deltas: Float32Array.from(deltas),
          });
        }
      }
    }
  }

  sample(asset: LoadedVrmAsset) {
    asset.root.updateMatrixWorld(true);
    this.inverse.copy(this.hips.matrixWorld).invert();
    this.toHips.multiplyMatrices(this.inverse, this.mesh.matrixWorld);
    this.toHipsFromBindInv.multiplyMatrices(this.toHips, this.mesh.bindMatrixInverse);
    const arms = sides.map((side): Record<string, THREE.Vector3> => {
      const { humanoid } = asset.vrm;
      const position = (bone: THREE.Object3D) =>
        new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).applyMatrix4(this.inverse);
      const elbow = position(humanoid.getRawBoneNode(`${side}LowerArm`)!);
      const wrist = position(humanoid.getRawBoneNode(`${side}Hand`)!);
      const middle = elbow.clone().lerp(wrist, 0.5);
      const palm = humanoid.getRawBoneNode(`${side}MiddleProximal`);
      const tip = wrist.clone().sub(elbow).setLength(0.07).add(wrist);
      return palm
        ? { elbow, middle, wrist, palm: position(palm), tip }
        : { elbow, middle, wrist, tip };
    });

    // 复用骨骼矩阵（按骨骼而非按顶点计算），与 SkinnedMesh.getVertexPosition 数学等价。
    const { bones, boneInverses } = this.mesh.skeleton;
    const bm = this.boneMatrices;
    for (let u = 0; u < this.usedBones.length; u++) {
      const boneIndex = this.usedBones[u]!;
      this.boneMatrix
        .multiplyMatrices(bones[boneIndex]!.matrixWorld, boneInverses[boneIndex]!)
        .multiply(this.mesh.bindMatrix);
      const e = this.boneMatrix.elements;
      const o = u * 12;
      bm[o] = e[0];
      bm[o + 1] = e[4];
      bm[o + 2] = e[8];
      bm[o + 3] = e[12];
      bm[o + 4] = e[1];
      bm[o + 5] = e[5];
      bm[o + 6] = e[9];
      bm[o + 7] = e[13];
      bm[o + 8] = e[2];
      bm[o + 9] = e[6];
      bm[o + 10] = e[10];
      bm[o + 11] = e[14];
    }

    let source = this.basePositions;
    const influences = this.mesh.morphTargetInfluences;
    if (influences && this.morphs.length > 0) {
      let copied = false;
      for (const morph of this.morphs) {
        const influence = influences[morph.index];
        if (!influence) continue;
        if (!copied) {
          this.workPositions.set(this.basePositions);
          source = this.workPositions;
          copied = true;
        }
        const { vertices, deltas } = morph;
        for (let j = 0; j < vertices.length; j++) {
          const p = vertices[j]! * 3;
          const d = j * 3;
          this.workPositions[p]! += deltas[d]! * influence;
          this.workPositions[p + 1]! += deltas[d + 1]! * influence;
          this.workPositions[p + 2]! += deltas[d + 2]! * influence;
        }
      }
    }

    const fe = this.toHipsFromBindInv.elements;
    const f0 = fe[0],
      f4 = fe[4],
      f8 = fe[8],
      f12 = fe[12];
    const f1 = fe[1],
      f5 = fe[5],
      f9 = fe[9],
      f13 = fe[13];
    const f2 = fe[2],
      f6 = fe[6],
      f10 = fe[10],
      f14 = fe[14];
    const out = this.positions;
    const vertexCount = this.skinCounts.length;
    let minY = Infinity;
    let maxY = -Infinity;
    let maxR2 = 0;
    for (let i = 0; i < vertexCount; i++) {
      const p = i * 3;
      const px = source[p]!;
      const py = source[p + 1]!;
      const pz = source[p + 2]!;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      const skinOffset = i * 4;
      const count = this.skinCounts[i]!;
      for (let k = 0; k < count; k++) {
        const w = this.skinWeights[skinOffset + k]!;
        const m = this.skinBones[skinOffset + k]! * 12;
        sx += (bm[m]! * px + bm[m + 1]! * py + bm[m + 2]! * pz + bm[m + 3]!) * w;
        sy += (bm[m + 4]! * px + bm[m + 5]! * py + bm[m + 6]! * pz + bm[m + 7]!) * w;
        sz += (bm[m + 8]! * px + bm[m + 9]! * py + bm[m + 10]! * pz + bm[m + 11]!) * w;
      }
      const ox = f0 * sx + f4 * sy + f8 * sz + f12;
      const oy = f1 * sx + f5 * sy + f9 * sz + f13;
      const oz = f2 * sx + f6 * sy + f10 * sz + f14;
      out[p] = ox;
      out[p + 1] = oy;
      out[p + 2] = oz;
      if (oy < minY) minY = oy;
      if (oy > maxY) maxY = oy;
      const r2 = ox * ox + oz * oz;
      if (r2 > maxR2) maxR2 = r2;
    }
    this.minY = minY;
    this.maxY = maxY;
    this.maxR = Math.sqrt(maxR2);
    this.bucketsReady = false;
    return arms;
  }

  *sampleArmPoints(asset: LoadedVrmAsset) {
    for (const [index, arm] of this.sample(asset).entries()) {
      for (const [name, point] of Object.entries(arm))
        yield [`${sides[index]} ${name}`, point] as const;
    }
    for (const probe of this.armProbes) {
      sampleMeshProbe(probe, this.inverse);
      yield [`蒙皮顶点 ${probe.index}`, probe.point] as const;
    }
  }

  private heightBucket(y: number): number {
    const span = this.maxY - this.minY;
    return span > 0
      ? Math.min(heightBuckets - 1, Math.floor(((y - this.minY) / span) * heightBuckets))
      : 0;
  }

  /** 按高度登记三角面覆盖的区间。分桶函数随高度单调，跨过采样高度的面必在对应桶内，不会漏检。 */
  private buildHeightBuckets(): void {
    const { faceIndices: faces, faceBuckets, bucketStarts: starts, positions: pos } = this;
    starts.fill(0);
    for (let f = 0, r = 0; f < faces.length; f += 3, r += 2) {
      const ay = pos[faces[f]! * 3 + 1]!;
      const by = pos[faces[f + 1]! * 3 + 1]!;
      const cy = pos[faces[f + 2]! * 3 + 1]!;
      const low = (faceBuckets[r] = this.heightBucket(Math.min(ay, by, cy)));
      const high = (faceBuckets[r + 1] = this.heightBucket(Math.max(ay, by, cy)));
      for (let bucket = low; bucket <= high; bucket++) starts[bucket + 1]!++;
    }
    for (let bucket = 0; bucket < heightBuckets; bucket++) starts[bucket + 1]! += starts[bucket]!;
    const total = starts[heightBuckets]!;
    if (this.bucketFaces.length < total) this.bucketFaces = new Uint32Array(total * 2);
    const next = starts.slice(0, heightBuckets);
    for (let f = 0, r = 0; f < faces.length; f += 3, r += 2) {
      for (let bucket = faceBuckets[r]!; bucket <= faceBuckets[r + 1]!; bucket++)
        this.bucketFaces[next[bucket]!++] = f;
    }
    this.bucketsReady = true;
  }

  penetration(point: THREE.Vector3): number {
    if (!Number.isFinite(point.lengthSq())) throw new Error('手臂采样点坐标无效');
    const py = point.y;
    const pointRadius = Math.hypot(point.x, point.z);
    if (pointRadius === 0 || py < this.minY || py > this.maxY || pointRadius >= this.maxR) return 0;

    // 在当前 Y、方位角沿真实蒙皮三角面求最外层交点，计入姿态校正键和弹簧骨变形。
    const dx = point.x / pointRadius;
    const dz = point.z / pointRadius;
    this.ray.origin.set(0, py, 0);
    this.ray.direction.set(dx, 0, dz);

    let bestRadius = pointRadius;
    const pos = this.positions;
    const faces = this.faceIndices;
    if (!this.bucketsReady) this.buildHeightBuckets();
    const bucket = this.heightBucket(py);
    const end = this.bucketStarts[bucket + 1]!;
    for (let entry = this.bucketStarts[bucket]!; entry < end; entry++) {
      const f = this.bucketFaces[entry]!;
      const ia = faces[f]! * 3;
      const ib = faces[f + 1]! * 3;
      const ic = faces[f + 2]! * 3;
      const ay = pos[ia + 1]!;
      const by = pos[ib + 1]!;
      const cy = pos[ic + 1]!;
      if ((ay < py && by < py && cy < py) || (ay > py && by > py && cy > py)) continue;

      const ax = pos[ia]!;
      const az = pos[ia + 2]!;
      const bx = pos[ib]!;
      const bz = pos[ib + 2]!;
      const cx = pos[ic]!;
      const cz = pos[ic + 2]!;

      const sa = dx * az - dz * ax;
      const sb = dx * bz - dz * bx;
      const sc = dx * cz - dz * cx;
      if ((sa < -1e-7 && sb < -1e-7 && sc < -1e-7) || (sa > 1e-7 && sb > 1e-7 && sc > 1e-7))
        continue;

      const ua = dx * ax + dz * az;
      const ub = dx * bx + dz * bz;
      const uc = dx * cx + dz * cz;
      if (ua <= bestRadius && ub <= bestRadius && uc <= bestRadius) continue;

      this.a.set(ax, ay, az);
      this.b.set(bx, by, bz);
      this.c.set(cx, cy, cz);
      if (this.ray.intersectTriangle(this.a, this.b, this.c, false, this.hit)) {
        const hitRadius = Math.hypot(this.hit.x, this.hit.z);
        if (hitRadius > bestRadius) bestRadius = hitRadius;
      }
    }
    return bestRadius - pointRadius;
  }
}

function createAnimator(asset: LoadedVrmAsset, manifest: PetManifest) {
  const scene = new THREE.Scene();
  scene.add(asset.root);
  return { scene, animator: new VrmAnimator(asset, manifest, scene) };
}

function resetPose(asset: LoadedVrmAsset): void {
  // 重建 Animator 前同步回绑定姿态，包络和手臂探针才能按原始网格选点。
  asset.vrm.humanoid.resetNormalizedPose();
  asset.vrm.humanoid.update();
  asset.root.updateMatrixWorld(true);
  asset.vrm.springBoneManager?.reset();
}

function expectSharedClipsClearArms(
  asset: LoadedVrmAsset,
  manifest: PetManifest,
  surface: SkinnedSurface,
  { frameStride = 8, depthTolerance = tolerance } = {},
): void {
  const availableStates = new Set(asset.clips.keys());
  for (const clipId of VRM_CLIP_IDS.filter((id) => isVrmClipAvailable(id, manifest.id))) {
    const duration = asset.clips.get(clipId)!.duration;
    const action = deepActions.find((id) => id === clipId);
    resetPose(asset);
    const { scene, animator } = createAnimator(asset, manifest);
    try {
      for (let frame = 0; frame <= Math.ceil(duration / dt); frame++) {
        const progress = Math.min(1, (frame * dt) / duration);
        const pose = action
          ? IDLE_ACTIONS[action].pose(progress, {
              petId: manifest.id,
              hasLookDirections: true,
              availableStates,
              side: 1,
            })
          : undefined;
        animator.update(frame === 0 ? 0 : dt, {
          clipId,
          clipProgress: pose ? progress : undefined,
          expression: pose?.expression ?? 'happy',
          inertiaX: pose?.inertiaX,
          inertiaY: pose?.inertiaY,
          lookX: pose?.lookX,
          lookY: pose?.lookY,
          lookActive: pose?.lookY !== undefined,
        });
        if (frame % frameStride !== 0) continue;
        for (const [name, point] of surface.sampleArmPoints(asset)) {
          const depth = surface.penetration(point);
          if (depth > depthTolerance) {
            expect(
              depth,
              `${clipId} 帧 ${frame} ${name} (${point.toArray().join(', ')})`,
            ).toBeLessThanOrEqual(depthTolerance);
          }
        }
      }
    } finally {
      animator.dispose(scene);
    }
  }
}

function trackArms(asset: LoadedVrmAsset) {
  const rotations = sides.flatMap((side) =>
    (['UpperArm', 'LowerArm'] as const).map(
      (bone) => asset.vrm.humanoid.getNormalizedBoneNode(`${side}${bone}`)!.quaternion,
    ),
  );
  const previous = rotations.map((rotation) => rotation.clone());
  return (label: string) => {
    if (baseline) return;
    rotations.forEach((rotation, index) => {
      expect(rotation.angleTo(previous[index]!), label).toBeLessThan(Math.PI / 3);
      previous[index]!.copy(rotation);
    });
  };
}

it.each([
  { manifest: dragonManifest, expectedJoints: 18 },
  { manifest: deepManifest, expectedJoints: 16 },
])(
  '$manifest.name 仅柔化配置匹配的侧裙弹簧骨，并在销毁时恢复设置',
  async ({ manifest, expectedJoints }) => {
    const asset = await loadPet(manifest);
    const settings = Array.from(asset.vrm.springBoneManager!.joints, (joint) => ({
      joint,
      stiffness: joint.settings.stiffness,
      hitRadius: joint.settings.hitRadius,
    }));
    const { scene, animator } = createAnimator(asset, manifest);
    try {
      const spring = manifest.armClearance!.skirtSpring!;
      let softened = 0;
      for (const { joint, stiffness, hitRadius } of settings) {
        const matches = spring.jointPrefixes.some((prefix) => joint.bone.name.startsWith(prefix));
        if (matches) softened++;
        expect(joint.settings.stiffness).toBe(
          matches ? stiffness * spring.stiffnessScale : stiffness,
        );
        expect(joint.settings.hitRadius).toBe(
          matches ? Math.max(hitRadius, spring.minHitRadius) : hitRadius,
        );
      }
      expect(softened).toBe(expectedJoints);
    } finally {
      animator.dispose(scene);
      asset.dispose();
    }
    for (const { joint, stiffness, hitRadius } of settings) {
      expect(joint.settings.stiffness).toBe(stiffness);
      expect(joint.settings.hitRadius).toBe(hitRadius);
    }
  },
);

it('加载真实 ChatGPT 娘 VRM，播放共享动作并避让裙摆', async () => {
  const asset = await loadPet(dragonManifest);
  try {
    expect(asset.vrm.meta.metaVersion).toBe('1');
    expect(asset.vrm.springBoneManager?.joints.size).toBe(52);
    const manager = asset.vrm.expressionManager!;
    for (const target of [...Object.values(dragonManifest.expressionMap ?? {}), 'blink']) {
      expect(manager.getExpression(target)?.isBinary, target).toBe(true);
    }
    const facialOverlay = asset.vrm.scene.getObjectByName('FacialExpressionsOverlay');
    expect(facialOverlay).toBeInstanceOf(THREE.SkinnedMesh);
    const overlay = facialOverlay as THREE.SkinnedMesh;
    const { scene, animator } = createAnimator(asset, dragonManifest);
    try {
      animator.update(dt, { clipId: 'idle', expression: 'confused' });
      expect(manager.getValue('thinking')).toBe(1);
      expect(overlay.morphTargetInfluences).toContain(1);
      animator.update(dt, { clipId: 'idle' });
      expect(manager.getValue('thinking')).toBe(0);
      expect(overlay.morphTargetInfluences).not.toContain(1);

      let blinkPeak = 0;
      for (let frame = 0; frame < 180; frame++) {
        animator.update(dt, { clipId: 'idle' });
        blinkPeak = Math.max(blinkPeak, ...overlay.morphTargetInfluences!);
      }
      expect(blinkPeak).toBe(1);
      for (let frame = 0; frame < 24; frame++) {
        animator.update(dt, { clipId: 'idle', lookActive: true, lookX: 1 });
      }
      expect(manager.getValue('lookLeft')).toBeGreaterThan(0.1);
    } finally {
      animator.dispose(scene);
    }
    const bounds = new THREE.Box3().setFromObject(asset.root);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.y).toBeCloseTo(dragonManifest.model.scale);
    expect(asset.clips.size).toBe(sharedClipIds.length);

    const surface = new SkinnedSurface(asset, 'ChatGPT_Character', /^skirt_/);
    expectSharedClipsClearArms(asset, dragonManifest, surface);
  } finally {
    asset.dispose();
  }
}, 90_000);

it('真实 deepseek VRM 的十一种表情、自动眨眼和四向视线驱动实际形态键', async () => {
  const bytes = await readFile(
    new URL('../../../../../pet-output/deep-3d/package/model.vrm', import.meta.url),
  );
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  expect(gltf.extensionsUsed).toContain('VRMC_vrm');
  expect(gltf.extensions.VRMC_vrm.specVersion).toBe('1.0');
  const manifest = deepManifest;
  const asset = await loadPet(manifest);
  const { scene, animator } = createAnimator(asset, manifest);
  try {
    expect(asset.vrm.meta.metaVersion).toBe('1');
    const hips = asset.vrm.humanoid.getRawBoneNode('hips')!.getWorldPosition(new THREE.Vector3());
    expect(hips.x).toBeCloseTo(0, 6);
    expect(hips.z).toBeCloseTo(0, 6);
    const bounds = new THREE.Box3().setFromObject(asset.root);
    expect(bounds.min.y).toBeCloseTo(manifest.model.yOffset);
    expect(bounds.max.y).toBeCloseTo(manifest.model.yOffset + manifest.model.scale);
    const body = asset.vrm.scene.getObjectByName(deepBodyMesh) as THREE.SkinnedMesh;
    const overlay = asset.vrm.scene.getObjectByName(
      'FacialExpressionsOverlay',
    ) as THREE.SkinnedMesh;
    expect(body).toBeInstanceOf(THREE.SkinnedMesh);
    expect(overlay).toBeInstanceOf(THREE.SkinnedMesh);
    const manager = asset.vrm.expressionManager!;
    const expressions = Object.entries(manifest.expressionMap!) as [PetExpressionId, string][];
    expect(expressions).toHaveLength(11);
    for (const [expression, target] of expressions) {
      expect(manager.getExpression(target)?.isBinary, target).toBe(true);
      animator.update(dt, { clipId: 'idle', expression });
      expect(manager.getValue(target)).toBe(1);
      expect(overlay.morphTargetInfluences).toContain(1);
      animator.update(dt, { clipId: 'idle' });
      expect(manager.getValue(target)).toBe(0);
      expect(overlay.morphTargetInfluences).not.toContain(1);
    }

    expect(manager.getExpression('blink')?.isBinary).toBe(true);
    const blink = overlay.morphTargetDictionary!['Art.blink.R']!;
    let blinkPeak = 0;
    for (let frame = 0; frame < 180; frame++) {
      animator.update(dt, { clipId: 'idle' });
      blinkPeak = Math.max(blinkPeak, overlay.morphTargetInfluences![blink]!);
    }
    expect(blinkPeak).toBe(1);

    for (const [lookX, lookY, target] of [
      [1, 0, 'lookLeft'],
      [-1, 0, 'lookRight'],
      [0, -1, 'lookUp'],
      [0, 1, 'lookDown'],
    ] as const) {
      // 随机眨眼会短暂屏蔽视线形态键，取整段峰值，避免恰好在闭眼那一帧检查。
      const lookMorph = body.morphTargetDictionary![`Face.${target}`]!;
      let lookPeak = 0;
      for (let frame = 0; frame < 40; frame++) {
        animator.update(dt, { clipId: 'idle', lookActive: true, lookX, lookY });
        lookPeak = Math.max(lookPeak, body.morphTargetInfluences![lookMorph]!);
      }
      expect(manager.getValue(target), target).toBeGreaterThan(0.1);
      expect(lookPeak, target).toBeGreaterThan(0.1);
    }
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
}, 30_000);

it.each([30, 60])(
  '真实 deepseek 以 %i FPS 待机时双手连续移动并避开裙摆',
  async (fps) => {
    const asset = await loadPet(deepManifest);
    const { scene, animator } = createAnimator(asset, deepManifest);
    try {
      const surface = new SkinnedSurface(asset, deepBodyMesh, /^skirt_/, 0.15, true);
      const hands = sides.map((side) => asset.vrm.humanoid.getRawBoneNode(`${side}Hand`)!);
      animator.update(0, { clipId: 'idle' });
      const previous = hands.map((hand) => hand.getWorldQuaternion(new THREE.Quaternion()));
      const current = new THREE.Quaternion();
      const frames = Math.ceil(asset.clips.get('idle')!.duration * fps * 2);

      for (let frame = 1; frame <= frames; frame++) {
        animator.update(1 / fps, { clipId: 'idle' });
        for (const [name, point] of surface.sampleArmPoints(asset)) {
          expect(surface.penetration(point), `帧 ${frame} ${name}`).toBe(0);
        }
        hands.forEach((hand, index) => {
          hand.getWorldQuaternion(current);
          const step = THREE.MathUtils.radToDeg(current.angleTo(previous[index]!));
          expect(step, `帧 ${frame} ${sides[index]} 手腕`).toBeLessThan(60 / fps);
          previous[index]!.copy(current);
        });
      }
    } finally {
      animator.dispose(scene);
      asset.dispose();
    }
  },
  30_000,
);

it('真实 deepseek 从右边缘缩回切到待机时左手不会突然大幅转动', async () => {
  const asset = await loadPet(deepManifest);
  const { scene, animator } = createAnimator(asset, deepManifest);
  try {
    const hand = asset.vrm.humanoid.getRawBoneNode('leftHand')!;
    const clipId = 'edge-recoil-right';
    const frames = Math.ceil(asset.clips.get(clipId)!.duration / dt);
    for (let frame = 0; frame < frames; frame++) animator.update(dt, { clipId });

    const previous = hand.getWorldQuaternion(new THREE.Quaternion());
    const current = new THREE.Quaternion();
    for (let frame = 0; frame <= Math.ceil(SHARED_VRMA_CLIPS.idle.fadeSec / dt); frame++) {
      animator.update(dt, { clipId: 'idle' });
      hand.getWorldQuaternion(current);
      const step = THREE.MathUtils.radToDeg(current.angleTo(previous));
      expect(step, `交叉淡化第 ${frame + 1} 帧`).toBeLessThan(16);
      previous.copy(current);
    }
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
});

it('真实 deepseek 的所有共享动作和交叉淡化逐帧避开裙摆', async () => {
  const manifest = deepManifest;
  const asset = await loadPet(manifest);
  try {
    expect(asset.clips.size).toBe(deepClipIds.length + sharedClipIds.length);
    for (const clipId of [...sharedClipIds, ...deepClipIds]) {
      expect(asset.clips.get(clipId)!.duration * 1000).toBeCloseTo(
        SHARED_VRMA_CLIPS[clipId].durationMs,
        2,
      );
    }
    const surface = new SkinnedSurface(asset, deepBodyMesh, /^skirt_/, 0.15, true);
    expectSharedClipsClearArms(asset, manifest, surface, { frameStride: 1, depthTolerance: 0 });

    resetPose(asset);
    const { scene, animator } = createAnimator(asset, manifest);
    try {
      animator.update(0, { clipId: 'idle' });
      const targets = [
        ...transitionTargets,
        ...deepClipIds.flatMap((id) => [id, 'idle'] as const),
        'edge-hide-right',
        'edge-peek-right',
        'edge-recoil-right',
        'edge-caught-right',
        'idle',
      ] as const;
      for (const target of targets) {
        const transition = `${animator.activeClip} → ${target}`;
        const steps = Math.ceil(SHARED_VRMA_CLIPS[target].fadeSec / dt) + 2;
        for (let frame = 0; frame <= steps; frame++) {
          animator.update(frame === 0 ? 0 : dt, { clipId: target });
          for (const [name, point] of surface.sampleArmPoints(asset)) {
            expect(surface.penetration(point), `${transition} 帧 ${frame} ${name}`).toBe(0);
          }
        }
        const middle = Math.floor((asset.clips.get(target)!.duration * 0.5) / dt);
        for (let frame = steps; frame < middle; frame++) animator.update(dt, { clipId: target });
      }
    } finally {
      animator.dispose(scene);
    }
  } finally {
    asset.dispose();
  }
}, 150_000);

it('加载真实圣诞尼禄 VRM，校验表情叠层、眨眼与全部共享动作绑定', async () => {
  const asset = await loadPet(neroManifest);
  try {
    expect(asset.vrm.meta.metaVersion).toBe('1');
    expect(asset.vrm.springBoneManager?.joints.size).toBe(13);
    const manager = asset.vrm.expressionManager!;
    for (const target of [
      ...Object.values(neroManifest.expressionMap ?? {}),
      'blink',
      'blinkLeft',
      'blinkRight',
    ]) {
      expect(manager.getExpression(target)?.isBinary, target).toBe(true);
    }
    const facialOverlay = asset.vrm.scene.getObjectByName('FacialExpressionsOverlay');
    expect(facialOverlay).toBeInstanceOf(THREE.SkinnedMesh);
    const overlay = facialOverlay as THREE.SkinnedMesh;
    const { scene, animator } = createAnimator(asset, neroManifest);
    try {
      animator.update(dt, { clipId: 'idle', expression: 'confused' });
      expect(manager.getValue('thinking')).toBe(1);
      expect(overlay.morphTargetInfluences).toContain(1);
      animator.update(dt, { clipId: 'idle' });
      expect(manager.getValue('thinking')).toBe(0);
      expect(overlay.morphTargetInfluences).not.toContain(1);

      let blinkPeak = 0;
      for (let frame = 0; frame < 180; frame++) {
        animator.update(dt, { clipId: 'idle' });
        blinkPeak = Math.max(blinkPeak, ...overlay.morphTargetInfluences!);
      }
      expect(blinkPeak).toBe(1);
    } finally {
      animator.dispose(scene);
    }
    const bounds = new THREE.Box3().setFromObject(asset.root);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.y).toBeCloseTo(neroManifest.model.scale);
    expect(asset.clips.size).toBe(sharedClipIds.length);
  } finally {
    asset.dispose();
  }
}, 90_000);

it('真实 ChatGPT 娘的所有共享动作在首帧、多个相位及交叉淡化时均避开裙摆', async () => {
  const files = (await readdir(animations)).filter((name) => name.endsWith('.vrma'));
  expect(files.sort()).toEqual(VRM_CLIP_IDS.map((id) => `${id}.vrma`).sort());
  if (baseline) {
    expect((await readdir(baseline)).filter((name) => name.endsWith('.vrma')).sort()).toEqual(
      sharedClipIds.map((id) => `${id}.vrma`).sort(),
    );
  }
  const manifest = baseline
    ? { ...defaultPet.manifest, armClearance: undefined }
    : defaultPet.manifest;
  const asset = await loadPet(manifest, Boolean(baseline));
  const surface = new SkinnedSurface(asset, 'ChatGPT_Character', /^skirt_/);
  const results: { clip: VrmClipId; depth: number; phase: string }[] = [];
  const transitions: { clip: VrmClipId; depth: number; phase: string }[] = [];
  const halfPoses = new Map<VrmClipId, number[][]>();
  try {
    expect(asset.clips.size).toBe(sharedClipIds.length);
    for (const clipId of sharedClipIds) {
      const duration = asset.clips.get(clipId)!.duration;
      expect(duration * 1000).toBeCloseTo(SHARED_VRMA_CLIPS[clipId].durationMs, 2);
      asset.vrm.springBoneManager?.reset();
      const { scene, animator } = createAnimator(asset, manifest);
      try {
        let time = 0;
        const result = { clip: clipId, depth: 0, phase: '0' };
        results.push(result);
        animator.update(0, { clipId });
        const track = trackArms(asset);
        for (const phase of [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]) {
          const target = phase * duration;
          while (time + dt < target) {
            animator.update(dt, { clipId });
            time += dt;
            track(`${clipId} @ ${time}s`);
          }
          if (target > time) animator.update(target - time, { clipId });
          time = target;
          track(`${clipId} @ ${phase}`);
          const arms = surface.sample(asset);
          if (report && phase === 0.5) {
            halfPoses.set(
              clipId,
              arms.flatMap(({ elbow, wrist }) => [elbow!.toArray(), wrist!.toArray()]),
            );
          }
          for (const [i, arm] of arms.entries()) {
            for (const [point, position] of Object.entries(arm)) {
              const depth = surface.penetration(position);
              if (depth > result.depth)
                Object.assign(result, { depth, phase: `${phase} ${sides[i]} ${point}` });
            }
          }
        }
      } finally {
        animator.dispose(scene);
      }
    }

    asset.vrm.springBoneManager?.reset();
    const { scene, animator } = createAnimator(asset, manifest);
    try {
      animator.update(0, { clipId: 'idle' });
      const track = trackArms(asset);
      for (const target of transitionTargets) {
        const from = animator.activeClip;
        const result = { clip: target, depth: 0, phase: `${from} → ${target}` };
        transitions.push(result);
        const fadeSteps = Math.ceil(SHARED_VRMA_CLIPS[target].fadeSec / dt) + 2;
        for (let step = 0; step <= fadeSteps; step++) {
          animator.update(step === 0 ? 0 : dt, { clipId: target });
          track(`${result.phase} @ ${step}`);
          for (const arm of surface.sample(asset)) {
            for (const point of Object.values(arm))
              result.depth = Math.max(result.depth, surface.penetration(point));
          }
        }
        // 在动作中段再开始下一次淡化，覆盖抬手、俯身等与首帧差异较大的姿态。
        const middleStep = Math.floor((asset.clips.get(target)!.duration * 0.5) / dt);
        for (let step = fadeSteps; step < middleStep; step++) {
          animator.update(dt, { clipId: target });
          track(`${target} @ ${step * dt}s`);
        }
      }
    } finally {
      animator.dispose(scene);
    }

    if (report) {
      console.log(
        JSON.stringify({
          baseline: Boolean(baseline),
          results,
          transitions,
          halfPoses: Object.fromEntries(halfPoses),
        }),
      );
    }
    if (!baseline) {
      for (const { clip, depth, phase } of [...results, ...transitions]) {
        expect(depth, `${clip} @ ${phase}`).toBeLessThanOrEqual(tolerance);
      }
    }
  } finally {
    asset.dispose();
  }
}, 90_000);

it('缺少避裙配置时保持 Mixer 的手臂姿态', async () => {
  const manifest: PetManifest = { ...defaultPet.manifest, armClearance: undefined };
  expect(manifest.armClearance).toBeUndefined();
  const asset = await loadPet(manifest);
  const reference = await loadPet(manifest);
  const mixer = new THREE.AnimationMixer(reference.vrm.scene);
  try {
    for (const id of sharedClipIds) {
      const action = mixer.clipAction(reference.clips.get(id)!).play();
      const { scene: testScene, animator: testAnimator } = createAnimator(asset, manifest);
      try {
        const frames = Math.ceil((action.getClip().duration * 0.5) / dt);
        for (let frame = 0; frame <= frames; frame++) {
          const delta = frame === 0 ? 0 : dt;
          testAnimator.update(delta, { clipId: id });
          mixer.update(delta);
          for (const side of sides) {
            for (const bone of ['UpperArm', 'LowerArm'] as const) {
              const name = `${side}${bone}` as const;
              const actual = asset.vrm.humanoid.getNormalizedBoneNode(name)!.quaternion;
              const expected = reference.vrm.humanoid.getNormalizedBoneNode(name)!.quaternion;
              expect(actual.equals(expected), `${id} @ ${frame} ${name}`).toBe(true);
            }
          }
        }
      } finally {
        action.stop();
        testAnimator.dispose(testScene);
      }
    }
  } finally {
    asset.dispose();
    reference.dispose();
  }
});
