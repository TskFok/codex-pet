import * as THREE from 'three';
import {
  VRMExpressionPresetName,
  type VRM,
  type VRMHumanBoneName,
  type VRMSpringBoneJoint,
} from '@pixiv/three-vrm';
import { SHARED_VRMA_CLIPS, type VrmClipId } from '../../assets/animations';
import type { PetExpressionId, PetManifest, PoseCorrectiveConfig } from '../../types';
import { ArmClearance } from './arm-clearance';
import { HelmetFxController } from './helmet-fx';
import { NeroWorkRig } from './nero-work-rig';
import { TailSway } from './tail-sway';
import type { LoadedVrmAsset } from './vrm-loader';
import type { WorkScene3D } from './work-scene-3d';

const DEFAULT_EXPRESSION_MAP: Readonly<Record<PetExpressionId, string>> = {
  happy: VRMExpressionPresetName.Happy,
  excited: VRMExpressionPresetName.Happy,
  confused: VRMExpressionPresetName.Neutral,
  angry: VRMExpressionPresetName.Angry,
  sad: VRMExpressionPresetName.Sad,
  shy: VRMExpressionPresetName.Relaxed,
  sleepy: VRMExpressionPresetName.Relaxed,
  surprised: VRMExpressionPresetName.Surprised,
  dizzy: VRMExpressionPresetName.Sad,
  smug: VRMExpressionPresetName.Happy,
  wink: VRMExpressionPresetName.Happy,
};

const EXPRESSION_PRESETS = [
  VRMExpressionPresetName.Happy,
  VRMExpressionPresetName.Angry,
  VRMExpressionPresetName.Sad,
  VRMExpressionPresetName.Relaxed,
  VRMExpressionPresetName.Surprised,
  VRMExpressionPresetName.Neutral,
] as const;

const DEG = Math.PI / 180;

/** 允许叠加“捧腹大笑”身体姿态的自由站立/轻反应动作，避免干扰工位、坐姿、边缘躲藏或拖拽提溜。 */
const BELLY_LAUGH_CLIPS = new Set<VrmClipId>([
  'idle',
  'jumping',
  'waving',
  'walking-left',
  'walking-right',
  'running',
  'running-left',
  'running-right',
  'waiting',
  'review',
]);

const BELLY_LAUGH_BONES: readonly VRMHumanBoneName[] = [
  'spine',
  'chest',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'rightUpperArm',
  'rightLowerArm',
];

/** 晕头转向时脑袋每秒转过的弧度，与头顶星星的环绕速度一致。 */
const DIZZY_SPIN_RATE = 5.2;
/** 眩晕时四肢只剩缓慢晃荡。 */
const DIZZY_CLIP_SPEED = 0.3;

interface CompiledCorrectiveTrigger {
  bone: THREE.Object3D;
  conversion: THREE.Quaternion;
  conversionInv: THREE.Quaternion;
  inverseRest: THREE.Quaternion;
  target: THREE.Quaternion;
  low: number;
  high: number;
}

interface CompiledCorrectiveRule {
  expression: string;
  triggers: CompiledCorrectiveTrigger[];
}

export interface VrmPoseCommand {
  clipId: VrmClipId;
  /** 一次性动作播完是否需要回调通知上层 */
  notifyOnce?: boolean;
  /** 可选覆盖表情（与骨骼动作完全正交叠加） */
  expression?: PetExpressionId;
  /** 表情叠加强度 [0, 1] */
  expressionWeight?: number;
  /** 由编排器同步的动作进度：专属动作据此与表情、粒子同拍，走路与跑步据此跟上位移 */
  clipProgress?: number;
  /** 切换到该动作的淡入时长（秒），缺省用动作自身的设置 */
  clipFadeSec?: number;
  /** 连续视线瞄准点（归一化 [-1, 1]，向右/向下为正） */
  lookX?: number;
  lookY?: number;
  /** 是否开启视线追踪 */
  lookActive?: boolean;
  /** 根节点 3D 世界位置偏移 */
  position?: { x: number; y: number; z: number };
  /** 根节点 3D 欧拉角（弧度） */
  rotation?: { x: number; y: number; z: number };
  /** 围绕腰部支点在屏幕平面内摆动（弧度，拖拽提起专用） */
  waistPivotAngle?: number;
  /** 是否被晃晕：脑袋跟着打转，动作放慢 */
  dizzy?: boolean;
  /** 外部惯性风力（用于 SpringBone 头发/鲸尾/裙摆甩动） */
  inertiaX?: number;
  inertiaY?: number;
  /** 可选缩放脉冲（点击弹性） */
  scaleX?: number;
  scaleY?: number;
}

