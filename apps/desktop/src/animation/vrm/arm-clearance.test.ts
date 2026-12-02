import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SHARED_VRMA_CLIPS, VRM_CLIP_IDS, type VrmClipId } from '../../assets/animations';
import { builtinPets, defaultPet } from '../../assets/builtin-pets';
import type { PetManifest } from '../../types';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm-loader';

const modelPackages = new URL('../../../../../pet-output/', import.meta.url);
const animations = new URL('../../assets/animations/', import.meta.url);
// 可指定一份修改前的动作目录，与当前版本使用同一套测量代码。
const baseline = process.env.VRMA_CLEARANCE_BASELINE;
const report = Boolean(baseline || process.env.VRMA_CLEARANCE_REPORT);
const sides = ['left', 'right'] as const;
const tolerance = 0.015;
const dt = 1 / 60;
const dragonManifest = builtinPets.get('chatgpt-dragon-3d')!.manifest;

function withoutTextures(bytes: Buffer): Buffer {
  const binOffset = 20 + bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString('utf8', 20, binOffset));
  // 只剥离 Node 无法解码的图片引用，保留骨骼、网格、形态键和碰撞体。
  for (const material of gltf.materials) {
    delete material.normalTexture;
    delete material.occlusionTexture;
    delete material.emissiveTexture;
    delete material.pbrMetallicRoughness?.baseColorTexture;
    delete material.pbrMetallicRoughness?.metallicRoughnessTexture;
    delete material.extensions?.VRMC_materials_mtoon;
  }
  for (const material of gltf.extensions.VRM?.materialProperties ?? []) {
    material.textureProperties = {};
  }
  delete gltf.textures;
  delete gltf.images;
  const json = Buffer.from(JSON.stringify(gltf));
  const paddedLength = Math.ceil(json.length / 4) * 4;
  const result = Buffer.alloc(20 + paddedLength + bytes.length - binOffset);
  bytes.copy(result, 0, 0, 20);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(paddedLength, 12);
  result.fill(0x20, 20, 20 + paddedLength);
  json.copy(result, 20);
  bytes.copy(result, 20 + paddedLength, binOffset);
  return result;
}

beforeAll(() => {
  const urls = new Map(VRM_CLIP_IDS.map((id) => [SHARED_VRMA_CLIPS[id].url, id]));
  vi.stubGlobal('fetch', async (url: string) => {
    let bytes: Buffer;
    if (url.startsWith('model:')) {
      bytes = withoutTextures(await readFile(new URL(`${url.slice(6)}/package/model.vrm`, modelPackages)));
    } else if (baseline && url.startsWith('baseline:')) {
      bytes = await readFile(join(baseline, `${url.slice(9)}.vrma`));
    } else {
      const id = urls.get(url);
      if (!id) throw new Error(`未知测试资源：${url}`);
      bytes = await readFile(new URL(`${id}.vrma`, animations));
    }
    return { ok: true, arrayBuffer: async () => Uint8Array.from(bytes).buffer };
  });
});

afterAll(() => vi.unstubAllGlobals());

async function loadPet(manifest: PetManifest, measureBaseline = false): Promise<LoadedVrmAsset> {
  const overrides = measureBaseline
    ? Object.fromEntries(VRM_CLIP_IDS.map((id) => [id, `baseline:${id}`]))
    : undefined;
  return loadVrmAsset(manifest, `model:${manifest.id}`, overrides);
}

class SkirtSurface {
  private readonly mesh: THREE.SkinnedMesh;
  private readonly hips: THREE.Object3D;
  private readonly inverse = new THREE.Matrix4();
  private readonly toHips = new THREE.Matrix4();
  private readonly vertices = new Map<number, THREE.Vector3>();
  private readonly faces: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = [];
  private readonly ray = new THREE.Ray();
  private readonly hit = new THREE.Vector3();

