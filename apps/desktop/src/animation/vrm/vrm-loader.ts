import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  VRM,
  VRMLoaderPlugin,
  VRMSpringBoneColliderShapeCapsule,
  VRMSpringBoneColliderShapeSphere,
  VRMUtils,
} from '@pixiv/three-vrm';
import {
  createVRMAnimationClip,
  VRMAnimation,
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
} from '@pixiv/three-vrm-animation';
import {
  isVrmClipAvailable,
  SHARED_VRMA_CLIPS,
  VRM_CLIP_IDS,
  type VrmClipId,
} from '../../assets/animations';
import type { PetManifest } from '../../types';
import { MioHandPoses } from './mio-hand-poses';
import { MioProps } from './mio-props';
import { measureStrides, type StrideLengths } from './stride';

export interface WorkRigMetrics {
  /** 站立归一化髋部 Y */
  hipsY: number;
  /** 站立归一化胸部 Y */
  chestY: number;
  /** 站立归一化肩关节 Y */
  shoulderY: number;
  /** 站立归一化头骨（下巴）Y */
  headY: number;
  /** 站立归一化脚踝 Y */
  footY: number;
  /** 上臂长度（世界单位） */
  upperArmLen: number;
  /** 前臂长度（世界单位） */
  forearmLen: number;
  /** 膝盖到脚底长度（世界单位） */
  shinLen: number;
  /** 裙摆与髋部内衬在站姿下低于髋骨的最大距离 */
  lowerGarmentDrop?: number;
  /** 髋骨下方 0.01–0.10 高度带内裙摆水平半径的 95 分位 */
  lowerGarmentRadius?: number;
  /** 无裙骨时躯干网格的髋下深度，以及同一高度带内水平半径的 95 分位 */
  lowerTorso?: { drop: number; radius: number };
  /** 骨架是否含尾骨 */
  hasTail?: boolean;
}

export const DEFAULT_WORK_RIG_METRICS: Readonly<WorkRigMetrics> = {
  hipsY: 0.405,
  chestY: 0.502,
  shoulderY: 0.535,
  headY: 0.613,
  footY: 0.072,
  upperArmLen: 0.142,
  forearmLen: 0.1,
  shinLen: 0.17,
};

export interface LoadedVrmAsset {
  vrm: VRM;
  /** 归一化根节点：脚底严格对齐 y = 0，角色默认高度归一化为 1.0 * manifest.model.scale */
  root: THREE.Group;
  /** 绑定到当前 VRM 的全部共享 + 覆盖 AnimationClip */
  clips: Map<VrmClipId, THREE.AnimationClip>;
  /** 归一化后的模型整体高度（世界单位） */
  normalizedHeight: number;
  /** 归一化后的站立关键骨骼度量，用于工位道具零遮挡动态标定 */
  metrics?: WorkRigMetrics;
  /** 各移动动作循环一圈的步幅（世界单位），用于让步频跟上位移 */
  strides?: StrideLengths;
  mioHands?: MioHandPoses;
  mioProps?: MioProps;
  dispose: () => void;
}

const vrmaCache = new Map<string, Promise<VRMAnimation>>();

function createGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.setCrossOrigin('anonymous');
  loader.register((parser) => new VRMLoaderPlugin(parser));
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  return loader;
}

async function fetchArrayBuffer(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`加载 3D 资源失败（HTTP ${response.status}）：${url}`);
  }
  return response.arrayBuffer();
}

export function loadVrmAnimation(url: string): Promise<VRMAnimation> {
  const cached = vrmaCache.get(url);
  if (cached) return cached;
  const task = (async () => {
    const loader = createGltfLoader();
    const buffer = await fetchArrayBuffer(url);
    const gltf = await loader.parseAsync(buffer, '');
    const animation = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
    if (!animation) {
      throw new Error(`VRMA 文件不含有效的 VRMC_vrm_animation 数据：${url}`);
    }
    return animation;
  })().catch((error: unknown) => {
    vrmaCache.delete(url);
    throw error;
  });
  vrmaCache.set(url, task);
  return task;
}

