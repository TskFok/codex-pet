import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import type { ArmClearanceConfig } from '../../types';

const DEG = Math.PI / 180;
const PALM_REACH = 0.07;
const SEARCH_STEP = 4 * DEG;
const MAX_UPPER_SWING = 70 * DEG;

class ArmPose {
  readonly upper = new THREE.Quaternion();
  readonly lower = new THREE.Quaternion();

  copy(other: ArmPose): void {
    this.upper.copy(other.upper);
    this.lower.copy(other.lower);
  }
}

class Arm {
  readonly shoulder = new THREE.Vector3();
  readonly points: THREE.Vector3[];
  readonly upperBase = new THREE.Quaternion();
  readonly lowerBase = new THREE.Quaternion();
  readonly correction = new ArmPose();
  readonly outward: THREE.Vector3;

  constructor(
    readonly side: number,
    readonly rawUpper: THREE.Object3D,
    readonly rawLower: THREE.Object3D,
    readonly rawHand: THREE.Object3D,
    readonly rawPalm: THREE.Object3D | null,
    readonly upper: THREE.Object3D,
    readonly lower: THREE.Object3D,
  ) {
    this.outward = new THREE.Vector3(0, 0, side);
    this.points = Array.from({ length: rawPalm ? 5 : 4 }, () => new THREE.Vector3());
  }

  sample(hipsInverse: THREE.Matrix4): void {
    const [elbow, middle, wrist, tip, palm] = this.points;
    this.shoulder.setFromMatrixPosition(this.rawUpper.matrixWorld).applyMatrix4(hipsInverse);
    elbow.setFromMatrixPosition(this.rawLower.matrixWorld).applyMatrix4(hipsInverse);
    wrist.setFromMatrixPosition(this.rawHand.matrixWorld).applyMatrix4(hipsInverse);
    middle.lerpVectors(elbow, wrist, 0.5);
    tip.subVectors(wrist, elbow).setLength(PALM_REACH).add(wrist);
    // 手腕屈曲时，真实掌部可能偏离沿前臂延长的估算点。
    if (this.rawPalm) palm.setFromMatrixPosition(this.rawPalm.matrixWorld).applyMatrix4(hipsInverse);
  }
}

export class ArmClearance {
  private readonly hips: THREE.Object3D | null;
  private readonly arms: Arm[] = [];
  private readonly matrixChain: THREE.Object3D[] = [];
  private readonly hipsInverse = new THREE.Matrix4();
  private readonly modelInverse = new THREE.Matrix4();
  private readonly matrix = new THREE.Matrix4();
  private readonly hipsInverseRotation = new THREE.Quaternion();
  private readonly toParent = new THREE.Quaternion();
  private readonly localCorrection = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly forward = new THREE.Vector3(-1, 0, 0);
  private readonly preferred = new THREE.Vector3();
  private readonly candidate = new ArmPose();
  private readonly target = new ArmPose();
  private readonly previous = new ArmPose();
  private readonly smoothed = new ArmPose();
  private readonly springSettings: {
    settings: { stiffness: number; hitRadius: number };
    stiffness: number;
    hitRadius: number;
  }[] = [];
  private hasSample = false;

