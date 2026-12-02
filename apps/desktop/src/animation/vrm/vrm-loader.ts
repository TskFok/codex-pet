import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import {
  createVRMAnimationClip,
  VRMAnimation,
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
} from '@pixiv/three-vrm-animation';
import { SHARED_VRMA_CLIPS, VRM_CLIP_IDS, type VrmClipId } from '../../assets/animations';
import type { PetManifest } from '../../types';

export interface LoadedVrmAsset {
  vrm: VRM;
  /** 归一化根节点：脚底严格对齐 y = 0，角色默认高度归一化为 1.0 * manifest.model.scale */
  root: THREE.Group;
  /** 绑定到当前 VRM 的全部共享 + 覆盖 AnimationClip */
  clips: Map<VrmClipId, THREE.AnimationClip>;
  /** 归一化后的模型整体高度（世界单位） */
  normalizedHeight: number;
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
    const animations = gltf.userData.vrmAnimations as VRMAnimation[] | undefined;
    if (!animations || animations.length === 0) {
      throw new Error(`VRMA 文件不含有效的 VRMC_vrm_animation 数据：${url}`);
    }
    return animations[0];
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
): Promise<Map<VrmClipId, THREE.AnimationClip>> {
  const clips = new Map<VrmClipId, THREE.AnimationClip>();
  await Promise.all(
    VRM_CLIP_IDS.map(async (id) => {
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

  const root = new THREE.Group();
  root.name = `pet-root-${manifest.id}`;
  vrm.scene.scale.setScalar(unitScale);
  vrm.scene.position.set(
    -center.x * unitScale,
    -box.min.y * unitScale + manifest.model.yOffset,
    -center.z * unitScale,
  );
  root.add(vrm.scene);
  root.updateMatrixWorld(true);

  const clips = await loadClipLibrary(vrm, overrideUrls);

  return {
    vrm,
    root,
    clips,
    normalizedHeight: manifest.model.scale,
    dispose: () => {
      disposeObject3D(root);
      VRMUtils.deepDispose(vrm.scene);
    },
  };
}
