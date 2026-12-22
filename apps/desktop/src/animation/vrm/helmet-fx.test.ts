import { readFile } from 'node:fs/promises';
import { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import type { HelmetFxConfig, PetManifest } from '../../types';
import { HELMET_STEAM_LAYER, HelmetFxController } from './helmet-fx';
import { HitMask3D } from './hit-mask-3d';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

const config: HelmetFxConfig = {
  eyeMaterialNames: ['HelmetEyeGlow'],
  neutral: { color: '#81111C', intensity: 0.8, pulseHz: 0, pulseAmplitude: 0 },
  expressions: {
    happy: { color: '#33FF87', intensity: 2, pulseHz: 2, pulseAmplitude: 0.3 },
    angry: { color: '#FF2B18', intensity: 3, pulseHz: 6, pulseAmplitude: 0.6 },
  },
  angrySteam: {
    anchorName: 'helmet_vent_anchor',
    localOffset: [0, -0.01, 0.17],
    holeOffsets: [-0.02, -0.007, 0.007, 0.02],
    triggerExpressions: ['angry'],
    particlesPerSecond: 80,
    speed: 0.7,
    spread: 0,
    color: '#EEF4F6',
  },
};

function helmet() {
  const scene = new THREE.Scene();
  const model = new THREE.Group();
  const head = new THREE.Bone();
  const anchor = new THREE.Bone();
  anchor.name = 'helmet_vent_anchor';
  anchor.position.set(0, -0.01, 0.17);
  anchor.rotation.x = Math.PI * 0.55;
  scene.add(model);
  model.add(head);
  head.add(anchor);
  return { scene, model, head, anchor };
}

type SteamMesh = THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;

function steamIn(scene: THREE.Scene): SteamMesh {
  return scene.getObjectByName('HelmetSteam') as SteamMesh;
}

function particleOrigin(mesh: SteamMesh, index = 0): THREE.Vector3 {
  return new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('steamCenter'), index);
}

afterEach(() => vi.unstubAllGlobals());

it('按表情权重平滑切换标准和 MToon 材质，并随时间脉动', () => {
  const { model, head, scene } = helmet();
  const standard = new THREE.MeshStandardMaterial({ name: 'HelmetEyeGlow', emissive: '#990000' });
  const mtoon = new MToonMaterial();
  mtoon.name = 'HelmetEyeGlow';
  const fallback = new THREE.MeshBasicMaterial({ name: 'HelmetEyeGlow', color: '#333333' });
  const other = new THREE.MeshStandardMaterial({ name: 'Armor', emissive: '#002200' });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), [standard, mtoon, fallback, other]);
  model.add(mesh);
  const original = standard.emissive.clone();
  const fx = new HelmetFxController(model, scene, config, head);
  const neutral = standard.emissive.clone();
  const happy = new THREE.Color(config.expressions!.happy!.color);

  fx.update(0.025, 'happy', 0.5);
  expect(standard.emissive.g).toBeGreaterThan(neutral.g);
  expect(standard.emissive.g).toBeLessThan(neutral.clone().lerp(happy, 0.5).g);
  expect(standard.emissiveIntensity).toBeGreaterThan(0.8);

  const brightness: number[] = [];
  for (let i = 0; i < 120; i++) {
    fx.update(1 / 60, 'happy', 1);
    if (i >= 60) brightness.push(standard.emissiveIntensity);
  }
  expect(standard.emissive.g).toBeCloseTo(happy.g);
  expect(Math.max(...brightness) - Math.min(...brightness)).toBeGreaterThan(0.4);
  expect(mtoon.emissive.equals(standard.emissive)).toBe(true);
  expect(mtoon.emissiveIntensity).toBe(standard.emissiveIntensity);
  expect(fallback.color.g).toBeGreaterThan(0.5);

  fx.update(1 / 60, 'angry', 1);
  expect(standard.emissive.r).toBeGreaterThan(happy.r);
  expect(standard.emissive.r).toBeLessThan(1);
  fx.update(1 / 60);
  expect(standard.emissive.equals(neutral)).toBe(false);
  for (let i = 0; i < 60; i++) fx.update(1 / 60);
  expect(standard.emissive.g).toBeCloseTo(neutral.g, 4);
  expect(other.emissive.getHexString()).toBe('002200');

  fx.reset();
  expect(standard.emissive.equals(neutral)).toBe(true);
  fx.dispose();
  expect(standard.emissive.equals(original)).toBe(true);
});

