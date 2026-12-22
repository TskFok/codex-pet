import { parseHTML } from 'linkedom';
import * as THREE from 'three';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { vi } from 'vitest';
import { builtinPets } from '../../assets/builtin-pets';
import type { VrmClipId } from '../../assets/animations';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';
import { WorkScene3D } from './work-scene-3d';

const manifest = builtinPets.get('nero-padoru-3d')!.manifest;
const sides = ['left', 'right'] as const;
const bagBones = new Set(['bag_01', 'bag_02']);
const dt = 1 / 60;

beforeAll(() => {
  mockVrmAssetFetch();
  vi.stubGlobal('document', parseHTML('<html><body></body></html>').document);
});
afterAll(() => vi.unstubAllGlobals());

function skinnedMesh(scene: THREE.Object3D, name: string): THREE.SkinnedMesh {
  const mesh = scene.getObjectByName(name);
  expect(mesh).toBeInstanceOf(THREE.SkinnedMesh);
  return mesh as THREE.SkinnedMesh;
}

function weightedVertices(mesh: THREE.SkinnedMesh, threshold: number): Map<string, number[]> {
  const joints = mesh.geometry.getAttribute('skinIndex');
  const weights = mesh.geometry.getAttribute('skinWeight');
  const vertices = new Map<string, number[]>();
  for (let i = 0; i < joints.count; i++) {
    for (let slot = 0; slot < 4; slot++) {
      if (weights.getComponent(i, slot) <= threshold) continue;
      const name = mesh.skeleton.bones[joints.getComponent(i, slot)]!.name;
      const group = vertices.get(name) ?? [];
      group.push(i);
      vertices.set(name, group);
    }
  }
  return vertices;
}

function capeTriangles(mesh: THREE.SkinnedMesh) {
  const groups = weightedVertices(mesh, 0);
  const arms = new Set<number>();
  const cape = new Set<number>();
  for (const [name, vertices] of groups) {
    if (/(Shoulder|Arm|Hand)$/.test(name)) vertices.forEach((id) => arms.add(id));
    if (/^(hips|chest|upperChest|skirt_)/.test(name)) vertices.forEach((id) => cape.add(id));
  }
  const index = mesh.geometry.getIndex()!;
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < index.count; i += 3) {
    const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)] as [number, number, number];
    if (ids.every((id) => cape.has(id) && !arms.has(id))) triangles.push(ids);
  }
  return triangles;
}

it('圣诞尼禄的袖子和手套由双臂蒙皮，礼物袋独立绑定', async () => {
  const asset = await loadVrmAsset(manifest, `model:${manifest.id}`);
  try {
    const body = skinnedMesh(asset.root, 'Nero_Padoru_Mesh');
    const primary = weightedVertices(body, 0.5);
    const all = weightedVertices(body, 0);
    for (const side of sides) {
      for (const segment of ['Shoulder', 'UpperArm', 'LowerArm', 'Hand']) {
        const name = `${side}${segment}`;
        expect(primary.get(name)?.length, name).toBeGreaterThan(20);
      }
    }
    for (const bagBone of bagBones) expect(all.has(bagBone)).toBe(false);
    const bag = skinnedMesh(asset.root, 'Nero_GiftBag_Mesh');
    expect(new Set(weightedVertices(bag, 0).keys())).toEqual(bagBones);
  } finally {
    asset.dispose();
  }
}, 30_000);

async function withNero(
  run: (rig: {
    asset: Awaited<ReturnType<typeof loadVrmAsset>>;
    workScene: WorkScene3D;
    update: (clipId: VrmClipId, frames: number, entrance?: number) => void;
    resetWorkPose: () => void;
  }) => void,
) {
  const asset = await loadVrmAsset(manifest, `model:${manifest.id}`);
  const scene = new THREE.Scene();
  const workScene = new WorkScene3D();
  workScene.calibrate(asset.metrics, { petId: manifest.id });
  scene.add(asset.root, workScene.group);
  const animator = new VrmAnimator(asset, manifest, scene, undefined, workScene);
  try {
    run({
      asset,
      workScene,
      resetWorkPose: () => animator.resetWorkPose(),
      update(clipId, frames, entrance = clipId.startsWith('work-') ? 1 : 0) {
        const position = workScene.seatPosition.clone().multiplyScalar(entrance);
        const rotation = { x: 0, y: workScene.seatYaw * entrance, z: 0 };
        for (let i = 0; i < frames; i++) animator.update(dt, { clipId, position, rotation });
        scene.updateMatrixWorld(true);
      },
    });
  } finally {
    animator.dispose(scene);
    workScene.dispose();
    asset.dispose();
  }
}

