import { parseHTML } from 'linkedom';
import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { VrmClipId } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import type { PetAsset } from '../../types';
import {
  WORK_CYCLE_MS,
  WORK_ENTER_MS,
  WORK_EXIT_MS,
  WorkChoreographer,
  type WorkPhase,
} from '../work-action';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';
import { WorkScene3D } from './work-scene-3d';

const clips = {
  enter: 'work-enter',
  typing: 'work-typing',
  sprint: 'work-sprint',
  thinking: 'work-think',
  confirm: 'work-confirm',
  exit: 'work-exit',
} satisfies Record<WorkPhase, VrmClipId>;
const regions = ['skirt', 'hips', 'torso', 'thigh', 'shin', 'foot', 'tail'] as const;

beforeAll(() => {
  mockVrmAssetFetch();
  vi.stubGlobal('document', parseHTML('<html><body></body></html>').document);
});
afterAll(() => vi.unstubAllGlobals());

interface LowerBodyMorph {
  index: number;
  vertices: Uint32Array;
  deltas: Float32Array;
}

class LowerBodyPart {
  readonly masks: Uint8Array;
  private readonly basePositions: Float32Array;
  private readonly workPositions?: Float32Array;
  private readonly skinBones: Uint16Array;
  private readonly skinWeights: Float32Array;
  private readonly skinCounts: Uint8Array;
  private readonly usedBones: Uint16Array;
  private readonly boneMatrices: Float32Array;
  private readonly morphs: LowerBodyMorph[] = [];
  private readonly boneMatrix = new THREE.Matrix4();
  private readonly worldFromBindInv = new THREE.Matrix4();

