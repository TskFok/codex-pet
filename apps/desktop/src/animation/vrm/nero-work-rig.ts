import * as THREE from 'three';
import type { VRMSpringBoneJoint, VRMSpringBoneManager } from '@pixiv/three-vrm';
import type { VrmClipId } from '../../assets/animations';
import type { LoadedVrmAsset } from './vrm-loader';
import type { WorkScene3D } from './work-scene-3d';

const WORK_CLIPS = new Set<VrmClipId>([
  'work-enter',
  'work-typing',
  'work-sprint',
  'work-think',
  'work-confirm',
]);
const CARRY_TILT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.07);

class NeroArm {
  private readonly baseUpper = new THREE.Quaternion();
  private readonly baseLower = new THREE.Quaternion();
  private readonly baseHand = new THREE.Quaternion();
  private readonly parentRotation = new THREE.Quaternion();
  private readonly targetRotation = new THREE.Quaternion();
  private readonly shoulder = new THREE.Vector3();
  private readonly elbow = new THREE.Vector3();
  private readonly wrist = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly pole = new THREE.Vector3();
  private readonly segment = new THREE.Vector3();
  private readonly restAxis = new THREE.Vector3();
  private readonly palmUp = new THREE.Vector3();
  private readonly palmForward = new THREE.Vector3();
  private readonly palmBasis = new THREE.Matrix4();
  private applied = false;

  constructor(
    readonly upper: THREE.Object3D,
    readonly lower: THREE.Object3D,
    readonly hand: THREE.Object3D,
    readonly side: 1 | -1,
  ) {}

  clear(): void {
    if (!this.applied) return;
    this.upper.quaternion.copy(this.baseUpper);
    this.lower.quaternion.copy(this.baseLower);
    this.hand.quaternion.copy(this.baseHand);
    this.applied = false;
  }

  mirrorPose(source: NeroArm, weight: number): void {
    this.savePose();
    const mirror = (target: THREE.Object3D, original: THREE.Object3D) => {
      const { x, y, z, w } = original.quaternion;
      target.quaternion.slerp(this.targetRotation.set(x, -y, -z, w), weight);
    };
    mirror(this.upper, source.upper);
    mirror(this.lower, source.lower);
    mirror(this.hand, source.hand);
  }

  aim(target: THREE.Vector3, palm: THREE.Vector3, outward: THREE.Vector3, weight: number): void {
    if (weight <= 0) return;
    this.savePose();

    this.upper.getWorldPosition(this.shoulder);
    this.lower.getWorldPosition(this.elbow);
    this.hand.getWorldPosition(this.wrist);
    const upperLength = this.shoulder.distanceTo(this.elbow);
    const lowerLength = this.elbow.distanceTo(this.wrist);
    this.axis.subVectors(target, this.shoulder);
    const distance = THREE.MathUtils.clamp(
      this.axis.length(),
      Math.abs(upperLength - lowerLength) + 0.001,
      upperLength + lowerLength - 0.001,
    );
    this.axis.normalize();

    // 肘尖留在身体外下侧。两段骨长决定肘弯，短臂伸不到的目标落在可及范围内。
    this.pole.copy(outward).addScaledVector(this.axis, -outward.dot(this.axis)).normalize();
    const along = (upperLength ** 2 + distance ** 2 - lowerLength ** 2) / (2 * distance);
    this.elbow
      .copy(this.shoulder)
      .addScaledVector(this.axis, along)
      .addScaledVector(this.pole, Math.sqrt(Math.max(0, upperLength ** 2 - along ** 2)));
    this.wrist.copy(this.shoulder).addScaledVector(this.axis, distance);
    this.rotateSegment(
      this.upper,
      this.lower,
      this.segment.subVectors(this.elbow, this.shoulder),
      weight,
    );
    this.rotateSegment(
      this.lower,
      this.hand,
      this.segment.subVectors(this.wrist, this.elbow),
      weight,
    );

    // 归一化腕骨的 ±X 指向指尖。以世界上方建立掌面，避免折腕时手套翻转。
    this.axis.copy(palm).normalize().multiplyScalar(this.side);
    this.palmForward.crossVectors(this.axis, THREE.Object3D.DEFAULT_UP).normalize();
    this.palmUp.crossVectors(this.palmForward, this.axis);
    this.palmBasis.makeBasis(this.axis, this.palmUp, this.palmForward);
    this.hand.parent!.getWorldQuaternion(this.parentRotation).invert();
    this.targetRotation.setFromRotationMatrix(this.palmBasis).premultiply(this.parentRotation);
    this.hand.quaternion.slerp(this.targetRotation, weight);
  }