it.each(['work-typing', 'work-sprint'] as const)(
  '圣诞尼禄在 %s 交替敲到键帽，手套始终在键盘上方',
  async (clip) => {
    await withNero(({ asset, workScene, update }) => {
      update('idle', 12);
      update('work-enter', 27);
      update(clip, 30);
      const mesh = skinnedMesh(asset.root, 'Nero_Padoru_Mesh');
      const vertices = weightedVertices(mesh, 0.85);
      const keyboard = workScene.keyboard;
      const keys = keyboard.children.flatMap((object) => {
        if (!(object instanceof THREE.Mesh) || !(object.geometry instanceof THREE.BoxGeometry))
          return [];
        const { width, height, depth } = object.geometry.parameters;
        if (width > 0.04) return [];
        return [
          {
            position: object.position,
            halfWidth: width / 2,
            halfDepth: depth / 2,
            halfHeight: height / 2,
          },
        ];
      });
      expect(keys).toHaveLength(24);
      const samples = sides.map(() => ({
        min: [] as number[],
        depth: [] as number[],
        keyGap: Infinity,
      }));
      const cape = capeTriangles(mesh);
      const points = new Map(cape.flat().map((id) => [id, new THREE.Vector3()]));
      expect(cape.length).toBeGreaterThan(500);
      const triangle = new THREE.Triangle();
      const palmBounds = new THREE.Box3();
      // 从键盘后沿往前检测同一高度的斗篷，键盘完全藏在网格内也会触发断言。
      const keyDeck = new THREE.Box3(
        new THREE.Vector3(-0.145, -0.008, -0.046),
        new THREE.Vector3(0.145, 0.006, 1),
      );
      const overlapsCape = (bounds: THREE.Box3) =>
        cape.some(([a, b, c]) =>
          bounds.intersectsTriangle(triangle.set(points.get(a)!, points.get(b)!, points.get(c)!)),
        );
      for (let frame = 0; frame < 66; frame++) {
        update(clip, 1);
        for (const [id, point] of points)
          keyboard.worldToLocal(mesh.localToWorld(mesh.getVertexPosition(id, point)));
        expect(overlapsCape(keyDeck), `第 ${frame} 帧斗篷与键盘重叠`).toBe(false);
        for (const [i, side] of sides.entries()) {
          const glove = vertices
            .get(`${side}Hand`)!
            .map((id) =>
              keyboard.worldToLocal(
                mesh.localToWorld(mesh.getVertexPosition(id, new THREE.Vector3())),
              ),
            );
          expect(
            overlapsCape(palmBounds.setFromPoints(glove)),
            `第 ${frame} 帧 ${side} 手套穿入斗篷`,
          ).toBe(false);
          const lowest = glove.reduce((bottom, point) => (point.y < bottom.y ? point : bottom));
          expect(Math.abs(lowest.x)).toBeLessThan(0.157);
          expect(lowest.z).toBeGreaterThan(-0.053);
          expect(lowest.z).toBeLessThan(0.053);
          expect(lowest.y).toBeGreaterThan(0.002);
          samples[i]!.min.push(lowest.y);
          samples[i]!.depth.push(lowest.z);
          let keyGap = Infinity;
          for (const point of glove) {
            for (const { position, halfWidth, halfDepth, halfHeight } of keys) {
              if (
                Math.abs(point.x - position.x) > halfWidth ||
                Math.abs(point.z - position.z) > halfDepth
              )
                continue;
              keyGap = Math.min(keyGap, point.y - position.y - halfHeight);
            }
          }
          expect(keyGap).toBeGreaterThan(-0.0015);
          samples[i]!.keyGap = Math.min(samples[i]!.keyGap, keyGap);
        }
      }
      for (const { min, depth, keyGap } of samples) {
        expect(Math.min(...min)).toBeLessThan(0.016);
        expect(Math.max(...min) - Math.min(...min)).toBeGreaterThan(0.016);
        expect(Math.max(...depth) - Math.min(...depth)).toBeGreaterThan(0.007);
        expect(keyGap).toBeLessThan(0.003);
      }
      const [left, right] = samples.map(({ min }) => min);
      expect(left!.some((y, i) => y < 0.016 && right![i]! - y > 0.013)).toBe(true);
      expect(right!.some((y, i) => y < 0.016 && left![i]! - y > 0.013)).toBe(true);
    });
  },
  30_000,
);