  constructor(
    readonly mesh: THREE.SkinnedMesh,
    vertexIds: number[],
    masks: number[],
  ) {
    const vertexCount = vertexIds.length;
    this.masks = Uint8Array.from(masks);
    this.basePositions = new Float32Array(vertexCount * 3);
    this.skinBones = new Uint16Array(vertexCount * 4);
    this.skinWeights = new Float32Array(vertexCount * 4);
    this.skinCounts = new Uint8Array(vertexCount);

    const positionAttr = mesh.geometry.getAttribute('position');
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const usedBoneMap = new Map<number, number>();
    const usedBones: number[] = [];

    for (let i = 0; i < vertexCount; i++) {
      const v = vertexIds[i]!;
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

    // 预提取影响下身顶点的形态键稀疏增量，跳过与下身无关的面部形态键。
    const morphPosition = mesh.geometry.morphAttributes.position;
    if (morphPosition) {
      const relative = mesh.geometry.morphTargetsRelative;
      for (let m = 0; m < morphPosition.length; m++) {
        const attr = morphPosition[m]!;
        const affected: number[] = [];
        const deltas: number[] = [];
        for (let i = 0; i < vertexCount; i++) {
          const v = vertexIds[i]!;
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
      if (this.morphs.length > 0) {
        this.workPositions = new Float32Array(vertexCount * 3);
      }
    }
  }

  forEachInBounds(
    bounds: THREE.Box3,
    point: THREE.Vector3,
    visitor: (point: THREE.Vector3, mask: number) => void,
  ): void {
    // 按骨骼预计算蒙皮矩阵，与 SkinnedMesh.getVertexPosition + matrixWorld 数学等价。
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
    if (influences && this.workPositions && this.morphs.length > 0) {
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

    this.worldFromBindInv.multiplyMatrices(this.mesh.matrixWorld, this.mesh.bindMatrixInverse);
    const fe = this.worldFromBindInv.elements;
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

    const minX = bounds.min.x,
      minY = bounds.min.y,
      minZ = bounds.min.z;
    const maxX = bounds.max.x,
      maxY = bounds.max.y,
      maxZ = bounds.max.z;
    const skinCounts = this.skinCounts;
    const skinWeights = this.skinWeights;
    const skinBones = this.skinBones;
    const masks = this.masks;

    for (let i = 0; i < skinCounts.length; i++) {
      const p = i * 3;
      const px = source[p]!;
      const py = source[p + 1]!;
      const pz = source[p + 2]!;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      const skinOffset = i * 4;
      const count = skinCounts[i]!;
      for (let k = 0; k < count; k++) {
        const w = skinWeights[skinOffset + k]!;
        const m = skinBones[skinOffset + k]! * 12;
        sx += (bm[m]! * px + bm[m + 1]! * py + bm[m + 2]! * pz + bm[m + 3]!) * w;
        sy += (bm[m + 4]! * px + bm[m + 5]! * py + bm[m + 6]! * pz + bm[m + 7]!) * w;
        sz += (bm[m + 8]! * px + bm[m + 9]! * py + bm[m + 10]! * pz + bm[m + 11]!) * w;
      }
      const wy = f1 * sx + f5 * sy + f9 * sz + f13;
      if (!(wy >= minY && wy <= maxY)) continue;
      const wx = f0 * sx + f4 * sy + f8 * sz + f12;
      if (!(wx >= minX && wx <= maxX)) continue;
      const wz = f2 * sx + f6 * sy + f10 * sz + f14;
      if (!(wz >= minZ && wz <= maxZ)) continue;
      point.set(wx, wy, wz);
      visitor(point, masks[i]!);
    }
  }
}

function lowerBodyVertices(root: THREE.Object3D, includeAllVertices: boolean): LowerBodyPart[] {
  const parts: LowerBodyPart[] = [];
  root.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh) || (!includeAllVertices && /facial/i.test(mesh.name)))
      return;
    const boneMasks = mesh.skeleton.bones.map(({ name }) =>
      [/skirt/i, /^hips$/i, /spine|chest/i, /upperleg/i, /lowerleg/i, /foot|toes/i, /tail/i].reduce(
        (mask, pattern, region) => mask | (pattern.test(name) ? 1 << region : 0),
        0,
      ),
    );
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    if (!joints || !weights) return;
    const vertexIds: number[] = [];
    const masks: number[] = [];
    for (let index = 0; index < joints.count; index++) {
      let mask = 0;
      for (let slot = 0; slot < 4; slot++) {
        if (weights.getComponent(index, slot) > 0)
          mask |= boneMasks[joints.getComponent(index, slot)]!;
      }
      if (mask || includeAllVertices) {
        vertexIds.push(index);
        masks.push(mask);
      }
    }
    if (vertexIds.length > 0) parts.push(new LowerBodyPart(mesh, vertexIds, masks));
  });
  return parts;
}

function stoolSolids(scene: WorkScene3D) {
  const stool = scene.group.getObjectByName('work-stool')!;
  const seat = stool.children.find((child) => child instanceof THREE.Group)!;
  const base = stool.children.find(
    (child) =>
      child instanceof THREE.Mesh &&
      child.geometry instanceof THREE.CylinderGeometry &&
      child.geometry.parameters.height !== 1,
  )!;
  const stem = stool.children.find(
    (child) =>
      child instanceof THREE.Mesh &&
      child.geometry instanceof THREE.CylinderGeometry &&
      child.geometry.parameters.height === 1,
  )!;
  const ring = stool.children.find(
    (child) => child instanceof THREE.Mesh && child.geometry instanceof THREE.TorusGeometry,
  )!;

  return [...seat.children, base, stem, ring].map((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) throw new Error('工位缺少碰撞检测网格');
    const inverse = new THREE.Matrix4();
    const point = new THREE.Vector3();
    const geometry = mesh.geometry;
    if (geometry instanceof THREE.CylinderGeometry) {
      // 圆形截面包含实际的多边形截面，为碰撞检查提供外包体。
      const { height, radiusTop, radiusBottom } = geometry.parameters;
      return {
        mesh,
        inverse,
        part: mesh === base ? 'base' : mesh === stem ? 'stem' : 'seat',
        depth(vertex: THREE.Vector3) {
          point.copy(vertex).applyMatrix4(inverse);
          const cap = height / 2 - Math.abs(point.y);
          if (cap <= 0) return cap;
          const radius = THREE.MathUtils.lerp(radiusBottom, radiusTop, point.y / height + 0.5);
          return Math.min(cap, radius - Math.hypot(point.x, point.z));
        },
      };
    }
    if (!(geometry instanceof THREE.TorusGeometry)) throw new Error('工位缺少脚踏环');
    const { radius, tube, tubularSegments } = geometry.parameters;
    // 加上环形中心线的弦高，使解析圆环包住实际多边形圆环。
    const outerTube = tube + radius * (1 - Math.cos(Math.PI / tubularSegments));
    return {
      mesh,
      inverse,
      part: 'ring',
      depth(vertex: THREE.Vector3) {
        point.copy(vertex).applyMatrix4(inverse);
        if (Math.abs(point.z) >= outerTube) return 0;
        return outerTube - Math.hypot(point.z, Math.hypot(point.x, point.y) - radius);
      },
    };
  });
}

