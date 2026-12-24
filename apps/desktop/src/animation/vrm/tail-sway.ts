import type { VRM, VRMSpringBoneJoint } from '@pixiv/three-vrm';
import * as THREE from 'three';
import type { VrmClipId } from '../../assets/animations';

const DEG = Math.PI / 180;

interface SwayProfile {
  /** 每秒摆动次数 */
  hz: number;
  /** 每节左右摆幅（度） */
  yaw: number;
  /** 每节上下摆幅（度） */
  pitch: number;
  /** 每节下垂角度（度），身体悬空、尾巴失去支撑时使用 */
  droop?: number;
}

const CALM: SwayProfile = { hz: 0.32, yaw: 4.2, pitch: 1.8 };
const SEATED: SwayProfile = { hz: 0.28, yaw: 3.2, pitch: 1.2 };
const SLEEPY: SwayProfile = { hz: 0.18, yaw: 2.2, pitch: 1 };
const EDGE: SwayProfile = { hz: 0.36, yaw: 2.6, pitch: 1.4 };
const WALK: SwayProfile = { hz: 0.62, yaw: 4.4, pitch: 1.8 };
const RUN: SwayProfile = { hz: 1, yaw: 3.8, pitch: 2 };
/** 已编排尾部节奏的专属动作，不叠加日常摆动。 */
const CHOREOGRAPHED: SwayProfile = { hz: 0.32, yaw: 0, pitch: 0 };

const PROFILES: Partial<Record<VrmClipId, SwayProfile>> = {
  'walking-left': WALK,
  'walking-right': WALK,
  running: RUN,
  'running-left': RUN,
  'running-right': RUN,
  jumping: { hz: 0.75, yaw: 3.8, pitch: 2.6 },
  waving: { hz: 0.5, yaw: 4.4, pitch: 2 },
  failed: SLEEPY,
  'failed-loop': SLEEPY,
  'sit-enter': SEATED,
  'sit-idle': SEATED,
  'sit-exit': SEATED,
  'sit-doze': SLEEPY,
  'sleep-curl': SLEEPY,
  'work-enter': SEATED,
  'work-typing': { hz: 0.4, yaw: 3.2, pitch: 1.2 },
  'work-sprint': { hz: 0.75, yaw: 3.4, pitch: 1.4 },
  'work-think': SEATED,
  'work-confirm': SEATED,
  'work-exit': SEATED,
  'drag-dangle': { hz: 0.7, yaw: 3.6, pitch: 2, droop: 17 },
  'edge-hide-left': EDGE,
  'edge-hide-right': EDGE,
  'edge-peek-left': EDGE,
  'edge-peek-right': EDGE,
  'edge-recoil-left': EDGE,
  'edge-recoil-right': EDGE,
  'edge-caught-left': EDGE,
  'edge-caught-right': EDGE,
  'deep-dance': CHOREOGRAPHED,
  'deep-maid-curtsy': CHOREOGRAPHED,
  'deep-tail-boogie': CHOREOGRAPHED,
};

/** 动作切换时摆幅与频率的过渡速率（每秒）。 */
const PROFILE_RATE = 3.5;
/** 提起时尾巴自然垂落，放下时更快收回，避免尾鳍扫过地面。 */
const DROOP_RATE = 5;
const DROOP_RECOVER_RATE = 7;
/** 拖拽惯性换算的每节偏角（度 / 单位惯性）及其跟随速率。 */
const DRAG_DEG = 2.6;
const DRAG_RATE = 14;
const DRAG_LIMIT = 2.5;
/** 尾根埋在裙摆下，只做小幅转动。 */
const ROOT_GAIN = 0.4;
/** 上下起伏相对左右摆动的相位差，让尾尖划出弧线而不是来回直线。 */
const PITCH_PHASE = Math.PI / 2;

/** 沿尾部由根到尖：相位逐节滞后。末端还会因自身拖滞再弯一些，驱动幅度不必继续增大。 */
const CHAIN: Readonly<Record<string, { lag: number; gain: number }>> = {
  tail_02: { lag: 0.45, gain: 0.7 },
  tail_03: { lag: 0.9, gain: 0.85 },
  tail_04: { lag: 1.35, gain: 0.95 },
  tail_05: { lag: 1.85, gain: 0.95 },
  tail_06: { lag: 2.35, gain: 0.9 },
  tail_fluke_L_01: { lag: 1.8, gain: 0.7 },
  tail_fluke_L_02: { lag: 2.3, gain: 0.8 },
  tail_fluke_R_01: { lag: 1.8, gain: 0.7 },
  tail_fluke_R_02: { lag: 2.3, gain: 0.8 },
};

/**
 * 鲸尾的日常摆动。
 *
 * 弹簧以髋部为参照系，身体移动不会给尾巴带来惯性，且弹簧骨骼每帧都会按初始姿态重算。
 * 因此尾根（不在弹簧链中）直接旋转，其余各节以随时间变化的外力驱动。外力与刚度按同一
 * 时间步积分，平衡角只取决于两者之比，不随帧率变化；碰撞体也照常生效。
 */