function quatFromWxyz(wxyz: readonly number[]): THREE.Quaternion {
  return new THREE.Quaternion(wxyz[1], wxyz[2], wxyz[3], wxyz[0]).normalize();
}

/** 首帧静置弹簧的步数（每步 1/60 秒）。实测约 45 步后裙摆与自然坐下的形状相差不到 0.3°。 */
const SPRING_SETTLE_STEPS = 60;

export class VrmAnimator {
  private readonly mixer: THREE.AnimationMixer;
  private readonly armClearance?: ArmClearance;
  private readonly clearArmsAfterSprings: boolean;
  private readonly helmetFx?: HelmetFxController;
  private readonly neroWorkRig?: NeroWorkRig;
  private readonly tailSway?: TailSway;
  private readonly actions = new Map<VrmClipId, THREE.AnimationAction>();
  private readonly rhythmJoints: {
    settings: VRMSpringBoneJoint['settings'];
    power: number;
    gain: number;
  }[] = [];
  private readonly expressionWeights = new Map<string, number>();
  private readonly managedExpressions = new Set<string>(EXPRESSION_PRESETS);
  private readonly correctives: CompiledCorrectiveRule[] = [];
  private readonly lookTarget = new THREE.Object3D();
  private readonly livePivot = new THREE.Vector3();
  private readonly headWorldPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpPoseEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  private readonly tmpPoseQuat = new THREE.Quaternion();
  private readonly mioArmDirection = new THREE.Vector3();
  private readonly mioSleeveDirection = new THREE.Vector3();
  private readonly appliedLookOffset = new THREE.Quaternion();
  private hasAppliedLookOffset = false;
  private readonly poseOverlayBases = new Map<VRMHumanBoneName, THREE.Quaternion>();
  private readonly appliedPoseOverlays = new Set<VRMHumanBoneName>();
  private bellyLaughBlend = 0;
  private bellyLaughPhase = 0;
  private dizzyBlend = 0;
  private dizzyPhase = 0;
  private readonly neckY: number;
  /** 站立时腰部的位置，用于把鼠标抓取点换算成位移。 */
  readonly waistPivot = new THREE.Vector3(0, 0.4, 0);
  private currentClip?: VrmClipId;
  private currentAction?: THREE.AnimationAction;
  private clipFinished = false;
  private springsReady = false;
  private blinkTimer = 2.4;
  private blinkPhase = -1;
  private lookSmoothed = new THREE.Vector2(0, 0);