  private savePose(): void {
    if (this.applied) return;
    this.baseUpper.copy(this.upper.quaternion);
    this.baseLower.copy(this.lower.quaternion);
    this.baseHand.copy(this.hand.quaternion);
    this.applied = true;
  }

  private rotateSegment(
    bone: THREE.Object3D,
    child: THREE.Object3D,
    direction: THREE.Vector3,
    weight: number,
  ): void {
    bone.parent!.getWorldQuaternion(this.parentRotation).invert();
    direction.applyQuaternion(this.parentRotation).normalize();
    this.restAxis.copy(child.position).normalize();
    this.targetRotation.setFromUnitVectors(this.restAxis, direction);
    bone.quaternion.slerp(this.targetRotation, weight);
  }
}

interface BagJoint {
  joint: VRMSpringBoneJoint;
  rest: THREE.Quaternion;
  beforePause: THREE.Quaternion;
}

/** 尼禄短臂与礼物袋的约定随 VRM 骨架交付。 */
export class NeroWorkRig {
  private readonly bagRestRotation = new THREE.Quaternion();
  private readonly anchorRestPosition: THREE.Vector3;
  private readonly anchorRestRotation: THREE.Quaternion;
  private readonly bagFloorOffset: number;
  private readonly bagJoints: BagJoint[];
  private readonly rootRotation = new THREE.Quaternion();
  private readonly parentRotation = new THREE.Quaternion();
  private readonly handRotation = new THREE.Quaternion();
  private readonly carryPosition = new THREE.Vector3();
  private readonly parkedPosition = new THREE.Vector3();
  private readonly bagPosition = new THREE.Vector3();
  private readonly carryRotation = new THREE.Quaternion();
  private readonly bagRotation = new THREE.Quaternion();
  private readonly armTarget = new THREE.Vector3();
  private readonly keyboardTarget = new THREE.Vector3();
  private readonly palm = new THREE.Vector3();
  private readonly outward = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private bagProgress = 0;
  private keyboardBlend = 0;
  private bagPaused = false;
  private tapPhase = 0;
  private tapWeight = 0;
  private waveBlend = 0;
  private idleBlend = 1;

  static create(asset: LoadedVrmAsset, workScene?: WorkScene3D): NeroWorkRig | undefined {
    const { vrm } = asset;
    const anchor = vrm.scene.getObjectByName('Nero_GiftBag_Anchor');
    const bag = vrm.scene.getObjectByName('Nero_GiftBag_Mesh');
    const springs = vrm.springBoneManager;
    if (!anchor?.parent || !(bag instanceof THREE.SkinnedMesh) || !springs || !vrm.humanoid) return;
    const createArm = (side: 'left' | 'right'): NeroArm | undefined => {
      const upper = vrm.humanoid.getNormalizedBoneNode(`${side}UpperArm`);
      const lower = vrm.humanoid.getNormalizedBoneNode(`${side}LowerArm`);
      const hand = vrm.humanoid.getNormalizedBoneNode(`${side}Hand`);
      if (!upper?.parent || !lower || !hand) return;
      return new NeroArm(upper, lower, hand, side === 'left' ? 1 : -1);
    };
    const left = createArm('left');
    const right = createArm('right');
    if (!left || !right) return;
    return new NeroWorkRig(asset, anchor, bag, springs, [left, right], workScene);
  }