/** 预热全部共享 `.vrma` 动作，避免运行期切换姿势时卡顿。 */
export async function loadClipLibrary(
  vrm: VRM,
  overrideUrls?: Record<string, string>,
  petId?: string,
): Promise<Map<VrmClipId, THREE.AnimationClip>> {
  const clips = new Map<VrmClipId, THREE.AnimationClip>();
  await Promise.all(
    VRM_CLIP_IDS.filter((id) => isVrmClipAvailable(id, petId)).map(async (id) => {
      const url = overrideUrls?.[id] ?? SHARED_VRMA_CLIPS[id].url;
      try {
        const vrmAnim = await loadVrmAnimation(url);
        const clip = createVRMAnimationClip(vrmAnim, vrm);
        clip.name = id;
        clips.set(id, clip);
      } catch (error) {
        if (overrideUrls?.[id]) {
          // 覆盖动作损坏时优雅回退到内置共享动作
          const fallback = await loadVrmAnimation(SHARED_VRMA_CLIPS[id].url);
          const clip = createVRMAnimationClip(fallback, vrm);
          clip.name = id;
          clips.set(id, clip);
        } else {
          console.error(`加载共享动作 ${id} 失败：`, error);
        }
      }
    }),
  );
  return clips;
}

function disposeObject3D(root: THREE.Object3D): void {
  const textures = new Set<THREE.Texture>();
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mats = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : [];
    for (const mat of mats) {
      materials.add(mat);
      for (const value of Object.values(mat)) {
        if (value && typeof value === 'object' && 'isTexture' in value) {
          textures.add(value as THREE.Texture);
        }
      }
    }
  });

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
}

function measureLowerBody(
  vrm: VRM,
  hips: THREE.Vector3 | undefined,
): Pick<WorkRigMetrics, 'lowerGarmentDrop' | 'lowerGarmentRadius' | 'lowerTorso' | 'hasTail'> {
  const meshes: THREE.SkinnedMesh[] = [];
  let hasSkirtBone = false;
  let hasTail = false;
  vrm.scene.traverse((object) => {
    if (object instanceof THREE.Bone) {
      hasSkirtBone ||= /skirt/i.test(object.name);
      hasTail ||= /tail/i.test(object.name);
    }
    if (object instanceof THREE.SkinnedMesh && !/facial/i.test(object.name)) meshes.push(object);
  });

  if (!hips) return { lowerGarmentDrop: 0, lowerGarmentRadius: 0, hasTail };

  // 无裙骨模型的圆躯干可能包住髋骨并向下延伸。直接使用人形骨映射找蒙皮顶点。
  const bodyBoneNames = hasSkirtBone
    ? (['hips'] as const)
    : (['hips', 'spine', 'chest', 'upperChest'] as const);
  const bodyBones = new Set(bodyBoneNames.map((name) => vrm.humanoid.getRawBoneNode(name)));
  const skirtFlag = 1;
  const bodyFlag = 2;
  const radii: number[] = [];
  const vertex = new THREE.Vector3();
  let hasSkirtVertices = false;
  let maxDrop = 0;
  for (const mesh of meshes) {
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    if (!joints || !weights) continue;

    const boneFlags = mesh.skeleton.bones.map((bone) =>
      /skirt/i.test(bone.name) ? skirtFlag : bodyBones.has(bone) ? bodyFlag : 0,
    );
    if (!boneFlags.some(Boolean)) continue;

    for (let index = 0; index < joints.count; index++) {
      let flags = 0;
      for (let slot = 0; slot < 4; slot++) {
        if (weights.getComponent(index, slot) > 0)
          flags |= boneFlags[joints.getComponent(index, slot)]!;
      }
      if (!flags) continue;

      const isSkirt = (flags & skirtFlag) !== 0;
      hasSkirtVertices ||= isSkirt;
      mesh.getVertexPosition(index, vertex).applyMatrix4(mesh.matrixWorld);
      const drop = hips.y - vertex.y;
      maxDrop = Math.max(maxDrop, drop);
      if ((isSkirt || !hasSkirtBone) && drop >= 0.01 && drop <= 0.1) {
        radii.push(Math.hypot(vertex.x - hips.x, vertex.z - hips.z));
      }
    }
  }

  radii.sort((a, b) => a - b);
  const radius = radii[Math.ceil(radii.length * 0.95) - 1] ?? 0;
  return {
    lowerGarmentDrop: hasSkirtVertices ? maxDrop : 0,
    lowerGarmentRadius: hasSkirtBone ? radius : 0,
    lowerTorso: !hasSkirtBone && radius > 0 ? { drop: maxDrop, radius } : undefined,
    hasTail,
  };
}

