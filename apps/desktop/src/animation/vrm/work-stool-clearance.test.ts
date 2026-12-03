import { parseHTML } from 'linkedom';
import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { VrmClipId } from '../../assets/animations';
import { builtinPets, defaultPet } from '../../assets/builtin-pets';
import { WORK_CYCLE_MS, WORK_ENTER_MS, WorkChoreographer, type WorkPhase } from '../work-action';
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
const regions = ['skirt', 'hips', 'thigh', 'shin', 'foot', 'tail'] as const;

beforeAll(() => {
  mockVrmAssetFetch();
  vi.stubGlobal('document', parseHTML('<html><body></body></html>').document);
});
afterAll(() => vi.unstubAllGlobals());

function lowerBodyVertices(root: THREE.Object3D) {
  const parts: { mesh: THREE.SkinnedMesh; vertices: { index: number; mask: number }[] }[] = [];
  root.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh) || /facial/i.test(mesh.name)) return;
    const boneMasks = mesh.skeleton.bones.map(({ name }) =>
      [/skirt/i, /^hips$/i, /upperleg/i, /lowerleg/i, /foot|toes/i, /tail/i]
        .reduce((mask, pattern, region) => mask | (pattern.test(name) ? 1 << region : 0), 0));
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const vertices = [];
    for (let index = 0; index < joints.count; index++) {
      let mask = 0;
      for (let slot = 0; slot < 4; slot++) {
        if (weights.getComponent(index, slot) > 0) mask |= boneMasks[joints.getComponent(index, slot)];
      }
      if (mask) vertices.push({ index, mask });
    }
    parts.push({ mesh, vertices });
  });
  return parts;
}

function stoolSolids(scene: WorkScene3D) {
  const stool = scene.group.getObjectByName('work-stool')!;
  const seat = stool.children.find((child) => child instanceof THREE.Group)!;
  const stem = stool.children.find((child) =>
    child instanceof THREE.Mesh && child.geometry instanceof THREE.CylinderGeometry && child.geometry.parameters.height === 1)!;
  const ring = stool.children.find((child) =>
    child instanceof THREE.Mesh && child.geometry instanceof THREE.TorusGeometry)!;

  return [...seat.children, stem, ring].map((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) throw new Error('工位缺少碰撞检测网格');
    const inverse = new THREE.Matrix4();
    const point = new THREE.Vector3();
    const geometry = mesh.geometry;
    if (geometry instanceof THREE.CylinderGeometry) {
      // 圆形截面包含实际的多边形截面，为碰撞检查提供外包体。
      const { height, radiusTop, radiusBottom } = geometry.parameters;
      return {
        mesh, inverse,
        part: mesh === stem ? 'stem' : 'seat',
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
      mesh, inverse, part: 'ring',
      depth(vertex: THREE.Vector3) {
        point.copy(vertex).applyMatrix4(inverse);
        if (Math.abs(point.z) >= outerTube) return 0;
        return outerTube - Math.hypot(point.z, Math.hypot(point.x, point.y) - radius);
      },
    };
  });
}

