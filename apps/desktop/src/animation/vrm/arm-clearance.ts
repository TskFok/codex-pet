import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import type { ArmClearanceConfig } from '../../types';
import {
  sampleMeshProbe,
  selectForearmProbes,
  SkinnedTorsoEnvelope,
  TORSO_BONES,
  type MeshProbe,
} from './arm-clearance-mesh';

const DEG = Math.PI / 180;
const PALM_REACH = 0.07;
const SEARCH_STEP = 4 * DEG;
const MAX_UPPER_SWING = 70 * DEG;
const FALLBACK_AXES = [-1, 0, 1].flatMap((x) =>
  [-1, 0, 1].flatMap((y) =>
    [-1, 0, 1].flatMap((z) => (x || y || z ? [new THREE.Vector3(x, y, z).normalize()] : [])),
  ),
);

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
  /** 肘、前臂中点、腕、估算掌端，以及存在掌骨时的真实掌部。 */
  readonly points: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3, ...THREE.Vector3[]];
  readonly collisionPoints: THREE.Vector3[];
  contactIndex = 0;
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
    readonly meshProbes: MeshProbe[],
  ) {
    this.outward = new THREE.Vector3(0, 0, side);
    this.points = [
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
    ];
    if (rawPalm) this.points.push(new THREE.Vector3());
    this.collisionPoints = [...this.points, ...meshProbes.map(({ point }) => point)];
  }

  sample(hipsInverse: THREE.Matrix4): void {
    const [elbow, middle, wrist, tip, palm] = this.points;
    this.shoulder.setFromMatrixPosition(this.rawUpper.matrixWorld).applyMatrix4(hipsInverse);
    elbow.setFromMatrixPosition(this.rawLower.matrixWorld).applyMatrix4(hipsInverse);
    wrist.setFromMatrixPosition(this.rawHand.matrixWorld).applyMatrix4(hipsInverse);
    middle.lerpVectors(elbow, wrist, 0.5);
    tip.subVectors(wrist, elbow).setLength(PALM_REACH).add(wrist);
    // 手腕屈曲时，真实掌部可能偏离沿前臂延长的估算点。
    if (this.rawPalm && palm)
      palm.setFromMatrixPosition(this.rawPalm.matrixWorld).applyMatrix4(hipsInverse);
    for (const probe of this.meshProbes) sampleMeshProbe(probe, hipsInverse);
  }
}

export class ArmClearance {
  private readonly hips: THREE.Object3D | null;
  private readonly meshEnvelope?: SkinnedTorsoEnvelope;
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
  private readonly sampleRotation = new THREE.Quaternion();
  private readonly sampleOffset = new THREE.Vector3();
  private readonly rotatedElbow = new THREE.Vector3();
  private readonly forward = new THREE.Vector3(-1, 0, 0);
  private readonly preferred = new THREE.Vector3();
  private readonly previousAxis = new THREE.Vector3();
  private readonly collisionPoint = new THREE.Vector3();
  private readonly collisionNormal = new THREE.Vector3();
  private readonly sampleNormal = new THREE.Vector3();
  private readonly shoulderEscape = new THREE.Vector3();
  private readonly elbowEscape = new THREE.Vector3();
  private readonly radialEscape = new THREE.Vector3();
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