function measureWorkRigMetrics(vrm: VRM, normalizedHeight: number): WorkRigMetrics {
  const humanoid = vrm.humanoid;
  if (!humanoid) return { ...DEFAULT_WORK_RIG_METRICS };

  const bonePos = (
    name: Parameters<typeof humanoid.getNormalizedBoneNode>[0],
  ): THREE.Vector3 | undefined => {
    const node = humanoid.getNormalizedBoneNode(name) ?? humanoid.getRawBoneNode(name);
    if (!node) return undefined;
    return node.getWorldPosition(new THREE.Vector3());
  };

  const clampMetric = (
    value: number | undefined,
    min: number,
    max: number,
    fallback: number,
  ): number =>
    value !== undefined && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

  const hips = bonePos('hips');
  const chest = bonePos('chest') ?? bonePos('spine');
  const leftUpperArm = bonePos('leftUpperArm');
  const rightUpperArm = bonePos('rightUpperArm');
  const leftLowerArm = bonePos('leftLowerArm');
  const leftHand = bonePos('leftHand');
  const head = bonePos('head');
  const leftLowerLeg = bonePos('leftLowerLeg');
  const leftFoot = bonePos('leftFoot');

  const scaleRatio = Math.max(0.6, Math.min(1.6, normalizedHeight));
  const hipsY = clampMetric(hips?.y, 0, 0.85, DEFAULT_WORK_RIG_METRICS.hipsY * scaleRatio);
  const chestY = clampMetric(
    chest?.y,
    hipsY + 0.05,
    1.05,
    Math.max(hipsY + 0.095, DEFAULT_WORK_RIG_METRICS.chestY * scaleRatio),
  );
  const rawShoulderY =
    leftUpperArm && rightUpperArm
      ? (leftUpperArm.y + rightUpperArm.y) * 0.5
      : (leftUpperArm?.y ?? rightUpperArm?.y);
  const shoulderY = clampMetric(
    rawShoulderY,
    chestY,
    1.15,
    Math.max(chestY + 0.03, DEFAULT_WORK_RIG_METRICS.shoulderY * scaleRatio),
  );
  const headY = clampMetric(
    head?.y,
    shoulderY + 0.04,
    1.3,
    Math.max(shoulderY + 0.075, DEFAULT_WORK_RIG_METRICS.headY * scaleRatio),
  );
  const footY = clampMetric(leftFoot?.y, 0.02, 0.25, DEFAULT_WORK_RIG_METRICS.footY * scaleRatio);

  const upperArmLen = clampMetric(
    leftUpperArm && leftLowerArm ? leftUpperArm.distanceTo(leftLowerArm) : undefined,
    0.08,
    0.35,
    DEFAULT_WORK_RIG_METRICS.upperArmLen * scaleRatio,
  );
  const forearmLen = clampMetric(
    leftLowerArm && leftHand ? leftLowerArm.distanceTo(leftHand) : undefined,
    0.06,
    0.3,
    DEFAULT_WORK_RIG_METRICS.forearmLen * scaleRatio,
  );
  const shinLen = clampMetric(
    leftLowerLeg?.y,
    0.08,
    0.45,
    DEFAULT_WORK_RIG_METRICS.shinLen * scaleRatio,
  );

  return {
    hipsY,
    chestY,
    shoulderY,
    headY,
    footY,
    upperArmLen,
    forearmLen,
    shinLen,
    ...measureLowerBody(vrm, hips),
  };
}