it.each([30, 60])('真实 ChatGPT娘以 %i FPS 连续工作两轮时，裙摆、髋部、双腿与龙尾均避开高脚凳', async (fps) => {
  const { manifest, poseCorrectives } = builtinPets.get('chatgpt-dragon-3d')!;
  const asset = await loadVrmAsset(manifest, `model:${manifest.id}`);
  const scene = new THREE.Scene();
  const workScene = new WorkScene3D();
  scene.add(asset.root, workScene.group);
  const animator = new VrmAnimator(asset, manifest, scene, poseCorrectives);
  try {
    const metrics = asset.metrics!;
    const calibration = workScene.calibrate(metrics, { hasPoseCorrectives: Boolean(poseCorrectives?.correctives.length) });
    expect(calibration.keyboardTopY).toBeLessThanOrEqual(calibration.seatedChestY - 0.04);
    expect(calibration.screenCenter.x).toBeLessThan(calibration.seatPosition.x - 0.35);
    const solids = stoolSolids(workScene);
    workScene.group.updateMatrixWorld(true);
    for (const { inverse, mesh } of solids) inverse.copy(mesh.matrixWorld).invert();
    const stoolBounds = new THREE.Box3().setFromObject(workScene.group.getObjectByName('work-stool')!);
    const parts = lowerBodyVertices(asset.root);
    for (const [index, region] of regions.entries()) {
      expect(parts.some(({ vertices }) => vertices.some(({ mask }) => mask & (1 << index))), region).toBe(true);
    }

    const work = new WorkChoreographer();
    work.start(0);
    const point = new THREE.Vector3();
    const penetrations = new Map<string, { count: number; maxDepth: number; at: number; point: number[] }>();
    const sampledPhases = new Set<VrmClipId>();
    const options = { hasLookDirections: true, availableStates: new Set(['running', 'review']) };
    const dt = 1 / fps;
    animator.update(dt, { clipId: 'idle' });
    for (let step = 0; step * 1000 / fps < WORK_ENTER_MS + 2 * WORK_CYCLE_MS; step++) {
      const ms = step * 1000 / fps;
      const frame = work.update(ms, options);
      const clipId = clips[frame.phase];
      const { x, y, z } = workScene.seatPosition;
      animator.update(dt, {
        clipId,
        position: { x: x * frame.entrance, y: y * frame.entrance, z: z * frame.entrance },
        rotation: { x: 0, y: workScene.seatYaw * frame.entrance, z: 0 },
        lookActive: true,
        ...workScene.getLookDirection(frame.lookTarget, frame.phaseMs),
        expression: frame.expression,
        expressionWeight: frame.expressionWeight,
      });
      if (frame.entrance < 1) continue;

      sampledPhases.add(clipId);
      workScene.update(frame, ms);
      asset.root.updateMatrixWorld(true);
      for (const { mesh, vertices } of parts) {
        for (const { index, mask } of vertices) {
          mesh.getVertexPosition(index, point).applyMatrix4(mesh.matrixWorld);
          if (!stoolBounds.containsPoint(point)) continue;
          for (const solid of solids) {
            const depth = solid.depth(point);
            if (depth <= 0) continue;
            for (const [regionIndex, region] of regions.entries()) {
              if (!(mask & (1 << regionIndex))) continue;
              const key = `${clipId}/${solid.part}/${region}`;
              const hit = penetrations.get(key);
              if (!hit || depth > hit.maxDepth) {
                penetrations.set(key, { count: (hit?.count ?? 0) + 1, maxDepth: depth, at: ms, point: point.toArray() });
              } else {
                hit.count++;
              }
            }
          }
        }
      }
    }
    expect([...sampledPhases]).toEqual(['work-typing', 'work-sprint', 'work-think', 'work-confirm']);
    expect(Object.fromEntries(penetrations)).toEqual({});
    expect(metrics.lowerGarmentDrop).toBeCloseTo(0.193, 2);
    expect(metrics.lowerGarmentRadius).toBeGreaterThan(0.1);
    expect(metrics.hasTail).toBe(true);
  } finally {
    animator.dispose(scene);
    workScene.dispose();
    asset.dispose();
  }
}, 30_000);

it.each([defaultPet, builtinPets.get('chibi-starter-vrm')!])(
  '$manifest.name 保持原有常规坐姿标定',
  async ({ manifest, poseCorrectives }) => {
    const asset = await loadVrmAsset(manifest, `model:${manifest.id}`);
    const workScene = new WorkScene3D();
    try {
      const { lowerGarmentDrop, lowerGarmentRadius, hasTail, ...boneMetrics } = asset.metrics!;
      const base = workScene.calibrate(boneMetrics);
      const calibrated = workScene.calibrate(asset.metrics, { hasPoseCorrectives: Boolean(poseCorrectives?.correctives.length) });
      expect(calibrated).toEqual(base);
      expect(calibrated.seatPosition.y).toBeLessThanOrEqual(0.14);
      expect(calibrated.keyboardTopY).toBeLessThanOrEqual(calibrated.seatedChestY - 0.04);
      expect(calibrated.screenCenter.x).toBeLessThan(calibrated.seatPosition.x - 0.35);
      expect(calibrated.stoolTopY).toBe(THREE.MathUtils.clamp(calibrated.seatedHipsY - 0.016, 0.22, 0.46));
      const stool = workScene.group.getObjectByName('work-stool')!;
      expect(stool.position.x).toBe(calibrated.seatPosition.x + 0.01);
      expect(stool.position.z).toBe(calibrated.seatPosition.z - 0.03);
      const ring = stoolSolids(workScene).find(({ part }) => part === 'ring')!.mesh;
      expect(ring.position.y).toBe(0.11);
      if (!poseCorrectives) expect({ lowerGarmentDrop, lowerGarmentRadius, hasTail }).toEqual({
        lowerGarmentDrop: 0,
        lowerGarmentRadius: 0,
        hasTail: false,
      });
    } finally {
      workScene.dispose();
      asset.dispose();
    }
  },
);