  private constructor(
    private readonly asset: LoadedVrmAsset,
    private readonly anchor: THREE.Object3D,
    bag: THREE.SkinnedMesh,
    private readonly springs: VRMSpringBoneManager,
    private readonly arms: readonly [left: NeroArm, right: NeroArm],
    private readonly workScene?: WorkScene3D,
  ) {
    asset.root.updateMatrixWorld(true);
    this.anchorRestPosition = anchor.position.clone();
    this.anchorRestRotation = anchor.quaternion.clone();
    anchor.getWorldQuaternion(this.bagRestRotation);
    this.bagRestRotation.premultiply(asset.root.getWorldQuaternion(this.rootRotation).invert());
    this.bagFloorOffset =
      anchor.getWorldPosition(this.bagPosition).y - new THREE.Box3().setFromObject(bag, true).min.y;
    this.bagJoints = [...springs.joints]
      .filter(({ bone }) => bone.parent === anchor || bone.parent?.parent === anchor)
      .map((joint) => ({
        joint,
        rest: joint.bone.quaternion.clone(),
        beforePause: new THREE.Quaternion(),
      }));
  }

  clearArms(): void {
    for (const arm of this.arms) arm.clear();
  }

  resetWorkPose(): void {
    this.clearArms();
    this.bagProgress = 0;
    this.keyboardBlend = 0;
    this.tapWeight = 0;
    this.tapPhase = 0;
    this.moveBag(0);
  }

  update(dt: number, clip: VrmClipId): void {
    const atWork = WORK_CLIPS.has(clip);
    const tapping = clip === 'work-typing' || clip === 'work-sprint';
    const wantsKeyboard = tapping || clip === 'work-enter';
    const blend = -Math.expm1(-18 * dt);
    this.bagProgress = THREE.MathUtils.clamp(this.bagProgress + dt / (atWork ? 0.36 : -0.34), 0, 1);
    this.keyboardBlend = THREE.MathUtils.lerp(this.keyboardBlend, wantsKeyboard ? 1 : 0, blend);
    this.tapWeight = THREE.MathUtils.lerp(this.tapWeight, tapping ? 1 : 0, blend);
    this.waveBlend = THREE.MathUtils.lerp(this.waveBlend, clip === 'waving' ? 1 : 0, blend);
    this.idleBlend = THREE.MathUtils.lerp(this.idleBlend, clip === 'idle' ? 1 : 0, blend);
    this.tapPhase =
      (this.tapPhase + dt * Math.PI * (clip === 'work-sprint' ? 14 : 8)) % (2 * Math.PI);
    const parked = THREE.MathUtils.smoothstep(this.bagProgress, 0, 1);

    this.asset.root.getWorldQuaternion(this.rootRotation);
    this.updateArms(parked);
    this.asset.vrm.humanoid.update();
    this.moveBag(parked);
  }