it('圣诞尼禄进出工位时平滑放下和收回礼物袋，地面上停止晃动', async () => {
  await withNero(({ asset, workScene, update, resetWorkPose }) => {
    const bag = skinnedMesh(asset.root, 'Nero_GiftBag_Mesh');
    const anchor = asset.root.getObjectByName('Nero_GiftBag_Anchor')!;
    const hand = asset.vrm.humanoid.getRawBoneNode('rightHand')!;
    const manager = asset.vrm.springBoneManager!;
    const isSimulated = () =>
      Array.from(manager.joints).some(({ bone }) => bagBones.has(bone.name));
    const handDistance = () =>
      anchor
        .getWorldPosition(new THREE.Vector3())
        .distanceTo(hand.getWorldPosition(new THREE.Vector3()));
    const bounds = () => new THREE.Box3().setFromObject(bag, true);
    const stoolObject = workScene.group.getObjectByName('work-stool')!;
    const stool = new THREE.Box3().setFromObject(stoolObject);
    const stoolSolids: { inverse: THREE.Matrix4; cylinder: THREE.CylinderGeometry }[] = [];
    stoolObject.traverse((object) => {
      if (object instanceof THREE.Mesh && object.geometry instanceof THREE.CylinderGeometry) {
        stoolSolids.push({
          inverse: object.matrixWorld.clone().invert(),
          cylinder: object.geometry,
        });
      }
    });
    const point = new THREE.Vector3();
    const local = new THREE.Vector3();
    function bagClearsStool() {
      for (let id = 0; id < bag.geometry.attributes.position!.count; id++) {
        bag.getVertexPosition(id, point).applyMatrix4(bag.matrixWorld);
        for (const { inverse, cylinder } of stoolSolids) {
          const { radiusTop, radiusBottom, height } = cylinder.parameters;
          local.copy(point).applyMatrix4(inverse);
          const t = local.y / height + 0.5;
          if (
            t > 0 &&
            t < 1 &&
            Math.hypot(local.x, local.z) < THREE.MathUtils.lerp(radiusBottom, radiusTop, t)
          ) {
            return false;
          }
        }
      }
      return true;
    }
    update('idle', 18);
    expect(handDistance()).toBeLessThan(0.055);
    expect(isSimulated()).toBe(true);
    let previous = anchor.getWorldPosition(new THREE.Vector3());
    for (let i = 0; i < 27; i++) {
      update('work-enter', 1, 1 - (1 - (i + 1) / 27) ** 3);
      const point = anchor.getWorldPosition(new THREE.Vector3());
      expect(point.distanceTo(previous)).toBeLessThan(0.08);
      expect(bounds().min.y).toBeGreaterThan(-0.005);
      expect(bagClearsStool(), `放下礼物袋的第 ${i} 帧`).toBe(true);
      previous = point;
    }
    const parked = bounds();
    for (const clip of ['work-typing', 'work-sprint', 'work-think', 'work-confirm'] as const) {
      update(clip, 39);
      const box = bounds();
      expect(box.min.y).toBeCloseTo(0, 3);
      expect(box.intersectsBox(stool)).toBe(false);
      expect(handDistance()).toBeGreaterThan(0.12);
      expect(box.min.distanceTo(parked.min)).toBeLessThan(0.0001);
      expect(box.max.distanceTo(parked.max)).toBeLessThan(0.0001);
      expect(isSimulated()).toBe(false);
    }
    for (let i = 0; i < 23; i++) {
      update('work-exit', 1, 1 - (i + 1) / 23);
      const point = anchor.getWorldPosition(new THREE.Vector3());
      expect(point.distanceTo(previous)).toBeLessThan(0.08);
      expect(bounds().min.y).toBeGreaterThan(-0.005);
      expect(bagClearsStool(), `收回礼物袋的第 ${i} 帧`).toBe(true);
      previous = point;
    }
    for (const clip of ['idle', 'running', 'waving', 'jumping'] as const) {
      update(clip, 30);
      expect(handDistance()).toBeLessThan(0.055);
      expect(manager.joints.size).toBe(13);
      expect(isSimulated()).toBe(true);
    }
    // 工作状态被拖拽等动作直接打断时，也要归还并恢复弹簧。
    update('work-sprint', 36);
    expect(isSimulated()).toBe(false);
    update('drag-dangle', 36);
    expect(handDistance()).toBeLessThan(0.055);
    expect(isSimulated()).toBe(true);
    // 隐藏期间没有动画帧。重新显示后应当从手边开始放袋。
    update('work-typing', 36);
    resetWorkPose();
    expect(manager.joints.size).toBe(13);
    update('work-enter', 1, 0);
    expect(handDistance()).toBeLessThan(0.055);
  });
}, 30_000);