  constructor(asset: LoadedVrmAsset, meshName = 'output_unwrapped', jointPrefix = 'Skirt_') {
    const mesh = asset.vrm.scene.getObjectByName(meshName);
    const hips = asset.vrm.humanoid.getRawBoneNode('hips');
    if (!(mesh instanceof THREE.SkinnedMesh) || !hips) throw new Error('缺少裙摆网格或髋骨');
    this.mesh = mesh;
    this.hips = hips;

    const indices = mesh.geometry.getIndex()!;
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const skirtJoints = new Set(mesh.skeleton.bones.flatMap((bone, index) =>
      bone.name.startsWith(jointPrefix) ? [index] : [],
    ));
    const skirtVertices = new Set<number>();
    for (let i = 0; i < joints.count; i++) {
      let skirtWeight = 0;
      for (let j = 0; j < 4; j++) {
        if (skirtJoints.has(joints.getComponent(i, j))) skirtWeight += weights.getComponent(i, j);
      }
      if (skirtWeight >= 0.15) skirtVertices.add(i);
    }
    for (let i = 0; i < indices.count; i += 3) {
      const triangle = [indices.getX(i), indices.getX(i + 1), indices.getX(i + 2)] as const;
      if (!triangle.some((vertex) => skirtVertices.has(vertex))) continue;
      const [a, b, c] = triangle.map((vertex) => {
        const point = this.vertices.get(vertex) ?? new THREE.Vector3();
        this.vertices.set(vertex, point);
        return point;
      });
      this.faces.push([a, b, c]);
    }
    expect(this.faces.length).toBeGreaterThan(8000);
  }

  sample(asset: LoadedVrmAsset) {
    asset.root.updateMatrixWorld(true);
    this.inverse.copy(this.hips.matrixWorld).invert();
    this.toHips.multiplyMatrices(this.inverse, this.mesh.matrixWorld);
    const arms = sides.map((side) => {
      const { humanoid } = asset.vrm;
      const position = (bone: 'LowerArm' | 'Hand' | 'MiddleProximal') => new THREE.Vector3()
        .setFromMatrixPosition(humanoid.getRawBoneNode(`${side}${bone}`)!.matrixWorld)
        .applyMatrix4(this.inverse);
      const elbow = position('LowerArm');
      const wrist = position('Hand');
      const middle = elbow.clone().lerp(wrist, 0.5);
      const palm = position('MiddleProximal');
      const tip = wrist.clone().sub(elbow).setLength(0.07).add(wrist);
      return { elbow, middle, wrist, palm, tip };
    });
    for (const [vertex, point] of this.vertices) {
      this.mesh.getVertexPosition(vertex, point).applyMatrix4(this.toHips);
    }
    return arms;
  }

  penetration(point: THREE.Vector3): number {
    if (!Number.isFinite(point.lengthSq())) throw new Error('手臂采样点坐标无效');
    // 在当前 Y、方位角沿真实蒙皮三角面求最外层交点，计入姿态校正键和弹簧骨变形。
    this.ray.origin.set(0, point.y, 0);
    this.ray.direction.set(point.x, 0, point.z).normalize();
    let radius = 0;
    for (const [a, b, c] of this.faces) {
      if ((a.y < point.y && b.y < point.y && c.y < point.y)
        || (a.y > point.y && b.y > point.y && c.y > point.y)) continue;
      if (this.ray.intersectTriangle(a, b, c, false, this.hit)) {
        radius = Math.max(radius, Math.hypot(this.hit.x, this.hit.z));
      }
    }
    return Math.max(0, radius - Math.hypot(point.x, point.z));
  }
}

function createAnimator(asset: LoadedVrmAsset, manifest: PetManifest) {
  const scene = new THREE.Scene();
  scene.add(asset.root);
  const correctives = manifest.id === defaultPet.manifest.id ? defaultPet.poseCorrectives : undefined;
  return { scene, animator: new VrmAnimator(asset, manifest, scene, correctives) };
}