  private updateArms(parked: number): void {
    const keyboard = this.workScene?.keyboard;
    const keyboardBlend = keyboard ? this.keyboardBlend : 0;
    const modelHeight = this.asset.normalizedHeight;
    // 共享挥手动作用右手，提袋时镜像到空着的左手。
    if (this.waveBlend > 0.001) this.arms[0].mirrorPose(this.arms[1], this.waveBlend);
    for (const arm of this.arms) {
      const side = arm.side;
      // 右手保留提袋姿势，左手保留跑、跳等动作。待机时双袖自然垂在斗篷两侧。
      const carrying = (side < 0 ? 1 : this.idleBlend) * (1 - parked);
      const weight = carrying + keyboardBlend * (1 - carrying);
      if (weight < 0.001) continue;

      arm.upper.getWorldPosition(this.armTarget);
      this.armTarget.add(
        this.forward
          .set(side * 0.116, -0.008, 0.025)
          .multiplyScalar(modelHeight)
          .applyQuaternion(this.rootRotation),
      );
      this.palm.set(side * 0.86, -0.16, 0.46).applyQuaternion(this.rootRotation);
      if (keyboard && keyboardBlend > 0.001) {
        const lifted = (1 + Math.sin(this.tapPhase) * side) * 0.5;
        const strike = lifted * this.tapWeight + (1 - this.tapWeight) * 0.75;
        const contactY = side > 0 ? 0.034 : 0.0325;
        this.keyboardTarget.set(side * 0.097, contactY + strike * 0.028, -0.022 - strike * 0.017);
        keyboard.localToWorld(this.keyboardTarget);
        const reach = (keyboardBlend * (1 - carrying)) / weight;
        this.armTarget.lerp(this.keyboardTarget, reach);
        this.forward.set(0, -0.08, 1).transformDirection(keyboard.matrixWorld);
        this.palm.lerp(this.forward, reach);
      }
      this.outward.set(side, -0.54, -0.12).applyQuaternion(this.rootRotation);
      arm.aim(this.armTarget, this.palm, this.outward, weight);
    }
  }

  private moveBag(parked: number): void {
    const hand = this.arms[1].hand;
    hand.getWorldPosition(this.carryPosition);
    hand.getWorldQuaternion(this.handRotation);
    this.carryPosition.add(
      this.forward
        .set(-0.022 * this.asset.normalizedHeight, 0, 0)
        .applyQuaternion(this.handRotation),
    );
    this.carryRotation.copy(this.rootRotation).multiply(CARRY_TILT).multiply(this.bagRestRotation);

    const seat = this.workScene?.seatPosition;
    this.parkedPosition.set((seat?.x ?? 0.14) - 0.39, this.bagFloorOffset, (seat?.z ?? 0.06) - 0.1);
    this.bagPosition.copy(this.carryPosition).lerp(this.parkedPosition, parked);
    if (parked > 0 && parked < 1) {
      const arc = Math.sin(Math.PI * parked);
      this.bagPosition.x -= 0.045 * arc;
      this.bagPosition.y += 0.036 * arc;
      this.bagPosition.y = Math.max(this.bagFloorOffset, this.bagPosition.y);
    }
    this.bagRotation.copy(this.carryRotation).slerp(this.bagRestRotation, parked);
    const parent = this.anchor.parent!;
    this.anchor.position.copy(parent.worldToLocal(this.bagPosition));
    this.anchor.quaternion
      .copy(parent.getWorldQuaternion(this.parentRotation).invert())
      .multiply(this.bagRotation);
    this.anchor.updateWorldMatrix(false, true);

    if (parked > 0) {
      if (!this.bagPaused) {
        for (const bag of this.bagJoints) {
          bag.beforePause.copy(bag.joint.bone.quaternion);
          this.springs.deleteJoint(bag.joint);
        }
        this.bagPaused = true;
      }
      for (const { joint, rest, beforePause } of this.bagJoints) {
        joint.bone.quaternion.copy(beforePause).slerp(rest, Math.min(1, parked * 4));
        joint.bone.updateMatrix();
      }
    } else {
      this.resumeBagSpring();
    }
  }

  private resumeBagSpring(): void {
    if (!this.bagPaused) return;
    this.anchor.updateWorldMatrix(true, true);
    for (const { joint } of this.bagJoints) {
      joint.reset();
      this.springs.addJoint(joint);
    }
    this.bagPaused = false;
  }

  dispose(): void {
    this.clearArms();
    this.anchor.position.copy(this.anchorRestPosition);
    this.anchor.quaternion.copy(this.anchorRestRotation);
    this.anchor.updateWorldMatrix(true, true);
    if (!this.bagPaused) {
      for (const { joint } of this.bagJoints) joint.reset();
    }
    this.resumeBagSpring();
  }
}