  constructor(
    private readonly vrm: VRM,
    private readonly config: ArmClearanceConfig,
    private readonly includeSkirtMesh = false,
  ) {
    const { humanoid, springBoneManager } = vrm;
    this.hips = humanoid.getRawBoneNode('hips');
    const skirtBones: THREE.Object3D[] = [];
    if (includeSkirtMesh && config.skirtSpring) {
      const { jointPrefixes } = config.skirtSpring;
      vrm.scene.traverse((node) => {
        if (
          node instanceof THREE.Bone &&
          jointPrefixes.some((prefix) => node.name.startsWith(prefix))
        )
          skirtBones.push(node);
      });
    }
    if (config.useMeshEnvelope && this.hips) {
      const envelope = new SkinnedTorsoEnvelope(
        vrm,
        this.hips,
        config.sections[0]!.y,
        config.sections[config.sections.length - 1]!.y,
        skirtBones,
      );
      if (envelope.anchors.length > 0) this.meshEnvelope = envelope;
    }
    for (const side of ['left', 'right'] as const) {
      const rawUpper = humanoid.getRawBoneNode(`${side}UpperArm`);
      const rawLower = humanoid.getRawBoneNode(`${side}LowerArm`);
      const rawHand = humanoid.getRawBoneNode(`${side}Hand`);
      const rawPalm = humanoid.getRawBoneNode(`${side}MiddleProximal`);
      const upper = humanoid.getNormalizedBoneNode(`${side}UpperArm`);
      const lower = humanoid.getNormalizedBoneNode(`${side}LowerArm`);
      if (rawUpper && rawLower && rawHand && upper && lower) {
        const probes = this.meshEnvelope ? selectForearmProbes(vrm, rawLower, rawHand) : [];
        this.arms.push(
          new Arm(
            side === 'left' ? 1 : -1,
            rawUpper,
            rawLower,
            rawHand,
            rawPalm,
            upper,
            lower,
            probes,
          ),
        );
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
      for (const node of path.reverse()) {
        visited.add(node);
        this.matrixChain.push(node);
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
      for (const { mesh } of arm.meshProbes) addChain(mesh);
    }
    if (this.meshEnvelope) {
      for (const name of TORSO_BONES) addChain(humanoid.getRawBoneNode(name));
      for (const bone of skirtBones) addChain(bone);
      for (const { mesh } of this.meshEnvelope.anchors) addChain(mesh);
    }

    const spring = config.skirtSpring;
    if (spring && springBoneManager) {
      for (const joint of springBoneManager.joints) {
        if (spring.jointPrefixes.some((prefix) => joint.bone.name.startsWith(prefix))) {
          const { settings } = joint;
          this.springSettings.push({
            settings,
            stiffness: settings.stiffness,
            hitRadius: settings.hitRadius,
          });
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
      if (node instanceof THREE.SkinnedMesh) node.updateMatrixWorld(false);
      else node.updateWorldMatrix(false, false);
    }
    this.hipsInverse.copy(this.hips.matrixWorld).invert();
    this.meshEnvelope?.sample(this.hipsInverse);
    this.modelInverse.copy(this.vrm.scene.matrixWorld).invert();
    this.matrix
      .multiplyMatrices(this.modelInverse, this.hips.matrixWorld)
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
    this.matrix
      .multiplyMatrices(this.modelInverse, bone.parent.matrixWorld)
      .decompose(this.position, this.toParent, this.scale);
    this.toParent.premultiply(this.hipsInverseRotation);
    this.localCorrection.copy(this.toParent).invert().multiply(correction).multiply(this.toParent);
    bone.quaternion.premultiply(this.localCorrection).normalize();
  }

  private solve(arm: Arm, alpha: number): void {
    this.target.upper.identity();
    this.target.lower.identity();
    let bestDepth = this.penetration(arm, this.target, true);
    if (bestDepth > 0) {
      const [elbow, middle, wrist] = arm.points;
      // 前臂抬过肩膀后，同轴旋转需要反向才能将手掌推离躯干。
      const swingSign = this.meshEnvelope && middle.y > arm.shoulder.y ? -1 : 1;
      // 用前臂的位置连续混合外展与前上抬。前伸时优先保留手腕的横向落点。
      const reach = (middle.z + wrist.z) * 0.5;
      const front = THREE.MathUtils.smoothstep(reach, 0.05, 0.19);
      this.preferred.set(-front, 0, arm.side * (1 - front)).normalize();
      const axes: [THREE.Vector3, number][] = [
        [this.preferred, 1],
        [arm.outward, 1 + front * 0.65],
        [this.forward, 1 + (1 - front) * 0.65],
      ];
      const preferContinuity = this.includeSkirtMesh && this.hasSample;
      if (preferContinuity) {
        // 接触点可能在相邻帧切换，保留上一帧的避让轴参与求解。
        const { upper, lower } = arm.correction;
        const rotation = upper.w < 1 - 1e-8 ? upper : lower;
        this.previousAxis
          .set(rotation.x, rotation.y, rotation.z)
          .normalize()
          .multiplyScalar(swingSign);
        axes.push([this.previousAxis, 1]);
      }
      const elbowAngles = this.meshEnvelope ? [0, 8, 16, 24, 36] : [0, 8, 16];
      if (this.meshEnvelope) {
        // 沿接触面法线把最深的采样点推出，保留俯身和前伸动作的主要方向。
        this.shoulderEscape
          .subVectors(this.collisionPoint, arm.shoulder)
          .cross(this.collisionNormal)
          .normalize();
        this.elbowEscape
          .subVectors(this.collisionPoint, elbow)
          .cross(this.collisionNormal)
          .normalize();
        this.sampleNormal.set(this.collisionPoint.x, 0, this.collisionPoint.z);
        this.radialEscape
          .subVectors(this.collisionPoint, arm.shoulder)
          .cross(this.sampleNormal)
          .normalize();
        axes.push(
          [this.shoulderEscape.multiplyScalar(swingSign), 1],
          [this.elbowEscape.multiplyScalar(swingSign), 1],
          [this.radialEscape.multiplyScalar(swingSign), 1],
        );
      }
      const primaryAxes = axes.length;
      if (this.meshEnvelope) {
        for (const axis of FALLBACK_AXES) axes.push([axis, 1.3]);
      }
      let bestCost = Infinity;
      for (const [index, [axis, penalty]] of axes.entries()) {
        // 只有常规方向无法解开交叠时，才搜索其余方向。
        if (index === primaryAxes && bestDepth === 0) break;
        if (axis.lengthSq() === 0) continue;
        // 先保留原肘姿态，再试少量肘部修正，避免仅靠肩部转动把手掌带得过远。
        for (const angle of elbowAngles) {
          const lower = angle * DEG;
          this.candidate.lower.setFromAxisAngle(axis, lower * swingSign);
          for (
            let upper = angle === 0 ? SEARCH_STEP : 0;
            upper <= MAX_UPPER_SWING;
            upper += SEARCH_STEP
          ) {
            const cost = (upper + lower * 1.35) * penalty;
            if (cost >= bestCost + SEARCH_STEP * penalty) break;
            this.candidate.upper.setFromAxisAngle(axis, upper * swingSign);
            const depth = this.penetration(
              arm,
              this.candidate,
              false,
              bestDepth || Number.MIN_VALUE,
            );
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
              this.candidate.upper.setFromAxisAngle(axis, mid * swingSign);
              if (this.penetration(arm, this.candidate, false, Number.MIN_VALUE) > 0) lo = mid;
              else hi = mid;
            }
            this.candidate.upper.setFromAxisAngle(axis, hi * swingSign);
            let refinedCost = (hi + lower * 1.35) * penalty;
            if (preferContinuity) {
              refinedCost +=
                this.candidate.upper.angleTo(arm.correction.upper) +
                this.candidate.lower.angleTo(arm.correction.lower);
            }
            if (refinedCost < bestCost) {
              bestCost = refinedCost;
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

  private penetration(arm: Arm, pose: ArmPose, trackContact = false, stopAt = Infinity): number {
    const { sections, margin } = this.config;
    const bottom = sections[0]!.y;
    const top = sections[sections.length - 1]!.y;
    const elbow = arm.points[0];
    // 将绕肘和肩的两次旋转合成一次，供所有采样点复用。
    this.sampleRotation.multiplyQuaternions(pose.upper, pose.lower);
    this.rotatedElbow.copy(elbow).applyQuaternion(this.sampleRotation);
    this.sampleOffset
      .copy(elbow)
      .sub(arm.shoulder)
      .applyQuaternion(pose.upper)
      .add(arm.shoulder)
      .sub(this.rotatedElbow);
    let depth = 0;
    const points = this.meshEnvelope ? arm.collisionPoints : arm.points;
    const first = this.meshEnvelope && !trackContact ? arm.contactIndex : 0;
    for (let sampleIndex = 0; sampleIndex < points.length; sampleIndex++) {
      const index = sampleIndex === 0 ? first : sampleIndex === first ? 0 : sampleIndex;
      const point = this.point
        .copy(points[index]!)
        .applyQuaternion(this.sampleRotation)
        .add(this.sampleOffset);
      if (this.meshEnvelope) {
        const penetration = this.meshEnvelope.penetration(
          point,
          margin,
          trackContact ? this.sampleNormal : undefined,
        );
        if (penetration >= stopAt) return penetration;
        if (penetration > depth) {
          depth = penetration;
          if (trackContact) {
            arm.contactIndex = index;
            this.collisionPoint.copy(point);
            this.collisionNormal.copy(this.sampleNormal);
          }
        }
        continue;
      }
      if (point.y <= bottom || point.y >= top) continue;
      let i = 1;
      while (point.y > sections[i]!.y) i++;
      const a = sections[i - 1]!;
      const b = sections[i]!;
      const t = (point.y - a.y) / (b.y - a.y);
      const rx = THREE.MathUtils.lerp(a.radiusX, b.radiusX, t) + margin;
      const rz = THREE.MathUtils.lerp(a.radiusZ, b.radiusZ, t) + margin;
      const distance = Math.hypot(point.x / rx, point.z / rz);
      depth = Math.max(
        depth,
        Math.min((1 - distance) * Math.min(rx, rz), point.y - bottom, top - point.y),
      );
      if (depth >= stopAt) return depth;
    }
    return depth;
  }
}