function trackArms(asset: LoadedVrmAsset) {
  const rotations = sides.flatMap((side) => (['UpperArm', 'LowerArm'] as const)
    .map((bone) => asset.vrm.humanoid.getNormalizedBoneNode(`${side}${bone}`)!.quaternion));
  const previous = rotations.map((rotation) => rotation.clone());
  return (label: string) => {
    if (baseline) return;
    rotations.forEach((rotation, index) => {
      expect(rotation.angleTo(previous[index]), label).toBeLessThan(Math.PI / 3);
      previous[index].copy(rotation);
    });
  };
}

it.each([
  { manifest: defaultPet.manifest, expectedJoints: 24 },
  { manifest: dragonManifest, expectedJoints: 18 },
])('$manifest.name 仅柔化配置匹配的侧裙弹簧骨，并在销毁时恢复设置', async ({ manifest, expectedJoints }) => {
  const asset = await loadPet(manifest);
  const settings = Array.from(asset.vrm.springBoneManager!.joints, (joint) => ({
    joint, stiffness: joint.settings.stiffness, hitRadius: joint.settings.hitRadius,
  }));
  const { scene, animator } = createAnimator(asset, manifest);
  try {
    const spring = manifest.armClearance!.skirtSpring!;
    let softened = 0;
    for (const { joint, stiffness, hitRadius } of settings) {
      const matches = spring.jointPrefixes.some((prefix) => joint.bone.name.startsWith(prefix));
      if (matches) softened++;
      expect(joint.settings.stiffness).toBe(matches ? stiffness * spring.stiffnessScale : stiffness);
      expect(joint.settings.hitRadius).toBe(matches ? Math.max(hitRadius, spring.minHitRadius) : hitRadius);
    }
    expect(softened).toBe(expectedJoints);
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
  for (const { joint, stiffness, hitRadius } of settings) {
    expect(joint.settings.stiffness).toBe(stiffness);
    expect(joint.settings.hitRadius).toBe(hitRadius);
  }
});

it('加载真实 ChatGPT 娘 VRM，播放共享动作并避让裙摆', async () => {
  const asset = await loadPet(dragonManifest);
  try {
    expect(asset.vrm.meta.metaVersion).toBe('1');
    expect(asset.vrm.springBoneManager?.joints.size).toBe(52);
    const manager = asset.vrm.expressionManager!;
    for (const target of [...Object.values(dragonManifest.expressionMap ?? {}), 'blink']) {
      expect(manager.getExpression(target)?.isBinary, target).toBe(true);
    }
    const facialOverlay = asset.vrm.scene.getObjectByName('FacialExpressionsOverlay');
    expect(facialOverlay).toBeInstanceOf(THREE.SkinnedMesh);
    const overlay = facialOverlay as THREE.SkinnedMesh;
    const { scene, animator } = createAnimator(asset, dragonManifest);
    try {
      animator.update(dt, { clipId: 'idle', expression: 'confused' });
      expect(manager.getValue('thinking')).toBe(1);
      expect(overlay.morphTargetInfluences).toContain(1);
      animator.update(dt, { clipId: 'idle' });
      expect(manager.getValue('thinking')).toBe(0);
      expect(overlay.morphTargetInfluences).not.toContain(1);

      let blinkPeak = 0;
      for (let frame = 0; frame < 180; frame++) {
        animator.update(dt, { clipId: 'idle' });
        blinkPeak = Math.max(blinkPeak, ...overlay.morphTargetInfluences!);
      }
      expect(blinkPeak).toBe(1);
      for (let frame = 0; frame < 24; frame++) {
        animator.update(dt, { clipId: 'idle', lookActive: true, lookX: 1 });
      }
      expect(manager.getValue('lookLeft')).toBeGreaterThan(0.1);
    } finally {
      animator.dispose(scene);
    }
    const bounds = new THREE.Box3().setFromObject(asset.root);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(bounds.max.y).toBeCloseTo(dragonManifest.model.scale);
    expect(asset.clips.size).toBe(VRM_CLIP_IDS.length);

    const surface = new SkirtSurface(asset, 'ChatGPT_Character', 'skirt_');
    for (const clipId of VRM_CLIP_IDS) {
      const duration = asset.clips.get(clipId)!.duration;
      asset.vrm.springBoneManager?.reset();
      const { scene, animator } = createAnimator(asset, dragonManifest);
      try {
        for (let frame = 0; frame <= Math.ceil(duration / dt); frame++) {
          animator.update(frame === 0 ? 0 : dt, { clipId, expression: 'happy' });
          if (frame % 8 !== 0) continue;
          for (const arm of surface.sample(asset)) {
            for (const [name, point] of Object.entries(arm)) {
              expect(surface.penetration(point), `${clipId} 帧 ${frame} ${name}`).toBeLessThanOrEqual(tolerance);
            }
          }
        }
      } finally {
        animator.dispose(scene);
      }
    }
  } finally {
    asset.dispose();
  }
}, 90_000);

it('真实 DeepSeek 娘的 30 个动作在首帧、多个相位及交叉淡化时均避开裙摆', async () => {
  const files = (await readdir(animations)).filter((name) => name.endsWith('.vrma'));
  expect(files.sort()).toEqual(VRM_CLIP_IDS.map((id) => `${id}.vrma`).sort());
  expect(files).toHaveLength(30);
  if (baseline) expect((await readdir(baseline)).filter((name) => name.endsWith('.vrma')).sort()).toEqual(files);
  const manifest = baseline ? { ...defaultPet.manifest, armClearance: undefined } : defaultPet.manifest;
  const asset = await loadPet(manifest, Boolean(baseline));
  const surface = new SkirtSurface(asset);
  const results: { clip: VrmClipId; depth: number; phase: string }[] = [];
  const transitions: { clip: VrmClipId; depth: number; phase: string }[] = [];
  const halfPoses = new Map<VrmClipId, number[][]>();
  try {
    expect(asset.clips.size).toBe(30);
    for (const clipId of VRM_CLIP_IDS) {
      const duration = asset.clips.get(clipId)!.duration;
      expect(duration * 1000).toBeCloseTo(SHARED_VRMA_CLIPS[clipId].durationMs, 2);
      asset.vrm.springBoneManager?.reset();
      const { scene, animator } = createAnimator(asset, manifest);
      try {
        let time = 0;
        const result = { clip: clipId, depth: 0, phase: '0' };
        results.push(result);
        animator.update(0, { clipId });
        const track = trackArms(asset);
        for (const phase of [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]) {
          const target = phase * duration;
          while (time + dt < target) {
            animator.update(dt, { clipId });
            time += dt;
            track(`${clipId} @ ${time}s`);
          }
          if (target > time) animator.update(target - time, { clipId });
          time = target;
          track(`${clipId} @ ${phase}`);
          const arms = surface.sample(asset);
          if (report && phase === 0.5) {
            halfPoses.set(clipId, arms.flatMap(({ elbow, wrist }) => [elbow.toArray(), wrist.toArray()]));
          }
          for (const [i, arm] of arms.entries()) {
            for (const [point, position] of Object.entries(arm)) {
              const depth = surface.penetration(position);
              if (depth > result.depth) Object.assign(result, { depth, phase: `${phase} ${sides[i]} ${point}` });
            }
          }
          if (!baseline) {
            if (['work-typing', 'work-sprint', 'work-think', 'waiting', 'review', 'sleep-curl'].includes(clipId)) {
              for (const { wrist } of arms) expect(wrist.z, `${clipId} @ ${phase}`).toBeGreaterThan(0.12);
            }
            if (clipId === 'idle') {
              expect(arms[0].wrist.x).toBeGreaterThan(0.24);
              expect(arms[1].wrist.x).toBeLessThan(-0.24);
              expect(Math.abs(arms[0].wrist.x + arms[1].wrist.x)).toBeLessThan(0.04);
              for (const { elbow, wrist } of arms) expect(wrist.y - elbow.y).toBeLessThan(-0.05);
            }
          }
        }
      } finally {
        animator.dispose(scene);
      }
    }

    asset.vrm.springBoneManager?.reset();
    const { scene, animator } = createAnimator(asset, manifest);
    try {
      animator.update(0, { clipId: 'idle' });
      const track = trackArms(asset);
      const targets: VrmClipId[] = [
        ...VRM_CLIP_IDS.filter((id) => id !== 'idle').flatMap((id) => [id, 'idle'] as const),
        'sit-enter', 'sit-idle', 'sit-doze', 'sleep-curl', 'sit-exit', 'idle',
        'work-enter', 'work-typing', 'work-sprint', 'work-think', 'work-confirm', 'work-exit', 'idle',
        'edge-hide-left', 'edge-peek-left', 'edge-recoil-left', 'edge-caught-left', 'idle',
      ];
      for (const target of targets) {
        const from = animator.activeClip;
        const result = { clip: target, depth: 0, phase: `${from} → ${target}` };
        transitions.push(result);
        const fadeSteps = Math.ceil(SHARED_VRMA_CLIPS[target].fadeSec / dt) + 2;
        for (let step = 0; step <= fadeSteps; step++) {
          animator.update(step === 0 ? 0 : dt, { clipId: target });
          track(`${result.phase} @ ${step}`);
          for (const arm of surface.sample(asset)) {
            for (const point of Object.values(arm)) result.depth = Math.max(result.depth, surface.penetration(point));
          }
        }
        // 在动作中段再开始下一次淡化，覆盖抬手、俯身等与首帧差异较大的姿态。
        const middleStep = Math.floor(asset.clips.get(target)!.duration * 0.5 / dt);
        for (let step = fadeSteps; step < middleStep; step++) {
          animator.update(dt, { clipId: target });
          track(`${target} @ ${step * dt}s`);
        }
      }
    } finally {
      animator.dispose(scene);
    }

    if (report) {
      console.log(JSON.stringify({ baseline: Boolean(baseline), results, transitions, halfPoses: Object.fromEntries(halfPoses) }));
    }
    if (!baseline) {
      for (const { clip, depth, phase } of [...results, ...transitions]) {
        expect(depth, `${clip} @ ${phase}`).toBeLessThanOrEqual(tolerance);
      }
    }
  } finally {
    asset.dispose();
  }
}, 90_000);

it('真实小蓝精灵缺少避裙配置时保持 Mixer 的手臂姿态', async () => {
  const { manifest } = builtinPets.get('chibi-starter-vrm')!;
  expect(manifest.armClearance).toBeUndefined();
  const asset = await loadPet(manifest);
  const reference = await loadPet(manifest);
  const mixer = new THREE.AnimationMixer(reference.vrm.scene);
  try {
    for (const id of VRM_CLIP_IDS) {
      const action = mixer.clipAction(reference.clips.get(id)!).play();
      const { scene: testScene, animator: testAnimator } = createAnimator(asset, manifest);
      try {
        const frames = Math.ceil(action.getClip().duration * 0.5 / dt);
        for (let frame = 0; frame <= frames; frame++) {
          const delta = frame === 0 ? 0 : dt;
          testAnimator.update(delta, { clipId: id });
          mixer.update(delta);
          for (const side of sides) {
            for (const bone of ['UpperArm', 'LowerArm'] as const) {
              const name = `${side}${bone}` as const;
              const actual = asset.vrm.humanoid.getNormalizedBoneNode(name)!.quaternion;
              const expected = reference.vrm.humanoid.getNormalizedBoneNode(name)!.quaternion;
              expect(actual.equals(expected), `${id} @ ${frame} ${name}`).toBe(true);
            }
          }
        }
      } finally {
        action.stop();
        testAnimator.dispose(testScene);
      }
    }
  } finally {
    asset.dispose();
    reference.dispose();
  }
});
