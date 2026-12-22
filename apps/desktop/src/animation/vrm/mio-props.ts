import * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { VRM } from '@pixiv/three-vrm';
import { MIO_PROP_URLS, type MioPropId } from '../../assets/props';

const { clamp, smoothstep } = THREE.MathUtils;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const WORLD_FORWARD = new THREE.Vector3(0, 0, 1);

const propBufferCache = new Map<string, Promise<ArrayBuffer>>();

function fetchPropBuffer(url: string): Promise<ArrayBuffer> {
  const cached = propBufferCache.get(url);
  if (cached) return cached;
  const promise = fetch(url).then(
    (response) => {
      if (!response.ok) {
        propBufferCache.delete(url);
        throw new Error(`加载 Mio 道具失败（${response.status}）：${url}`);
      }
      return response.arrayBuffer();
    },
    (error: unknown) => {
      propBufferCache.delete(url);
      throw error;
    },
  );
  propBufferCache.set(url, promise);
  return promise;
}

function actionWeight(
  action: THREE.AnimationAction | undefined,
  envelope: (u: number) => number,
): number {
  if (!action?.isScheduled()) return 0;
  const duration = action.getClip().duration;
  if (duration <= 0) return 0;
  return clamp(action.getEffectiveWeight() * envelope(action.time / duration), 0, 1);
}

function fluteEnvelope(u: number): number {
  return smoothstep(u, 0.16, 0.24) * (1 - smoothstep(u, 0.72, 0.82));
}

function diaryEnvelope(u: number): number {
  return smoothstep(u, 0.08, 0.17) * (1 - smoothstep(u, 0.77, 0.87));
}

function preparePropScene(scene: THREE.Object3D, name: string): THREE.Group {
  const holder = new THREE.Group();
  holder.name = name;
  holder.visible = false;
  scene.traverse((obj) => {
    obj.frustumCulled = false;
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });
  holder.add(scene);
  return holder;
}

/**
 * Mio 专属动作的 3D 实物道具控制器：
 * - `mio-flute-serenade`：送行之笛（按双腕连线动态对齐笛身，流苏节点保持重力垂坠并随律动轻摆）
 * - `mio-diary-jot`：摊开的日记本（托于左手掌面）+ 钢笔（握于右手并随落笔节奏触纸书写）
 */
export class MioProps {
  readonly group = new THREE.Group();
  readonly flute: THREE.Group;
  readonly diary: THREE.Group;
  readonly pen: THREE.Group;

  private readonly tassel?: THREE.Object3D;
  private readonly leftHand: THREE.Object3D;
  private readonly rightHand: THREE.Object3D;
  private readonly rightThumbDistal?: THREE.Object3D;
  private readonly rightIndexDistal?: THREE.Object3D;
  private readonly rightMiddleDistal?: THREE.Object3D;
  private readonly unitScale: number;

  // 复用临时数学对象，避免 60 FPS 热路径 GC
  private readonly invRoot = new THREE.Matrix4();
  private readonly rootWorldQuat = new THREE.Quaternion();
  private readonly invRootQuat = new THREE.Quaternion();
  private readonly leftPos = new THREE.Vector3();
  private readonly rightPos = new THREE.Vector3();
  private readonly leftQuat = new THREE.Quaternion();
  private readonly rightQuat = new THREE.Quaternion();
  private readonly fingerPos = new THREE.Vector3();
  private readonly fingerQuat = new THREE.Quaternion();
  private readonly vecA = new THREE.Vector3();
  private readonly vecB = new THREE.Vector3();
  private readonly vecC = new THREE.Vector3();
  private readonly axisX = new THREE.Vector3();
  private readonly axisY = new THREE.Vector3();
  private readonly axisZ = new THREE.Vector3();
  private readonly basisMat = new THREE.Matrix4();
  private readonly propQuat = new THREE.Quaternion();
  private readonly gripOffset = new THREE.Vector3();
  private readonly bookPlaneOrigin = new THREE.Vector3();
  private readonly bookPlaneNormal = new THREE.Vector3();
  private readonly penNibWorld = new THREE.Vector3();
  private readonly penAxisWorld = new THREE.Vector3();