  constructor(private readonly vrm: VRM, private readonly config: ArmClearanceConfig) {
    const { humanoid, springBoneManager } = vrm;
    this.hips = humanoid.getRawBoneNode('hips');
    for (const side of ['left', 'right'] as const) {
      const rawUpper = humanoid.getRawBoneNode(`${side}UpperArm`);
      const rawLower = humanoid.getRawBoneNode(`${side}LowerArm`);
      const rawHand = humanoid.getRawBoneNode(`${side}Hand`);
      const rawPalm = humanoid.getRawBoneNode(`${side}MiddleProximal`);
      const upper = humanoid.getNormalizedBoneNode(`${side}UpperArm`);
      const lower = humanoid.getNormalizedBoneNode(`${side}LowerArm`);
      if (rawUpper && rawLower && rawHand && upper && lower) {
        this.arms.push(new Arm(side === 'left' ? 1 : -1, rawUpper, rawLower, rawHand, rawPalm, upper, lower));
      }
    }

    const visited = new Set<THREE.Object3D>([vrm.scene]);
    const addChain = (target: THREE.Object3D | null) => {
      if (!target) return;
      const path: THREE.Object3D[] = [];
      let current: THREE.Object3D | null = target;
      while (current && !visited.has(current)) {
        path.push(current);
        current = current.parent;
      }
      for (let i = path.length - 1; i >= 0; i--) {
        visited.add(path[i]);
        this.matrixChain.push(path[i]);
      }
    };
    addChain(this.hips);
    for (const arm of this.arms) {
      addChain(arm.rawUpper);
      addChain(arm.rawLower);
      addChain(arm.rawHand);
      addChain(arm.rawPalm);
      addChain(arm.upper.parent);
      addChain(arm.lower.parent);
    }

    const spring = config.skirtSpring;
    if (spring && springBoneManager) {
      for (const joint of springBoneManager.joints) {
        if (spring.jointPrefixes.some((prefix) => joint.bone.name.startsWith(prefix))) {
          const { settings } = joint;
          this.springSettings.push({ settings, stiffness: settings.stiffness, hitRadius: settings.hitRadius });
          settings.stiffness *= spring.stiffnessScale;
          settings.hitRadius = Math.max(settings.hitRadius, spring.minHitRadius);
        }
      }
    }
  }

  clear(): void {
    if (!this.hasSample) return;
    // Mixer 对静止关键帧可能跳过写入。先恢复上帧的动画姿态，避免校正累加。
    for (const arm of this.arms) {
      arm.upper.quaternion.copy(arm.upperBase);
      arm.lower.quaternion.copy(arm.lowerBase);
    }
  }

  dispose(): void {
    this.clear();
    this.hasSample = false;
    for (const { settings, stiffness, hitRadius } of this.springSettings) {
      settings.stiffness = stiffness;
      settings.hitRadius = hitRadius;
    }
  }

  update(dt: number): void {
    if (!this.hips || this.arms.length === 0) return;
    this.vrm.humanoid.update();
    // 仅更新 hips 与手臂骨骼链的世界矩阵，避免每帧全量遍历弹簧骨与无关子节点。
    this.vrm.scene.updateWorldMatrix(true, false);
    for (const node of this.matrixChain) {
      node.updateWorldMatrix(false, false);
    }
    this.hipsInverse.copy(this.hips.matrixWorld).invert();
    this.modelInverse.copy(this.vrm.scene.matrixWorld).invert();
    this.matrix.multiplyMatrices(this.modelInverse, this.hips.matrixWorld)
      .decompose(this.position, this.hipsInverseRotation, this.scale);
    this.hipsInverseRotation.invert();
    const alpha = this.hasSample && dt > 0 ? -Math.expm1(-this.config.smoothingRate * dt) : 1;

    for (const arm of this.arms) {
      arm.upperBase.copy(arm.upper.quaternion);
      arm.lowerBase.copy(arm.lower.quaternion);
      arm.sample(this.hipsInverse);
      this.solve(arm, alpha);
      this.applyInParentSpace(arm.lower, arm.correction.lower);
      this.applyInParentSpace(arm.upper, arm.correction.upper);
    }
    this.hasSample = true;
  }

  private applyInParentSpace(bone: THREE.Object3D, correction: THREE.Quaternion): void {
    if (!bone.parent || correction.w === 1) return;
    // 去掉根节点的缩放与摆动，再把 hips 局部旋转换算到 normalized 父骨空间。
    this.matrix.multiplyMatrices(this.modelInverse, bone.parent.matrixWorld)
      .decompose(this.position, this.toParent, this.scale);
    this.toParent.premultiply(this.hipsInverseRotation);
    this.localCorrection.copy(this.toParent).invert().multiply(correction).multiply(this.toParent);
    bone.quaternion.premultiply(this.localCorrection).normalize();
  }