async function expectWorkStoolClearance(
  { manifest, poseCorrectives }: Pick<PetAsset, 'manifest' | 'poseCorrectives'>,
  fps: number,
  expectedRegions: readonly (typeof regions)[number][],
  { requireVerticalClearance = false, includeTransitions = false } = {},
) {
  const asset = await loadVrmAsset(manifest, `model:${manifest.id}`);
  const scene = new THREE.Scene();
  const workScene = new WorkScene3D();
  scene.add(asset.root, workScene.group);
  const animator = new VrmAnimator(asset, manifest, scene, poseCorrectives, workScene);
  try {
    const metrics = asset.metrics!;
    const calibration = workScene.calibrate(metrics, {
      hasPoseCorrectives: Boolean(poseCorrectives?.correctives.length),
      petId: manifest.id,
    });
    expect(calibration.keyboardTopY).toBeLessThanOrEqual(calibration.seatedChestY - 0.04);
    expect(calibration.screenCenter.x).toBeLessThan(calibration.seatPosition.x - 0.35);
    const solids = stoolSolids(workScene);
    const stool = workScene.group.getObjectByName('work-stool')!;
    const parts = lowerBodyVertices(asset.root, requireVerticalClearance);
    for (const [index, region] of regions.entries()) {
      expect(
        parts.some(({ masks }) => masks.some((mask) => mask & (1 << index))),
        region,
      ).toBe(expectedRegions.includes(region));
    }

    const work = new WorkChoreographer();
    work.start(0);
    const point = new THREE.Vector3();
    const penetrations = new Map<
      string,
      { count: number; maxDepth: number; at: number; point: number[] }
    >();
    // 宽躯干标定将整套凳体放在角色下方。逐帧验证整个网格与凳体上下分离，覆盖三角面内部。
    const bounds = new THREE.Box3();
    let verticesAtOrBelowStool = 0;
    const sampledPhases = new Set<VrmClipId>();
    const options = { hasLookDirections: true, availableStates: new Set(['running', 'review']) };
    const dt = 1 / fps;
    animator.update(dt, { clipId: 'idle' });
    const cycleEnd = WORK_ENTER_MS + 2 * WORK_CYCLE_MS;
    const end = cycleEnd + (includeTransitions ? WORK_EXIT_MS : 0);
    for (let step = 0; (step * 1000) / fps < end; step++) {
      const ms = (step * 1000) / fps;
      if (ms >= cycleEnd && !work.isExiting) expect(work.beginExit(cycleEnd)).toBe(true);
      const frame = ms < cycleEnd ? work.update(ms, options) : work.sampleExit(ms)!;
      const clipId = clips[frame.phase];
      const { x, y, z } = workScene.seatPosition;
      workScene.update(frame, ms);
      animator.update(dt, {
        clipId,
        position: { x: x * frame.entrance, y: y * frame.entrance, z: z * frame.entrance },
        rotation: { x: 0, y: workScene.seatYaw * frame.entrance, z: 0 },
        lookActive: true,
        ...workScene.getLookDirection(frame.lookTarget, frame.phaseMs),
        expression: frame.expression,
        expressionWeight: frame.expressionWeight,
      });
      if (!workScene.group.visible || (!includeTransitions && frame.entrance < 1)) continue;

      sampledPhases.add(clipId);
      if (includeTransitions) expect(stool.visible).toBe(frame.entrance >= 1);
      if (!stool.visible) continue;
      workScene.group.updateMatrixWorld(true);
      for (const { inverse, mesh } of solids) inverse.copy(mesh.matrixWorld).invert();
      bounds.setFromObject(stool);
      if (requireVerticalClearance) {
        bounds.min.set(-Infinity, -Infinity, -Infinity);
        bounds.max.x = bounds.max.z = Infinity;
      }
      asset.root.updateMatrixWorld(true);
      for (const part of parts) {
        part.forEachInBounds(bounds, point, (vertex, mask) => {
          if (requireVerticalClearance) verticesAtOrBelowStool++;
          for (const solid of solids) {
            const depth = solid.depth(vertex);
            if (depth <= 0) continue;
            for (const [regionIndex, region] of regions.entries()) {
              if (!(mask & (1 << regionIndex))) continue;
              const key = `${clipId}/${solid.part}/${region}`;
              const hit = penetrations.get(key);
              if (!hit || depth > hit.maxDepth) {
                penetrations.set(key, {
                  count: (hit?.count ?? 0) + 1,
                  maxDepth: depth,
                  at: ms,
                  point: vertex.toArray(),
                });
              } else {
                hit.count++;
              }
            }
          }
        });
      }
    }
    const seatedClips = ['work-typing', 'work-sprint', 'work-think', 'work-confirm'];
    expect([...sampledPhases]).toEqual(
      includeTransitions ? ['work-enter', ...seatedClips, 'work-exit'] : seatedClips,
    );
    expect(Object.fromEntries(penetrations)).toEqual({});
    if (requireVerticalClearance) expect(verticesAtOrBelowStool).toBe(0);
    return metrics;
  } finally {
    animator.dispose(scene);
    workScene.dispose();
    asset.dispose();
  }
}