  private constructor(
    private readonly root: THREE.Group,
    leftHand: THREE.Object3D,
    rightHand: THREE.Object3D,
    rightThumbDistal: THREE.Object3D | undefined,
    rightIndexDistal: THREE.Object3D | undefined,
    rightMiddleDistal: THREE.Object3D | undefined,
    unitScale: number,
    fluteScene: THREE.Object3D,
    diaryScene: THREE.Object3D,
    penScene: THREE.Object3D,
  ) {
    this.group.name = 'mio-props';
    this.leftHand = leftHand;
    this.rightHand = rightHand;
    this.rightThumbDistal = rightThumbDistal;
    this.rightIndexDistal = rightIndexDistal;
    this.rightMiddleDistal = rightMiddleDistal;
    this.unitScale = unitScale;

    this.flute = preparePropScene(fluteScene, 'mio-prop-flute');
    this.diary = preparePropScene(diaryScene, 'mio-prop-diary');
    this.pen = preparePropScene(penScene, 'mio-prop-pen');
    this.tassel = fluteScene.getObjectByName('FluteTassel') ?? undefined;

    this.group.add(this.flute, this.diary, this.pen);
    this.root.add(this.group);
  }

  static async load(
    vrm: VRM,
    root: THREE.Group,
    loader: GLTFLoader,
  ): Promise<MioProps | undefined> {
    const leftHand = vrm.humanoid?.getNormalizedBoneNode('leftHand');
    const rightHand = vrm.humanoid?.getNormalizedBoneNode('rightHand');
    if (!leftHand || !rightHand) return undefined;
    const rightThumbDistal = vrm.humanoid?.getNormalizedBoneNode('rightThumbDistal') ?? undefined;
    const rightIndexDistal = vrm.humanoid?.getNormalizedBoneNode('rightIndexDistal') ?? undefined;
    const rightMiddleDistal = vrm.humanoid?.getNormalizedBoneNode('rightMiddleDistal') ?? undefined;

    const loadScene = async (id: MioPropId): Promise<THREE.Object3D> => {
      const buffer = await fetchPropBuffer(MIO_PROP_URLS[id]);
      const gltf = await loader.parseAsync(buffer.slice(0), '');
      return gltf.scene;
    };

    const [fluteScene, diaryScene, penScene] = await Promise.all([
      loadScene('mio-flute'),
      loadScene('mio-diary'),
      loadScene('mio-pen'),
    ]);

    return new MioProps(
      root,
      leftHand,
      rightHand,
      rightThumbDistal,
      rightIndexDistal,
      rightMiddleDistal,
      vrm.scene.scale.x || 1,
      fluteScene,
      diaryScene,
      penScene,
    );
  }

  reset(): void {
    this.flute.visible = false;
    this.diary.visible = false;
    this.pen.visible = false;
    if (this.tassel) this.tassel.rotation.set(0, 0, 0);
  }

  update(
    fluteAction?: THREE.AnimationAction,
    diaryAction?: THREE.AnimationAction,
    inertiaX = 0,
  ): void {
    const fluteWeight = actionWeight(fluteAction, fluteEnvelope);
    const diaryWeight = actionWeight(diaryAction, diaryEnvelope);

    if (fluteWeight < 0.005 && diaryWeight < 0.005) {
      if (this.flute.visible || this.diary.visible || this.pen.visible) this.reset();
      return;
    }

    this.root.updateMatrixWorld(true);
    this.invRoot.copy(this.root.matrixWorld).invert();
    this.root.getWorldQuaternion(this.rootWorldQuat);
    this.invRootQuat.copy(this.rootWorldQuat).invert();

    if (fluteWeight >= 0.005) {
      this.updateFlute(fluteWeight, inertiaX);
    } else {
      this.flute.visible = false;
    }

    if (diaryWeight >= 0.005) {
      this.updateDiaryAndPen(diaryWeight);
    } else {
      this.diary.visible = false;
      this.pen.visible = false;
    }
  }

  private setWorldTransform(
    target: THREE.Group,
    worldPos: THREE.Vector3,
    worldQuat: THREE.Quaternion,
    scale: number,
  ): void {
    target.position.copy(worldPos).applyMatrix4(this.invRoot);
    target.quaternion.copy(this.invRootQuat).multiply(worldQuat).normalize();
    target.scale.setScalar(scale);
    target.visible = true;
  }