it('只在生气时从各气孔发射，随头部实时转向，离开头盔的粒子在世界空间消散', () => {
  const { model, head, anchor, scene } = helmet();
  model.scale.setScalar(0.5);
  const fx = new HelmetFxController(model, scene, config, head);
  const steam = steamIn(scene);
  fx.update(0.05, 'happy', 1);
  fx.update(0.05, 'angry', 0);
  expect(steam.geometry.instanceCount).toBe(0);
  const firstDirection = new THREE.Vector3(0, 1, 0).applyQuaternion(
    anchor.getWorldQuaternion(new THREE.Quaternion()),
  );
  fx.update(0.05, 'angry', 1);

  expect(steam.geometry.instanceCount).toBe(4);
  const firstOrigin = particleOrigin(steam);
  for (const [i, offset] of config.angrySteam!.holeOffsets.entries()) {
    expect(
      particleOrigin(steam, i).distanceTo(anchor.localToWorld(new THREE.Vector3(offset, 0, 0))),
    ).toBeLessThan(1e-6);
  }

  head.position.set(0.7, 0.4, 0.2);
  head.rotation.y = Math.PI / 2;
  fx.update(0.05, 'angry', 1);
  const secondOrigin = particleOrigin(steam, 4);
  expect(secondOrigin.distanceTo(anchor.localToWorld(new THREE.Vector3(-0.02, 0, 0)))).toBeLessThan(
    1e-6,
  );
  const firstMotion = particleOrigin(steam).sub(firstOrigin).normalize();
  expect(firstMotion.dot(firstDirection)).toBeGreaterThan(0.95);
  expect(steam.geometry.instanceCount).toBe(8);

  const secondDirection = new THREE.Vector3(0, 1, 0).applyQuaternion(
    anchor.getWorldQuaternion(new THREE.Quaternion()),
  );
  fx.update(0.05, 'happy', 1);
  expect(steam.geometry.instanceCount).toBe(8);
  expect(
    particleOrigin(steam, 4).sub(secondOrigin).normalize().dot(secondDirection),
  ).toBeGreaterThan(0.95);
  const style = steam.geometry.getAttribute('steamStyle');
  const opacity = style.getY(0);
  const size = style.getX(0);
  expect(opacity).toBeGreaterThan(0);
  for (let i = 0; i < 5; i++) fx.update(0.05);
  expect(steam.geometry.instanceCount).toBeGreaterThan(0);
  expect(style.getX(0)).toBeGreaterThan(size);
  expect(style.getY(0)).toBeLessThan(opacity);
  for (let i = 0; i < 20; i++) fx.update(0.05);
  expect(steam.geometry.instanceCount).toBe(0);
  expect(steam.visible).toBe(false);

  const release = vi.fn();
  steam.geometry.addEventListener('dispose', release);
  steam.material.addEventListener('dispose', release);
  steam.material.uniforms.cloud!.value.addEventListener('dispose', release);
  fx.dispose();
  fx.dispose();
  expect(release).toHaveBeenCalledTimes(3);
  expect(steam.parent).toBeNull();
});

it('以归一化头骨和局部偏移回退发射，并在重置时立即清空', () => {
  const { model, head, anchor, scene } = helmet();
  anchor.removeFromParent();
  head.rotation.y = Math.PI / 2;
  const fx = new HelmetFxController(model, scene, config, head);
  fx.update(0.05, 'angry', 1);
  const steam = steamIn(scene);
  const start = particleOrigin(steam);
  const expected = head.localToWorld(new THREE.Vector3(-0.02, -0.01, 0.17));
  expect(start.distanceTo(expected)).toBeLessThan(1e-6);
  fx.update(0.05);
  expect(particleOrigin(steam).x).toBeGreaterThan(start.x);
  fx.reset();
  expect(steam.geometry.instanceCount).toBe(0);
  fx.dispose();
});