export class TailSway {
  private readonly joints: {
    settings: VRMSpringBoneJoint['settings'];
    power: number;
    lag: number;
    gain: number;
  }[] = [];
  private readonly rootRest: THREE.Quaternion;
  private readonly hipsRest: THREE.Quaternion;
  private readonly hipsRestInverse: THREE.Quaternion;
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly force = new THREE.Vector3();
  private readonly hipsRotation = new THREE.Quaternion();
  private readonly rotation = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private phase = 0;
  private hz = CALM.hz;
  private yaw = 0;
  private pitch = 0;
  private droop = 0;
  private dragX = 0;
  private dragY = 0;

  private constructor(
    vrm: VRM,
    private readonly root: THREE.Object3D,
    private readonly hips: THREE.Object3D,
  ) {
    this.rootRest = root.quaternion.clone();
    const rest = vrm.humanoid.rawRestPose.hips?.rotation;
    this.hipsRest = rest ? new THREE.Quaternion().fromArray(rest) : new THREE.Quaternion();
    this.hipsRestInverse = this.hipsRest.clone().invert();
    for (const { bone, settings } of vrm.springBoneManager!.joints) {
      const link = CHAIN[bone.name];
      if (link) this.joints.push({ settings, power: settings.gravityPower, ...link });
    }
  }

  static create(vrm: VRM): TailSway | undefined {
    const root = vrm.scene.getObjectByName('tail_01');
    const hips = vrm.humanoid.getNormalizedBoneNode('hips');
    if (!root || !hips || !vrm.springBoneManager) return undefined;
    return new TailSway(vrm, root, hips);
  }

  /** 在弹簧求解前调用。rhythmic 表示惯性已由专属动作的节奏增益处理。 */
  apply(
    dt: number,
    clipId: VrmClipId,
    inertiaX: number,
    inertiaY: number,
    rhythmic: boolean,
  ): void {
    const profile = PROFILES[clipId] ?? CALM;
    const blend = 1 - Math.exp(-PROFILE_RATE * dt);
    this.hz += (profile.hz - this.hz) * blend;
    this.yaw += (profile.yaw - this.yaw) * blend;
    this.pitch += (profile.pitch - this.pitch) * blend;
    const droop = profile.droop ?? 0;
    const droopRate = droop > this.droop ? DROOP_RATE : DROOP_RECOVER_RATE;
    this.droop += (droop - this.droop) * (1 - Math.exp(-droopRate * dt));
    this.phase = (this.phase + 2 * Math.PI * this.hz * dt) % (2 * Math.PI);

    const follow = 1 - Math.exp(-DRAG_RATE * dt);
    const limit = (value: number) =>
      rhythmic ? 0 : THREE.MathUtils.clamp(value, -DRAG_LIMIT, DRAG_LIMIT) * DRAG_DEG;
    this.dragX += (limit(-inertiaX) - this.dragX) * follow;
    this.dragY += (limit(inertiaY) - this.dragY) * follow;

    // 尾巴朝身后（-Z），绕竖轴正转时尾尖移向 -X；这里统一以尾尖移向 +X、+Y 为正。
    const rootYaw = (this.yaw * Math.sin(this.phase) + this.dragX) * ROOT_GAIN * DEG;
    const rootPitch =
      (this.pitch * Math.sin(this.phase + PITCH_PHASE) * ROOT_GAIN - this.droop) * DEG;
    this.rotation
      .setFromEuler(this.euler.set(rootPitch, -rootYaw, 0))
      .multiply(this.hipsRest)
      .premultiply(this.hipsRestInverse);
    this.root.quaternion.multiplyQuaternions(this.rotation, this.rootRest);

    // 摆动跟随身体朝向；拖拽惯性来自屏幕位移，保持世界方向。
    this.hips.getWorldQuaternion(this.hipsRotation);
    this.right.set(1, 0, 0).applyQuaternion(this.hipsRotation);
    this.up.set(0, 1, 0).applyQuaternion(this.hipsRotation);
    for (const { settings, lag, gain } of this.joints) {
      const phase = this.phase - lag;
      const yaw = this.yaw * gain * Math.sin(phase);
      const pitch = this.pitch * gain * Math.sin(phase + PITCH_PHASE) - this.droop;
      this.force
        .copy(this.right)
        .multiplyScalar(Math.tan(yaw * DEG))
        .addScaledVector(this.up, Math.tan(pitch * DEG));
      this.force.x += Math.tan(this.dragX * DEG);
      this.force.y += Math.tan(this.dragY * DEG);
      this.force
        .multiplyScalar(settings.stiffness)
        .addScaledVector(settings.gravityDir, settings.gravityPower);
      settings.gravityPower = this.force.length();
      if (settings.gravityPower > 1e-6) settings.gravityDir.copy(this.force).normalize();
    }
  }

  /** 弹簧求解后还原重力强度，避免逐帧累积；方向由调用方在下一帧重设。 */
  restore(): void {
    for (const { settings, power } of this.joints) settings.gravityPower = power;
  }

  dispose(): void {
    this.restore();
    this.root.quaternion.copy(this.rootRest);
  }
}