  private updateFlute(weight: number, inertiaX: number): void {
    const s = this.unitScale;
    this.leftHand.getWorldPosition(this.leftPos);
    this.leftHand.getWorldQuaternion(this.leftQuat);
    this.rightHand.getWorldPosition(this.rightPos);
    this.rightHand.getWorldQuaternion(this.rightQuat);

    // 手掌握点（沿手骨延伸方向约 4.6cm，并向掌心微偏让笛身落入卷曲指腹）
    this.gripOffset.set(0.046 * s, -0.007 * s, 0.004 * s).applyQuaternion(this.leftQuat);
    this.leftPos.add(this.gripOffset);
    this.gripOffset.set(-0.046 * s, -0.007 * s, 0.004 * s).applyQuaternion(this.rightQuat);
    this.rightPos.add(this.gripOffset);

    // 笛身轴向：从右手握点指向左手/吹口端（+X 朝吹口，-X 朝笛尾）
    this.axisX.subVectors(this.leftPos, this.rightPos);
    if (this.axisX.lengthSq() < 1e-6) {
      this.axisX.set(1, 0, 0).applyQuaternion(this.rootWorldQuat);
    } else {
      this.axisX.normalize();
    }

    // 正交基：+Z 朝前（孔位面向镜头），+Y 朝上，-Y 流苏自然下垂
    this.vecA.copy(WORLD_UP).applyQuaternion(this.rootWorldQuat);
    this.axisZ.crossVectors(this.axisX, this.vecA);
    if (this.axisZ.lengthSq() < 1e-6) {
      this.axisZ.copy(WORLD_FORWARD).applyQuaternion(this.rootWorldQuat);
    } else {
      this.axisZ.normalize();
    }
    this.axisY.crossVectors(this.axisZ, this.axisX).normalize();

    this.basisMat.makeBasis(this.axisX, this.axisY, this.axisZ);
    this.propQuat.setFromRotationMatrix(this.basisMat);

    // 笛身长 0.31m（吹口位于局部 x=+0.125m）。让笛身稳落于左掌前侧与右指指腹之间，
    // 吹口靠近唇线下方，红白缠绳与流苏自然垂落于左手侧下方且不穿手掌。
    const scale = (0.35 + 0.65 * weight) * 0.96 * s;
    this.vecB
      .copy(this.leftPos)
      .addScaledVector(this.axisX, -0.096 * s)
      .addScaledVector(this.axisY, 0.012 * s)
      .addScaledVector(this.axisZ, 0.005 * s);

    this.setWorldTransform(this.flute, this.vecB, this.propQuat, scale);

    // 流苏抵消笛身倾角保持重力竖直下垂，并叠加轻柔横向摆动
    if (this.tassel) {
      const tilt = Math.asin(clamp(this.axisX.dot(this.vecA), -0.8, 0.8));
      this.tassel.rotation.set(0, 0, -tilt + clamp(-inertiaX * 0.28, -0.25, 0.25));
    }
  }