it('正常渲染保留蒸汽，点击掩码采样排除蒸汽层', () => {
  const { model, head, scene } = helmet();
  const fx = new HelmetFxController(model, scene, config, head);
  const camera = new THREE.PerspectiveCamera();
  const mask = new HitMask3D();
  camera.layers.enable(HELMET_STEAM_LAYER);
  fx.update(0.05, 'angry', 1);
  const steam = steamIn(scene);
  const render = vi.fn(() => expect(camera.layers.test(steam.layers)).toBe(false));
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: vi.fn(),
    clear: vi.fn(),
    render,
    readRenderTargetPixels: vi.fn(),
  } as unknown as THREE.WebGLRenderer;
  try {
    mask.sample(renderer, scene, camera, 100, 150, 0);
    expect(render).toHaveBeenCalledOnce();
    expect(camera.layers.test(steam.layers)).toBe(true);
  } finally {
    mask.dispose();
    fx.dispose();
  }
});

it('通过桌宠加载器和动画器使用真实暗黑天使 VRM 的镜片材质与排气骨', async () => {
  const manifestPath = new URL(
    '../../../../../pet-output/dark-angel-3d/package/pet.json',
    import.meta.url,
  );
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as PetManifest;
  mockVrmAssetFetch();
  const asset = await loadVrmAsset(manifest, 'model:dark-angel-3d');
  const scene = new THREE.Scene();
  scene.add(asset.root);
  const animator = new VrmAnimator(asset, manifest, scene);
  try {
    const eyes = asset.vrm.scene.getObjectByName('HelmetVisorEyes');
    expect(eyes).toBeInstanceOf(THREE.SkinnedMesh);
    const material = (eyes as THREE.SkinnedMesh).material as THREE.MeshStandardMaterial;
    expect(material.name).toBe('HelmetEyeGlow');
    const head = asset.vrm.humanoid.getRawBoneNode('head')!;
    const anchor = asset.vrm.scene.getObjectByName('helmet_vent_anchor')!;
    expect(anchor.parent).toBe(head);
    const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(
      anchor.getWorldQuaternion(new THREE.Quaternion()),
    );
    expect(dir.z).toBeGreaterThan(0.95);
    expect(dir.y).toBeLessThan(-0.1);

    asset.vrm.expressionManager!.setValue('happy', 1);
    asset.vrm.expressionManager!.update();
    expect(material.emissive.g).toBeGreaterThan(material.emissive.r);
    for (let i = 0; i < 60; i++) animator.update(1 / 60, { clipId: 'idle', expression: 'happy' });
    expect(material.emissive.g).toBeCloseTo(
      new THREE.Color(manifest.helmetFx!.expressions!.happy!.color).g,
      3,
    );
    expect(material.emissiveIntensity).toBeGreaterThan(1);

    const steam = steamIn(scene);
    for (let i = 0; i < 60; i++)
      animator.update(1 / 60, { clipId: 'failed-loop', expression: 'sad' });
    expect(material.emissive.getHex()).toBe(
      new THREE.Color(manifest.helmetFx!.expressions!.sad!.color).getHex(),
    );
    expect(steam.geometry.instanceCount).toBe(0);

    animator.update(0.05, { clipId: 'idle', expression: 'angry', lookActive: true, lookX: 1 });
    expect(steam.geometry.instanceCount).toBeGreaterThan(0);
    const expected = anchor.localToWorld(
      new THREE.Vector3(manifest.helmetFx!.angrySteam!.holeOffsets[0], 0, 0),
    );
    expect(particleOrigin(steam).distanceTo(expected)).toBeLessThan(1e-6);
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
  expect(scene.getObjectByName('HelmetSteam')).toBeUndefined();
});