export async function loadVrmAsset(
  manifest: PetManifest,
  modelUrl: string,
  overrideUrls?: Record<string, string>,
): Promise<LoadedVrmAsset> {
  const loader = createGltfLoader();
  const buffer = await fetchArrayBuffer(modelUrl);
  const gltf = await loader.parseAsync(buffer, '');
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) {
    throw new Error(`文件不含有效的 VRM 模型数据：${manifest.id}`);
  }

  // 保留完整原始顶点与多网格表情叠层（如 FacialExpressionsOverlay 与 94 节 SpringBone），
  // 仅对 VRM 0.x 旋转 180° 至面朝 +Z（VRM 1.0 为空操作）
  VRMUtils.rotateVRM0(vrm);

  vrm.scene.traverse((obj) => {
    obj.frustumCulled = false;
  });

  if (vrm.lookAt) {
    const existing = vrm.scene.children.find((child) => child instanceof VRMLookAtQuaternionProxy);
    if (!existing) {
      const proxy = new VRMLookAtQuaternionProxy(vrm.lookAt);
      proxy.name = 'VRMLookAtQuaternionProxy';
      vrm.scene.add(proxy);
    }
  }

  // 自动归一化高度至 1.0 单位并将脚底贴齐 y = 0，使任意比例的 VRM 均能准确对齐相机与 3D 椅垫
  vrm.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const rawHeight = size.y > 0.05 ? size.y : 1.4;
  const unitScale = (1.0 / rawHeight) * manifest.model.scale;
  // deepseek 的长鲸尾会拉偏包围盒中心，水平旋转与工位坐姿以身体的髋骨为轴。
  const horizontalCenter =
    manifest.id === 'deep-3d'
      ? (vrm.humanoid.getRawBoneNode('hips')?.getWorldPosition(new THREE.Vector3()) ?? center)
      : center;

  const root = new THREE.Group();
  root.name = `pet-root-${manifest.id}`;
  vrm.scene.scale.setScalar(unitScale);
  vrm.scene.position.set(
    -horizontalCenter.x * unitScale,
    -box.min.y * unitScale + manifest.model.yOffset,
    -horizontalCenter.z * unitScale,
  );
  root.add(vrm.scene);
  root.updateMatrixWorld(true);

  if (manifest.id === 'deep-3d' && vrm.springBoneManager) {
    // 此模型按原始尺寸标定。three-vrm 会缩放碰撞体端点，但碰撞半径以世界单位参与求解。
    for (const { shape } of vrm.springBoneManager.colliders) {
      if (
        shape instanceof VRMSpringBoneColliderShapeCapsule ||
        shape instanceof VRMSpringBoneColliderShapeSphere
      ) {
        shape.radius *= unitScale;
      }
    }
    for (const { settings } of vrm.springBoneManager.joints) {
      settings.hitRadius *= unitScale;
    }
  }

  const metrics = measureWorkRigMetrics(vrm, manifest.model.scale);

  const [clips, mioProps] = await Promise.all([
    loadClipLibrary(vrm, overrideUrls, manifest.id),
    manifest.id === 'mio-3d' ? MioProps.load(vrm, root, loader) : Promise.resolve(undefined),
  ]);
  const strides = measureStrides(vrm, clips);
  const mioHands = manifest.id === 'mio-3d' ? MioHandPoses.attach(vrm) : undefined;

  return {
    vrm,
    root,
    clips,
    normalizedHeight: manifest.model.scale,
    metrics,
    strides,
    mioHands,
    mioProps,
    dispose: () => {
      disposeObject3D(root);
      VRMUtils.deepDispose(vrm.scene);
    },
  };
}