  constructor(
    private readonly asset: LoadedVrmAsset,
    private readonly manifest: PetManifest,
    scene: THREE.Scene,
    poseCorrectives?: PoseCorrectiveConfig,
    workScene?: WorkScene3D,
  ) {
    this.mixer = new THREE.AnimationMixer(asset.vrm.scene);
    this.clearArmsAfterSprings = manifest.id === 'deep-3d' || manifest.id === 'mio-3d';
    const rhythmGain =
      manifest.id === 'deep-3d'
        ? (name: string) => (name.startsWith('tail_') ? 14 : /^(hair|ahoge)_/.test(name) ? 8 : 0)
        : manifest.id === 'mio-3d'
          ? (name: string) => (name.startsWith('ear_') ? 7 : name.startsWith('hair_') ? 4 : 0)
          : undefined;
    if (rhythmGain && asset.vrm.springBoneManager) {
      // 给耳朵与头发补足横向响应，裙摆仍沿用通用惯性。
      for (const { bone, settings } of asset.vrm.springBoneManager.joints) {
        const gain = rhythmGain(bone.name);
        if (gain) this.rhythmJoints.push({ settings, power: settings.gravityPower, gain });
      }
    }
    if (manifest.id === 'deep-3d') this.tailSway = TailSway.create(asset.vrm);
    if (manifest.armClearance) {
      this.armClearance = new ArmClearance(
        asset.vrm,
        manifest.armClearance,
        this.clearArmsAfterSprings,
      );
    }
    if (manifest.helmetFx) {
      this.helmetFx = new HelmetFxController(
        asset.vrm.scene,
        scene,
        manifest.helmetFx,
        asset.vrm.humanoid.getNormalizedBoneNode('head'),
      );
    }
    if (manifest.id === 'nero-padoru-3d') {
      this.neroWorkRig = NeroWorkRig.create(asset, workScene);
    }

    // 收集清单映射中的所有自定义表情名（如 excited、sleepy、mouthClosed），确保清除时绝不残留
    if (manifest.expressionMap) {
      for (const target of Object.values(manifest.expressionMap)) {
        if (target) this.managedExpressions.add(target);
      }
    }

    // 编译可选的姿态校正形态键规则
    if (poseCorrectives?.correctives && asset.vrm.humanoid) {
      for (const rule of poseCorrectives.correctives) {
        if (!asset.vrm.expressionManager?.getExpression(rule.expression)) continue;
        const triggers: CompiledCorrectiveTrigger[] = [];
        let valid = true;
        for (const t of rule.triggers) {
          const bone = asset.vrm.humanoid.getRawBoneNode(t.vrm_humanoid_bone as VRMHumanBoneName);
          if (!bone) {
            valid = false;
            break;
          }
          const conversion = quatFromWxyz(t.vrm_to_blender_basis_quaternion_wxyz);
          triggers.push({
            bone,
            conversion,
            conversionInv: conversion.clone().invert(),
            inverseRest: quatFromWxyz(t.vrm_raw_local_rest_quaternion_wxyz).invert(),
            target: quatFromWxyz(t.target_quaternion_wxyz),
            low: t.cos_zero,
            high: t.cos_full,
          });
        }
        if (valid && triggers.length > 0) {
          this.correctives.push({ expression: rule.expression, triggers });
        }
      }
    }

    // 根据实际归一化后的骨骼高度确定视线基准与拖拽时的腰部支点
    asset.root.updateMatrixWorld(true);
    const neckNode =
      asset.vrm.humanoid?.getNormalizedBoneNode('neck') ??
      asset.vrm.humanoid?.getNormalizedBoneNode('head');
    if (neckNode) {
      neckNode.getWorldPosition(this.headWorldPos);
      this.neckY = Math.max(0.35, Math.min(0.85, this.headWorldPos.y));
    } else {
      this.neckY = 0.65;
    }
    // Q 版模型的脊椎骨偏高，落在后背；髋骨才贴近看到的腰线。
    asset.vrm.humanoid?.getNormalizedBoneNode('hips')?.getWorldPosition(this.waistPivot);

    this.lookTarget.position.set(0, this.neckY + 0.08, 2.2);
    scene.add(this.lookTarget);
    if (asset.vrm.lookAt) {
      asset.vrm.lookAt.target = this.lookTarget;
    }

    for (const [id, clip] of asset.clips.entries()) {
      const action = this.mixer.clipAction(clip);
      const spec = SHARED_VRMA_CLIPS[id];
      if (!spec.loop) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      } else {
        action.setLoop(THREE.LoopRepeat, Infinity);
      }
      this.actions.set(id, action);
    }

