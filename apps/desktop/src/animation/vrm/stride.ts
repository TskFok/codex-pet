import type { VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import type { VrmClipId } from '../../assets/animations';

const GAIT_CLIPS = ['walking-right', 'walking-left', 'running-right', 'running-left'] as const;
const SAMPLES = 32;

export type StrideLengths = Partial<Record<VrmClipId, number>>;

/**
 * 测量每个移动动作循环一圈时脚掌向后划过的距离（世界单位）。
 *
 * 各角色腿长与静止姿态不同，同一动作的步幅相差数倍；自定义动作覆盖后也会变化，只能实测。
 * 向后划动较快的那只脚视为着地脚。测量结束后恢复原先的姿势。
 */
export function measureStrides(
  vrm: VRM,
  clips: ReadonlyMap<VrmClipId, THREE.AnimationClip>,
): StrideLengths {
  const feet = (['leftFoot', 'rightFoot'] as const).flatMap(
    (name) => vrm.humanoid?.getNormalizedBoneNode(name) ?? [],
  );
  const strides: StrideLengths = {};
  if (feet.length < 2) return strides;
  const mixer = new THREE.AnimationMixer(vrm.scene);
  const point = new THREE.Vector3();
  for (const id of GAIT_CLIPS) {
    const clip = clips.get(id);
    if (!clip) continue;
    const side = id.endsWith('right') ? 1 : -1;
    const action = mixer.clipAction(clip).play();
    const track = Array.from({ length: SAMPLES }, (_, i) => {
      mixer.setTime((clip.duration * i) / SAMPLES);
      return feet.map((foot) => {
        foot.updateWorldMatrix(true, false);
        point.setFromMatrixPosition(foot.matrixWorld);
        return { x: point.x, z: point.z };
      });
    });
    let stride = 0;
    track.forEach((now, i) => {
      const next = track[(i + 1) % SAMPLES]!;
      const swept = now.map((from, foot) => {
        const dx = next[foot]!.x - from.x;
        return Math.hypot(dx, next[foot]!.z - from.z) * -Math.sign(dx * side);
      });
      stride += Math.max(0, ...swept);
    });
    if (stride > 0) strides[id] = stride;
    action.stop();
  }
  mixer.uncacheRoot(vrm.scene);
  vrm.humanoid.resetNormalizedPose();
  return strides;
}