it.each([30, 60])(
  '真实 ChatGPT娘以 %i FPS 连续工作两轮时，裙摆、髋部、双腿与龙尾均避开高脚凳',
  async (fps) => {
    const metrics = await expectWorkStoolClearance(
      builtinPets.get('chatgpt-dragon-3d')!,
      fps,
      regions,
    );
    expect(metrics.lowerGarmentDrop).toBeCloseTo(0.193, 2);
    expect(metrics.lowerGarmentRadius).toBeGreaterThan(0.1);
    expect(metrics.hasTail).toBe(true);
  },
  60_000,
);

it('真实圣诞尼禄连续工作两轮时，新裙摆和双腿避开高脚凳', async () => {
  await expectWorkStoolClearance(builtinPets.get('nero-padoru-3d')!, 60, regions.slice(0, -1));
}, 60_000);

it.each([30, 60])(
  '真实 deepseek 以 %i FPS 连续工作两轮时，裙摆和鲸尾均避开高脚凳',
  async (fps) => {
    const metrics = await expectWorkStoolClearance(builtinPets.get('deep-3d')!, fps, regions, {
      includeTransitions: true,
    });
    expect(metrics.lowerGarmentDrop).toBeGreaterThan(0.12);
    expect(metrics.lowerGarmentRadius).toBeGreaterThan(0.1);
    expect(metrics.hasTail).toBe(true);
  },
  60_000,
);