    this.mixer.addEventListener('finished', (event) => {
      if (event.action === this.currentAction) {
        this.clipFinished = true;
      }
    });
  }

  get activeClip(): VrmClipId | undefined {
    return this.currentClip;
  }

  get isClipFinished(): boolean {
    return this.clipFinished;
  }

  resetWorkPose(): void {
    this.neroWorkRig?.resetWorkPose();
  }

  resetHelmetFx(): void {
    this.helmetFx?.reset();
  }

  playClip(clipId: VrmClipId, forceRestart = false, fadeSec?: number): void {
    if (this.currentClip === clipId && !forceRestart) return;
    const next = this.actions.get(clipId) ?? this.actions.get('idle');
    if (!next) return;

    const spec = SHARED_VRMA_CLIPS[clipId];
    const prev = this.currentAction;
    this.currentClip = clipId;
    this.clipFinished = false;

    next.reset();
    next.enabled = true;
    next.setEffectiveTimeScale(1);
    next.setEffectiveWeight(1);
    next.play();

    if (prev && prev !== next) {
      prev.crossFadeTo(next, fadeSec ?? spec.fadeSec, false);
    }
    this.currentAction = next;
  }

  private resolveExpressionName(id: PetExpressionId | undefined): string | undefined {
    if (!id) return undefined;
    const mapped = this.manifest.expressionMap?.[id] ?? DEFAULT_EXPRESSION_MAP[id];
    const manager = this.asset.vrm.expressionManager;
    if (manager && mapped && !manager.getExpression(mapped)) {
      return DEFAULT_EXPRESSION_MAP[id];
    }
    return mapped;
  }

  private updateExpressions(dt: number, command: VrmPoseCommand): void {
    const manager = this.asset.vrm.expressionManager;
    if (!manager) return;

    const { clipId, clipProgress = 0, expressionWeight: targetWeight = 1 } = command;
    // Mio 的表情贴片会接管眨眼。笛曲中间一拍短暂交给双眼闭合的原生贴片。
    const fluteBlink =
      this.manifest.id === 'mio-3d' &&
      clipId === 'mio-flute-serenade' &&
      clipProgress >= 0.37 &&
      clipProgress < 0.52 &&
      Boolean(manager.getExpression(VRMExpressionPresetName.Blink));
    const expression = fluteBlink ? undefined : command.expression;
    const activeName = this.resolveExpressionName(expression);
    if (activeName) this.managedExpressions.add(activeName);

    const blend = 1 - Math.exp(-14 * dt);
    for (const name of this.managedExpressions) {
      const exprObj = manager.getExpression(name);
      if (!exprObj) continue;
      const desired = name === activeName ? Math.max(0, Math.min(1, targetWeight)) : 0;
      let next: number;
      if (exprObj.isBinary) {
        // 含表情叠层的二值表情直接清晰切换，避免缓慢插值跨越 0.5 阈值时产生延迟
        next = desired > 0.35 ? 1 : 0;
      } else {
        const prev = this.expressionWeights.get(name) ?? 0;
        next = prev + (desired - prev) * blend;
        if (next < 0.004) next = 0;
      }
      this.expressionWeights.set(name, next);
      manager.setValue(name, next);
    }

    // 自然眨眼：若模型自带独立 sleepy 表情则交由原生 overrideBlink 接管，wink 单眼眨期间也暂停双眼自动眨眼
    const hasNativeSleepy = Boolean(manager.getExpression('sleepy'));
    const activeExprObj = activeName ? manager.getExpression(activeName) : undefined;
    const blocksBlink = activeExprObj?.overrideBlink === 'block';
    const suppressBlink =
      fluteBlink ||
      blocksBlink ||
      expression === 'happy' ||
      expression === 'wink' ||
      (expression === 'sleepy' && !hasNativeSleepy);
    let blinkWeight = fluteBlink ? 1 : expression === 'sleepy' && !hasNativeSleepy ? 0.72 : 0;

    if (!suppressBlink) {
      if (this.blinkPhase >= 0) {
        this.blinkPhase += dt / 0.16;
        if (this.blinkPhase >= 1) {
          this.blinkPhase = -1;
          this.blinkTimer = 2.6 + Math.random() * 2.8;
        } else {
          blinkWeight = Math.sin(this.blinkPhase * Math.PI);
        }
      } else {
        this.blinkTimer -= dt;
        if (this.blinkTimer <= 0) {
          this.blinkPhase = 0;
        }
      }
    } else {
      this.blinkPhase = -1;
    }

    if (manager.getExpression(VRMExpressionPresetName.Blink)) {
      manager.setValue(VRMExpressionPresetName.Blink, blinkWeight);
    }
  }

  private updatePoseCorrectives(): void {
    if (this.correctives.length === 0) return;
    const manager = this.asset.vrm.expressionManager;
    if (!manager) return;

    // 先将归一化人形骨骼同步至原始骨骼，再按 Blender 标定四元数规则计算防穿模校正权重
    this.asset.vrm.humanoid?.update();
    for (const rule of this.correctives) {
      let weight = 1;
      for (const t of rule.triggers) {
        this.tmpQuat
          .copy(t.bone.quaternion)
          .premultiply(t.inverseRest)
          .premultiply(t.conversion)
          .multiply(t.conversionInv)
          .normalize();
        const dot = Math.abs(this.tmpQuat.dot(t.target));
        const span = t.high - t.low;
        const normalized =
          span > 1e-6 ? THREE.MathUtils.clamp((dot - t.low) / span, 0, 1) : dot >= t.high ? 1 : 0;
        weight *= 0.5 - 0.5 * Math.cos(Math.PI * normalized);
      }
      manager.setValue(rule.expression, weight);
    }
  }

  private clearAppliedPoseOverlays(): void {
    if (!this.appliedPoseOverlays.size) return;
    const humanoid = this.asset.vrm.humanoid;
    if (humanoid) {
      for (const name of this.appliedPoseOverlays) {
        humanoid.getNormalizedBoneNode(name)?.quaternion.copy(this.poseOverlayBases.get(name)!);
      }
    }
    this.appliedPoseOverlays.clear();
  }

  private savePoseOverlay(name: VRMHumanBoneName, bone: THREE.Object3D): void {
    if (this.appliedPoseOverlays.has(name)) return;
    let saved = this.poseOverlayBases.get(name);
    if (!saved) {
      saved = new THREE.Quaternion();
      this.poseOverlayBases.set(name, saved);
    }
    saved.copy(bone.quaternion);
    this.appliedPoseOverlays.add(name);
  }

  private adjustMioSleeves(): void {
    const { humanoid } = this.asset.vrm;
    for (const side of ['left', 'right'] as const) {
      const name = `${side}UpperArm` as const;
      const bone = humanoid.getNormalizedBoneNode(name);
      if (!bone) continue;
      const sign = side === 'left' ? 1 : -1;
      const arm = this.mioArmDirection.set(sign, 0, 0).applyQuaternion(bone.quaternion);
      // 厚肩袖在体侧需要撑开。上臂向前离开躯干后，平滑还原动画的肘位。
      const shoulder = humanoid.getNormalizedBoneNode(`${side}Shoulder`);
      const forward = shoulder
        ? this.mioSleeveDirection.copy(arm).applyQuaternion(shoulder.quaternion).z
        : arm.z;
      const support = 1 - THREE.MathUtils.smoothstep(forward, 0.56, 0.82);
      if (arm.y >= 0.38 || support === 0) continue;
      const y = THREE.MathUtils.lerp(arm.y, Math.max(-0.13, arm.y), support);
      const horizontal = Math.sqrt(1 - y * y);
      const minSpread = 0.86 * (1 - THREE.MathUtils.smoothstep(y, 0.1, 0.38));
      const sideLimit = Math.acos(Math.min(1, minSpread / horizontal));
      const limit = THREE.MathUtils.lerp(Math.PI, sideLimit, support);
      const yaw = THREE.MathUtils.clamp(Math.atan2(arm.z, sign * arm.x), -limit, limit);
      const sleeve = this.mioSleeveDirection.set(
        sign * horizontal * Math.cos(yaw),
        y,
        horizontal * Math.sin(yaw),
      );
      if (sleeve.dot(arm) >= 1 - 1e-8) continue;
      this.savePoseOverlay(name, bone);
      this.tmpPoseQuat.setFromUnitVectors(arm, sleeve);
      bone.quaternion.premultiply(this.tmpPoseQuat);
    }
  }

  private updateExpressionPose(dt: number, command: VrmPoseCommand): void {
    const poseMap = this.manifest.expressionPoses;
    if (!poseMap) return;

    const activePose =
      command.expression &&
      (command.expressionWeight ?? 1) > 0.25 &&
      BELLY_LAUGH_CLIPS.has(command.clipId)
        ? poseMap[command.expression]
        : undefined;
    const desired = activePose === 'belly-laugh' ? 1 : 0;
    const smooth = dt > 0 ? 1 - Math.exp(-12 * dt) : 1;
    this.bellyLaughBlend += (desired - this.bellyLaughBlend) * smooth;
    if (this.bellyLaughBlend < 0.005) {
      this.bellyLaughBlend = 0;
      this.bellyLaughPhase = 0;
      return;
    }

    const humanoid = this.asset.vrm.humanoid;
    if (!humanoid) return;

    this.bellyLaughPhase += dt * 26;
    const bob = Math.sin(this.bellyLaughPhase);
    const sway = Math.sin(this.bellyLaughPhase * 0.5);
    const pat = Math.sin(this.bellyLaughPhase + 0.7);
    const w = this.bellyLaughBlend;

    // 备份本帧 Mixer 基础旋转，确保下帧采样前精确还原无累积漂移
    for (const name of BELLY_LAUGH_BONES) {
      const bone = humanoid.getNormalizedBoneNode(name);
      if (!bone) continue;
      this.savePoseOverlay(name, bone);
    }

    const blendBone = (
      name: VRMHumanBoneName,
      rxDeg: number,
      ryDeg: number,
      rzDeg: number,
      mode: 'slerp' | 'offset',
    ) => {
      const bone = humanoid.getNormalizedBoneNode(name);
      if (!bone) return;
      this.tmpPoseEuler.set(rxDeg * DEG, ryDeg * DEG, rzDeg * DEG, 'XYZ');
      this.tmpPoseQuat.setFromEuler(this.tmpPoseEuler);
      if (mode === 'slerp') {
        bone.quaternion.slerp(this.tmpPoseQuat, w).normalize();
      } else {
        this.tmpQuat.identity().slerp(this.tmpPoseQuat, w);
        bone.quaternion.multiply(this.tmpQuat).normalize();
      }
    };

    // 捧腹大笑：脊柱/胸/头欢快后仰并伴随笑声节奏颤动，双臂向前内收捧住圆肚子轻拍
    blendBone('spine', -5 - 2.5 * bob, 0, 1.5 * sway, 'offset');
    blendBone('chest', -7 - 3.5 * bob, 0, 2.5 * sway, 'offset');
    blendBone('head', -7 - 3.0 * bob, 0, -2.0 * sway, 'offset');
    blendBone('leftUpperArm', -10, -46, -(44 + 4 * pat), 'slerp');
    blendBone('leftLowerArm', 0, -(44 + 6 * pat), -8, 'slerp');
    blendBone('rightUpperArm', -10, 46, 44 + 4 * pat, 'slerp');
    blendBone('rightLowerArm', 0, 44 + 6 * pat, 8, 'slerp');
  }

  /** 眩晕时脑袋歪着画圈，清醒后平滑收回。 */
  private updateDizzyPose(dt: number, dizzy: boolean): void {
    this.dizzyBlend += ((dizzy ? 1 : 0) - this.dizzyBlend) * (1 - Math.exp(-7 * dt));
    if (!dizzy && this.dizzyBlend < 0.005) {
      this.dizzyBlend = 0;
      this.dizzyPhase = 0;
      return;
    }
    const head = this.asset.vrm.humanoid?.getNormalizedBoneNode('head');
    if (!head) return;
    this.dizzyPhase += dt * DIZZY_SPIN_RATE;
    const w = this.dizzyBlend * DEG;
    this.savePoseOverlay('head', head);
    this.tmpPoseEuler.set(
      9 * Math.cos(this.dizzyPhase) * w,
      0,
      13 * Math.sin(this.dizzyPhase) * w,
      'XYZ',
    );
    head.quaternion.multiply(this.tmpPoseQuat.setFromEuler(this.tmpPoseEuler)).normalize();
  }

  private clearAppliedLookOffset(): void {
    if (!this.hasAppliedLookOffset) return;
    const head = this.asset.vrm.humanoid?.getNormalizedBoneNode('head');
    if (head) {
      head.quaternion.multiply(this.tmpQuat.copy(this.appliedLookOffset).invert()).normalize();
    }
    this.appliedLookOffset.identity();
    this.hasAppliedLookOffset = false;
  }

  private updateLookAt(dt: number, command: VrmPoseCommand): void {
    const desiredX = command.lookActive ? Math.max(-1, Math.min(1, command.lookX ?? 0)) : 0;
    const desiredY = command.lookActive ? Math.max(-1, Math.min(1, command.lookY ?? 0)) : 0;
    const smooth = 1 - Math.exp(-9 * dt);
    this.lookSmoothed.x += (desiredX - this.lookSmoothed.x) * smooth;
    this.lookSmoothed.y += (desiredY - this.lookSmoothed.y) * smooth;

    // 锚定到实时头骨世界坐标，保证站姿、坐姿与蜷缩态下的瞳孔视线方向均精确
    const vrm: VRM = this.asset.vrm;
    const head = vrm.humanoid?.getNormalizedBoneNode('head');
    if (head) {
      head.getWorldPosition(this.headWorldPos);
      this.lookTarget.position.set(
        this.headWorldPos.x + this.lookSmoothed.x * 1.15,
        this.headWorldPos.y - this.lookSmoothed.y * 0.72,
        this.headWorldPos.z + 2.0,
      );
      if (Math.hypot(this.lookSmoothed.x, this.lookSmoothed.y) > 0.005) {
        // 使用可逆四元数叠加并记录本帧偏移，下帧在 AnimationMixer 采样前还原，
        // 避免关键帧静止或 LoopOnce 钳位时 Three.js 跳过覆写导致头部无限累加旋转。
        this.tmpEuler.set(this.lookSmoothed.y * 0.14, this.lookSmoothed.x * 0.24, 0, 'YXZ');
        this.appliedLookOffset.setFromEuler(this.tmpEuler);
        head.quaternion.multiply(this.appliedLookOffset).normalize();
        this.hasAppliedLookOffset = true;
      }
    } else {
      const rootPos = this.asset.root.position;
      this.lookTarget.position.set(
        rootPos.x + this.lookSmoothed.x * 1.15,
        rootPos.y + this.neckY + 0.08 - this.lookSmoothed.y * 0.72,
        rootPos.z + 2.0,
      );
    }
  }

  private updateRootTransform(command: VrmPoseCommand): void {
    const root = this.asset.root;
    const pos = command.position ?? { x: 0, y: 0, z: 0 };
    const rot = command.rotation ?? { x: 0, y: 0, z: 0 };
    const sx = command.scaleX ?? 1;
    const sy = command.scaleY ?? 1;

    if (command.waistPivotAngle !== undefined) {
      // 先转朝向再在屏幕平面内摆动，缩放与旋转都以当前动作中的腰部为不动点。
      const waist = this.asset.vrm.humanoid?.getNormalizedBoneNode('hips');
      if (waist) root.worldToLocal(waist.getWorldPosition(this.livePivot));
      else this.livePivot.copy(this.waistPivot);
      root.rotation.set(rot.x, rot.y, rot.z + command.waistPivotAngle, 'ZYX');
      root.scale.set(sx, sy, (sx + sy) * 0.5);
      root.position
        .set(pos.x, pos.y, pos.z)
        .add(this.livePivot)
        .sub(this.livePivot.multiply(root.scale).applyEuler(root.rotation));
    } else {
      root.position.set(pos.x, pos.y, pos.z);
      root.rotation.set(rot.x, rot.y, rot.z, 'XYZ');
      root.scale.set(sx, sy, (sx + sy) * 0.5);
    }
    root.updateWorldMatrix(true, false);
  }

  private updateSpringBones(
    dt: number,
    clipId: VrmClipId,
    inertiaX = 0,
    inertiaY = 0,
    rhythmic = false,
  ): void {
    const springManager = this.asset.vrm.springBoneManager;
    if (springManager && (Math.abs(inertiaX) > 1e-3 || Math.abs(inertiaY) > 1e-3)) {
      for (const joint of springManager.joints) {
        const dir = joint.settings.gravityDir;
        dir.set(-inertiaX * 0.45, -1 + inertiaY * 0.2, 0).normalize();
      }
    } else if (springManager) {
      for (const joint of springManager.joints) {
        joint.settings.gravityDir.set(0, -1, 0);
      }
    }
    if (springManager && !this.springsReady) {
      // 弹簧仍记着载入时的位置：three-vrm 读入 VRM 1.0 时未先更新世界矩阵，之后模型又经过缩放、平移
      // 并换上首个动作的姿态。须按首帧姿态重置，否则尾巴、头发与裙摆会先翻到错误的一侧再甩回来。
      this.asset.vrm.humanoid.update();
      this.asset.root.updateMatrixWorld(true);
      springManager.reset();
      // 重置得到的是站姿下垂的裙摆。以坐姿开场时它会穿过抬起的大腿，首次碰撞便把下摆整节掀翻，
      // 十几帧后才落回腿面。因此显示前先在首帧姿态下静置，直到与碰撞体达到平衡。
      for (let step = 0; step < SPRING_SETTLE_STEPS; step++) springManager.update(1 / 60);
      this.springsReady = true;
    }
    if (rhythmic) {
      for (const { settings, power, gain } of this.rhythmJoints) {
        const direction = settings.gravityDir.set(-inertiaX * gain, -1 + inertiaY * 2, 0);
        settings.gravityPower = power * direction.length();
        direction.normalize();
      }
    }
    this.tailSway?.apply(dt, clipId, inertiaX, inertiaY, rhythmic);
    this.asset.vrm.update(dt);
    this.tailSway?.restore();
    if (rhythmic) {
      for (const { settings, power } of this.rhythmJoints) settings.gravityPower = power;
    }
  }

  update(dtSec: number, command: VrmPoseCommand, forceRestart = false): void {
    const dt = Math.max(0, Math.min(0.05, dtSec));
    this.clearAppliedLookOffset();
    this.neroWorkRig?.clearArms();
    this.armClearance?.clear();
    this.clearAppliedPoseOverlays();
    this.playClip(command.clipId, forceRestart, command.clipFadeSec);
    if (this.currentAction && command.clipProgress !== undefined) {
      this.currentAction.time =
        THREE.MathUtils.clamp(command.clipProgress, 0, 1) * this.currentAction.getClip().duration;
      this.currentAction.paused = true;
    } else if (this.currentAction?.paused && !this.clipFinished) {
      this.currentAction.paused = false;
    }
    if (this.currentAction) {
      this.currentAction.timeScale = 1 - (1 - DIZZY_CLIP_SPEED) * this.dizzyBlend;
    }
    this.mixer.update(dt);
    this.updateExpressionPose(dt, command);
    this.updateDizzyPose(dt, command.dizzy ?? false);
    if (
      this.manifest.id === 'mio-3d' &&
      (command.clipId === 'idle' || command.clipId.startsWith('mio-'))
    ) {
      this.adjustMioSleeves();
    }
    if (!this.clearArmsAfterSprings) this.armClearance?.update(dt);
    this.updateRootTransform(command);
    this.neroWorkRig?.update(dt, command.clipId);
    this.updateLookAt(dt, command);
    this.updateExpressions(dt, command);
    this.asset.mioHands?.update(
      this.actions.get('mio-flute-serenade'),
      this.actions.get('mio-diary-jot'),
    );
    this.updatePoseCorrectives();
    const rhythmic = command.clipId.startsWith('deep-') || command.clipId.startsWith('mio-');
    this.updateSpringBones(
      dt,
      command.clipId,
      command.inertiaX ?? 0,
      command.inertiaY ?? 0,
      rhythmic,
    );
    if (this.clearArmsAfterSprings && this.armClearance) {
      // 避让本帧已经摆动的裙摆，再把校正后的肩肘姿态同步到渲染骨骼。
      this.armClearance.update(dt);
      this.asset.vrm.humanoid.update();
    }
    this.asset.mioProps?.update(
      this.actions.get('mio-flute-serenade'),
      this.actions.get('mio-diary-jot'),
      command.inertiaX ?? 0,
    );
    // VRM 更新先同步原始骨架及材质表情，再用最终姿态发射并覆盖眼片发光。
    this.helmetFx?.update(dt, command.expression, command.expressionWeight);
  }

  dispose(scene: THREE.Scene): void {
    this.clearAppliedLookOffset();
    this.helmetFx?.dispose();
    this.neroWorkRig?.dispose();
    this.tailSway?.dispose();
    this.armClearance?.dispose();
    this.clearAppliedPoseOverlays();
    this.bellyLaughBlend = 0;
    this.bellyLaughPhase = 0;
    this.mixer.stopAllAction();
    this.asset.mioHands?.update();
    this.asset.mioProps?.reset();
    scene.remove(this.lookTarget);
  }
}
