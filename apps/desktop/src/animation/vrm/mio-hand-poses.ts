import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';

interface HandMorph {
  positions: THREE.BufferAttribute;
  normals: THREE.BufferAttribute;
}

const { degToRad, smoothstep } = THREE.MathUtils;
const curlAxis = new THREE.Vector3(0, 0, 1);

function newMorph(name: string, count: number): HandMorph {
  const positions = new THREE.Float32BufferAttribute(count * 3, 3);
  const normals = new THREE.Float32BufferAttribute(count * 3, 3);
  positions.name = normals.name = name;
  return { positions, normals };
}

function actionWeight(
  action: THREE.AnimationAction | undefined,
  envelope: (u: number) => number,
): number {
  return action?.isScheduled()
    ? action.getEffectiveWeight() * envelope(action.time / action.getClip().duration)
    : 0;
}

function fluteGrip(u: number): number {
  const hold = smoothstep(u, 0.1, 0.24) * (1 - smoothstep(u, 0.71, 0.9));
  return hold * (0.91 + 0.09 * Math.sin(6 * Math.PI * u - 0.5));
}

function diaryGrip(u: number): number {
  return smoothstep(u, 0.06, 0.18) * (1 - smoothstep(u, 0.78, 0.91));
}

export class MioHandPoses {
  private constructor(
    private readonly influences: number[],
    private readonly fluteIndex: number,
  ) {}

  static attach(vrm: VRM): MioHandPoses | undefined {
    const { humanoid } = vrm;
    const left = humanoid.getRawBoneNode('leftHand');
    const right = humanoid.getRawBoneNode('rightHand');
    if (
      !(left instanceof THREE.Bone) ||
      !(right instanceof THREE.Bone) ||
      humanoid.getRawBoneNode('rightIndexProximal')
    )
      return;

    let poses: MioHandPoses | undefined;
    vrm.scene.traverse((mesh) => {
      if (poses || !(mesh instanceof THREE.SkinnedMesh)) return;
      const { position, normal, skinIndex, skinWeight } = mesh.geometry.attributes;
      const morphs = mesh.geometry.morphAttributes;
      if (!normal || !morphs.position || !morphs.normal || !mesh.geometry.morphTargetsRelative)
        return;
      const leftIndex = mesh.skeleton.bones.indexOf(left);
      const rightIndex = mesh.skeleton.bones.indexOf(right);
      if (leftIndex < 0 || rightIndex < 0) return;

      const flute = newMorph('Mio.fluteGrip', position.count);
      const diary = newMorph('Mio.diaryGrip', position.count);
      const leftWrist = left.getWorldPosition(new THREE.Vector3());
      const rightWrist = right.getWorldPosition(new THREE.Vector3());
      const toLocal = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
      const normalToWorld = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      const normalToLocal = normalToWorld.clone().invert();
      const point = new THREE.Vector3();
      const baseNormal = new THREE.Vector3();
      const delta = new THREE.Vector3();
      const bentNormal = new THREE.Vector3();
      let affected = false;

      // Mio 的手指都蒙皮到手腕。按静止手掌的米制坐标塑形，腕部和袖口保持原来的蒙皮。
      for (let i = 0; i < position.count; i++) {
        const joint = skinIndex.getX(i);
        if (skinWeight.getX(i) < 0.75 || (joint !== leftIndex && joint !== rightIndex)) continue;
        const sign = joint === leftIndex ? 1 : -1;
        mesh
          .getVertexPosition(i, point)
          .applyMatrix4(mesh.matrixWorld)
          .sub(sign === 1 ? leftWrist : rightWrist);
        const reach = point.x * sign;
        if (reach < 0.024) continue;
        affected = true;
        baseNormal.fromBufferAttribute(normal, i);
        const thumb = smoothstep(point.z, 0.023, 0.037) * smoothstep(reach, 0.024, 0.051);
        const fingers = smoothstep(reach, 0.038, 0.077) * (1 - thumb);
        const outerFingers = smoothstep(-point.z, 0.002, 0.031);
        const fromKnuckle = Math.max(0, reach - 0.038);
        const height = point.y + 0.004;

        const warp = ({ positions, normals }: HandMorph, curl: number, opposition: number) => {
          const angle = degToRad(curl) * fingers;
          const sin = Math.sin(angle);
          const cos = Math.cos(angle);
          const thumbPress = thumb * opposition;
          delta
            .set(
              sign * (fromKnuckle * (cos - 1) + height * sin + 0.011 * thumbPress),
              height * (cos - 1) - fromKnuckle * sin - 0.004 * thumbPress,
              -0.012 * thumbPress,
            )
            .applyMatrix3(toLocal);
          positions.setXYZ(i, delta.x, delta.y, delta.z);
          bentNormal
            .copy(baseNormal)
            .applyMatrix3(normalToWorld)
            .normalize()
            .applyAxisAngle(curlAxis, -sign * angle)
            .applyMatrix3(normalToLocal)
            .normalize()
            .sub(baseNormal);
          normals.setXYZ(i, bentNormal.x, bentNormal.y, bentNormal.z);
        };
        warp(flute, 24 + 8 * outerFingers, 0.28);
        if (sign === 1) warp(diary, 9, 0);
        else warp(diary, 41 + 23 * outerFingers, 1);
      }

      if (!affected) return;
      const fluteIndex = morphs.position.length;
      morphs.position.push(flute.positions, diary.positions);
      morphs.normal.push(flute.normals, diary.normals);
      mesh.updateMorphTargets();
      poses = new MioHandPoses(mesh.morphTargetInfluences!, fluteIndex);
    });
    return poses;
  }

  update(flute?: THREE.AnimationAction, diary?: THREE.AnimationAction): void {
    this.influences[this.fluteIndex] = actionWeight(flute, fluteGrip);
    this.influences[this.fluteIndex + 1] = actionWeight(diary, diaryGrip);
  }
}
