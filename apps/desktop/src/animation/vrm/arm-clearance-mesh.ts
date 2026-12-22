import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';

export interface MeshProbe {
  mesh: THREE.SkinnedMesh;
  index: number;
  point: THREE.Vector3;
}

export function sampleMeshProbe(probe: MeshProbe, hipsInverse: THREE.Matrix4): void {
  const { mesh, index, point } = probe;
  mesh.getVertexPosition(index, point).applyMatrix4(mesh.matrixWorld).applyMatrix4(hipsInverse);
}

export function selectForearmProbes(
  vrm: VRM,
  lowerArm: THREE.Object3D,
  hand: THREE.Object3D,
): MeshProbe[] {
  const probes: MeshProbe[] = [];
  const elbow = lowerArm.getWorldPosition(new THREE.Vector3());
  const armAxis = hand.getWorldPosition(new THREE.Vector3()).sub(elbow);
  const length = armAxis.length();
  if (length === 0) return probes;
  armAxis.divideScalar(length);
  const point = new THREE.Vector3();
  const directions = [-1, 0, 1].flatMap((x) =>
    [-1, 0, 1].flatMap((y) =>
      [-1, 0, 1].flatMap((z) => (x || y || z ? [new THREE.Vector3(x, y, z)] : [])),
    ),
  );

  vrm.scene.traverse((mesh) => {
    if (!(mesh instanceof THREE.SkinnedMesh)) return;
    const bones: readonly THREE.Object3D[] = mesh.skeleton.bones;
    const lowerSlot = bones.indexOf(lowerArm);
    const handSlot = bones.indexOf(hand);
    if (lowerSlot < 0 || handSlot < 0) return;
    const position = mesh.geometry.getAttribute('position');
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    if (!position || !joints || !weights) return;

    // 沿前臂分段，保留各方向最靠外的顶点，覆盖腕部和爪尖的实际厚度。
    const extremes = new Map<number, { index: number; projection: number }>();
    for (let i = 0; i < position.count; i++) {
      let weight = 0;
      for (let j = 0; j < 4; j++) {
        const slot = joints.getComponent(i, j);
        if (slot === lowerSlot || slot === handSlot) weight += weights.getComponent(i, j);
      }
      if (weight < 0.8) continue;
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).sub(elbow);
      const segment = Math.floor((4 * point.dot(armAxis)) / length);
      directions.forEach((direction, axis) => {
        const key = segment * directions.length + axis;
        const projection = point.dot(direction);
        if (projection > (extremes.get(key)?.projection ?? -Infinity)) {
          extremes.set(key, { index: i, projection });
        }
      });
    }
    for (const index of new Set(Array.from(extremes.values(), ({ index }) => index))) {
      probes.push({ mesh, index, point: new THREE.Vector3() });
    }
  });
  return probes;
}

export const TORSO_BONES = ['hips', 'spine', 'chest', 'neck', 'head'] as const;
const SECTORS = 16;
const BODY_WEIGHT = 0.75;

export class SkinnedTorsoEnvelope {
  readonly anchors: MeshProbe[] = [];
  private readonly bounds = new THREE.Box3();
  private readonly directions: THREE.Vector3[] = [];
  private readonly supports: Float64Array;

  constructor(
    vrm: VRM,
    hips: THREE.Object3D,
    bottom: number,
    top: number,
    skirtBones: readonly THREE.Object3D[] = [],
  ) {
    const hipsInverse = hips.matrixWorld.clone().invert();
    const torsoBones = new Set<THREE.Object3D | null>([
      ...TORSO_BONES.map((name) => vrm.humanoid.getRawBoneNode(name)),
      ...skirtBones,
    ]);
    const point = new THREE.Vector3();
    for (const y of [0, -0.3, 0.3, -0.6, 0.6, -0.87, 0.87, -1, 1]) {
      const count = Math.abs(y) === 1 ? 1 : SECTORS;
      for (let i = 0; i < count; i++) {
        const angle = (2 * Math.PI * i) / count;
        const radius = Math.sqrt(1 - y * y);
        this.directions.push(
          new THREE.Vector3(radius * Math.cos(angle), y, radius * Math.sin(angle)),
        );
      }
    }

    this.supports = new Float64Array(this.directions.length);
    vrm.scene.traverse((mesh) => {
      if (!(mesh instanceof THREE.SkinnedMesh)) return;
      const torsoSlots = new Set(
        mesh.skeleton.bones.flatMap((bone, i) => (torsoBones.has(bone) ? [i] : [])),
      );
      if (!torsoSlots.size) return;
      const position = mesh.geometry.getAttribute('position');
      const joints = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      if (!position || !joints || !weights) return;

      // 从每个高度和方位选一个表面顶点，避免将腿、尾和手臂纳入躯干包络。
      const toHips = new THREE.Matrix4().multiplyMatrices(hipsInverse, mesh.matrixWorld);
      const extremes = new Map<number, { index: number; radiusSq: number }>();
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(toHips);
        if (point.y < bottom || point.y > top) continue;
        let weight = 0;
        for (let j = 0; j < 4; j++) {
          if (torsoSlots.has(joints.getComponent(i, j))) weight += weights.getComponent(i, j);
        }
        if (weight < BODY_WEIGHT) continue;

        const height = Math.floor((point.y - bottom) * 12);
        const sector =
          Math.floor(((Math.atan2(point.z, point.x) + Math.PI) / (2 * Math.PI)) * SECTORS) %
          SECTORS;
        const key = height * SECTORS + sector;
        const radiusSq = point.x * point.x + point.z * point.z;
        if (radiusSq > (extremes.get(key)?.radiusSq ?? -Infinity))
          extremes.set(key, { index: i, radiusSq });
      }
      for (const { index } of extremes.values())
        this.anchors.push({ mesh, index, point: new THREE.Vector3() });
    });
  }

  sample(hipsInverse: THREE.Matrix4): void {
    this.bounds.makeEmpty();
    this.supports.fill(-Infinity);
    for (const anchor of this.anchors) {
      sampleMeshProbe(anchor, hipsInverse);
      this.bounds.expandByPoint(anchor.point);
      for (let i = 0; i < this.directions.length; i++) {
        this.supports[i] = Math.max(this.supports[i]!, this.directions[i]!.dot(anchor.point));
      }
    }
  }

  penetration(point: THREE.Vector3, margin: number, normal?: THREE.Vector3): number {
    const { min, max } = this.bounds;
    if (
      point.x < min.x - margin ||
      point.x > max.x + margin ||
      point.y < min.y - margin ||
      point.y > max.y + margin ||
      point.z < min.z - margin ||
      point.z > max.z + margin
    )
      return 0;

    let depth = Infinity;
    let axis = 0;
    for (let i = 0; i < this.directions.length; i++) {
      const separation = this.supports[i]! + margin - this.directions[i]!.dot(point);
      if (separation <= 0) return 0;
      if (separation < depth) {
        depth = separation;
        axis = i;
      }
    }
    normal?.copy(this.directions[axis]!);
    return depth;
  }
}