  private updateDiaryAndPen(weight: number): void {
    const s = this.unitScale;
    const blend = 0.35 + 0.65 * weight;
    const diaryScale = blend * 0.88 * s;
    const penScale = blend * 0.86 * s;

    // 1. 日记本：紧贴左手掌面托举
    this.leftHand.getWorldPosition(this.leftPos);
    this.leftHand.getWorldQuaternion(this.leftQuat);
    this.gripOffset.set(0.044 * s, 0, 0).applyQuaternion(this.leftQuat);
    this.leftPos.add(this.gripOffset);

    // 左手掌心法线（归一化手骨中 -Y 为掌心朝向）作为书页向上法向 +Y
    this.axisY.set(0, -1, 0).applyQuaternion(this.leftQuat).normalize();
    // 书脊方向对齐角色前方（-Z 朝向角色外侧 / 书顶，+Z 朝向 Mio 胸前便于阅读），投影到掌面保持端正
    this.vecA.copy(WORLD_FORWARD).applyQuaternion(this.rootWorldQuat).negate();
    this.vecA.addScaledVector(this.axisY, -this.vecA.dot(this.axisY));
    if (this.vecA.lengthSq() < 1e-6) {
      this.axisZ.set(0, 0, -1).applyQuaternion(this.rootWorldQuat);
    } else {
      this.axisZ.copy(this.vecA).normalize();
    }
    this.axisX.crossVectors(this.axisY, this.axisZ).normalize();
    this.axisZ.crossVectors(this.axisX, this.axisY).normalize();

    this.basisMat.makeBasis(this.axisX, this.axisY, this.axisZ);
    this.propQuat.setFromRotationMatrix(this.basisMat);

    // 书底紧贴左手掌心（偏移 5.5mm 消除悬空），居中托稳同时覆盖右手书写轨迹
    this.vecB
      .copy(this.leftPos)
      .addScaledVector(this.axisY, 0.0055 * s)
      .addScaledVector(this.axisX, 0.014 * s)
      .addScaledVector(this.axisZ, -0.002 * s);

    this.setWorldTransform(this.diary, this.vecB, this.propQuat, diaryScale);

    // 记录摊开书页顶面平面（局部 y ≈ 0.0155m），用于防止钢笔尖穿透纸面
    this.bookPlaneNormal.copy(this.axisY);
    this.bookPlaneOrigin.copy(this.vecB).addScaledVector(this.axisY, 0.0155 * diaryScale);

    // 2. 钢笔：锚定在右手拇指、食指、中指指尖构成的真实三角握点中，笔杆顺虎口斜出
    this.rightHand.getWorldPosition(this.rightPos);
    this.rightHand.getWorldQuaternion(this.rightQuat);

    if (this.rightThumbDistal && this.rightIndexDistal && this.rightMiddleDistal) {
      this.rightPos.set(0, 0, 0);
      const addTip = (bone: THREE.Object3D, factor: number) => {
        bone.getWorldPosition(this.fingerPos);
        bone.getWorldQuaternion(this.fingerQuat);
        this.gripOffset.set(-0.01 * s, 0, 0).applyQuaternion(this.fingerQuat);
        this.fingerPos.add(this.gripOffset);
        this.rightPos.addScaledVector(this.fingerPos, factor);
      };
      addTip(this.rightThumbDistal, 0.45);
      addTip(this.rightIndexDistal, 0.35);
      addTip(this.rightMiddleDistal, 0.2);
      this.gripOffset.set(0.002 * s, -0.002 * s, 0.001 * s).applyQuaternion(this.rightQuat);
      this.rightPos.add(this.gripOffset);

      // 笔杆方向（+Y 从笔尖指向笔尾）沿手部局部虎口斜出（+X 朝腕、+Y 朝手背、+Z 朝虎口），
      // 既自然卡在拇指与食指虎口间，又随手腕书写摆动并避开食指背与下巴。
      this.penAxisWorld
        .set(0.38, 0.82, 0.42)
        .normalize()
        .applyQuaternion(this.rightQuat)
        .normalize();
    } else {
      // 无手指骨骼模型的兜底握持点
      this.gripOffset.set(-0.05 * s, -0.018 * s, 0.014 * s).applyQuaternion(this.rightQuat);
      this.rightPos.add(this.gripOffset);
      this.vecC.set(0, 0, 0.014 * s).applyQuaternion(this.rootWorldQuat);
      this.rightPos.add(this.vecC);

      this.vecA.set(-0.52, 1.0, 0.44).normalize().applyQuaternion(this.rootWorldQuat);
      this.vecB.set(0, 1, 0).applyQuaternion(this.rightQuat);
      this.penAxisWorld.copy(this.vecA).lerp(this.vecB, 0.16).normalize();
    }

    this.axisY.copy(this.penAxisWorld);
    this.vecA.copy(WORLD_FORWARD).applyQuaternion(this.rootWorldQuat);
    this.axisX.crossVectors(this.axisY, this.vecA);
    if (this.axisX.lengthSq() < 1e-6) {
      this.axisX.set(1, 0, 0).applyQuaternion(this.rootWorldQuat);
    } else {
      this.axisX.normalize();
    }
    this.axisZ.crossVectors(this.axisX, this.axisY).normalize();

    this.basisMat.makeBasis(this.axisX, this.axisY, this.axisZ);
    this.propQuat.setFromRotationMatrix(this.basisMat);

    // 握持点距笔尖 0.066m（缩放后钢笔总长约 0.108m），落笔时笔尖稳触纸面、抬笔时自然悬空
    this.penNibWorld.copy(this.rightPos).addScaledVector(this.penAxisWorld, -0.066 * penScale);

    // 若笔尖略微低于书页表面，沿书页法向轻抬至刚好触纸，避免穿纸
    const signedHeight = this.vecC
      .subVectors(this.penNibWorld, this.bookPlaneOrigin)
      .dot(this.bookPlaneNormal);
    if (signedHeight < 0) {
      this.penNibWorld.addScaledVector(this.bookPlaneNormal, -signedHeight);
    }

    this.setWorldTransform(this.pen, this.penNibWorld, this.propQuat, penScale);
  }
}