  private solve(arm: Arm, alpha: number): void {
    this.target.upper.identity();
    this.target.lower.identity();
    let bestDepth = this.penetration(arm, this.target);
    if (bestDepth > 0) {
      const [, middle, wrist] = arm.points;
      // 用前臂的位置连续混合外展与前上抬。前伸时优先保留手腕的横向落点。
      const reach = (middle.z + wrist.z) * 0.5;
      const front = THREE.MathUtils.smoothstep(reach, 0.05, 0.19);
      this.preferred.set(-front, 0, arm.side * (1 - front)).normalize();
      let bestCost = Infinity;
      for (const [axis, penalty] of [
        [this.preferred, 1],
        [arm.outward, 1 + front * 0.65],
        [this.forward, 1 + (1 - front) * 0.65],
      ] as const) {
        // 先保留原肘姿态，再试少量肘部修正，避免仅靠肩部转动把手掌带得过远。
        for (const lower of [0, 8 * DEG, 16 * DEG]) {
          this.candidate.lower.setFromAxisAngle(axis, lower);
          for (let upper = 0; upper <= MAX_UPPER_SWING; upper += SEARCH_STEP) {
            const cost = (upper + lower * 1.35) * penalty;
            if (cost >= bestCost + SEARCH_STEP * penalty) break;
            this.candidate.upper.setFromAxisAngle(axis, upper);
            const depth = this.penetration(arm, this.candidate);
            if (depth < bestDepth) {
              bestDepth = depth;
              this.target.copy(this.candidate);
            }
            if (depth > 0) continue;

            // 在首个安全角附近二分，减少肩部的多余摆动。
            let lo = Math.max(0, upper - SEARCH_STEP);
            let hi = upper;
            for (let i = 0; i < 6; i++) {
              const mid = (lo + hi) * 0.5;
              this.candidate.upper.setFromAxisAngle(axis, mid);
              if (this.penetration(arm, this.candidate) > 0) lo = mid;
              else hi = mid;
            }
            const refinedCost = (hi + lower * 1.35) * penalty;
            if (refinedCost < bestCost) {
              bestCost = refinedCost;
              this.candidate.upper.setFromAxisAngle(axis, hi);
              this.target.copy(this.candidate);
            }
            break;
          }
        }
      }
    }

    this.previous.copy(arm.correction);
    this.blendCorrection(alpha);
    if (this.penetration(arm, this.smoothed) > bestDepth) {
      // 平滑值仍穿裙时，将它推进到最接近的安全姿态。首帧和静止帧直接使用目标值。
      let lo = alpha;
      let hi = 1;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        this.blendCorrection(mid);
        if (this.penetration(arm, this.smoothed) > bestDepth) lo = mid;
        else hi = mid;
      }
      this.blendCorrection(hi);
    }
    arm.correction.copy(this.smoothed);
  }

  private blendCorrection(alpha: number): void {
    this.smoothed.upper.slerpQuaternions(this.previous.upper, this.target.upper, alpha);
    this.smoothed.lower.slerpQuaternions(this.previous.lower, this.target.lower, alpha);
  }

  private penetration(arm: Arm, pose: ArmPose): number {
    const { sections, margin } = this.config;
    const bottom = sections[0].y;
    const top = sections[sections.length - 1].y;
    const elbow = arm.points[0];
    let depth = 0;
    for (const sample of arm.points) {
      const point = this.point.copy(sample).sub(elbow).applyQuaternion(pose.lower).add(elbow)
        .sub(arm.shoulder).applyQuaternion(pose.upper).add(arm.shoulder);
      if (point.y <= bottom || point.y >= top) continue;
      let i = 1;
      while (point.y > sections[i].y) i++;
      const a = sections[i - 1];
      const b = sections[i];
      const t = (point.y - a.y) / (b.y - a.y);
      const rx = THREE.MathUtils.lerp(a.radiusX, b.radiusX, t) + margin;
      const rz = THREE.MathUtils.lerp(a.radiusZ, b.radiusZ, t) + margin;
      const distance = Math.hypot(point.x / rx, point.z / rz);
      depth = Math.max(depth, Math.min((1 - distance) * Math.min(rx, rz), point.y - bottom, top - point.y));
    }
    return depth;
  }
}
