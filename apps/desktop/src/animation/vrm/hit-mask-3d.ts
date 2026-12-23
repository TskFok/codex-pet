import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import type { PetHitZone } from '../../components/pet-interactions';
import type { AlphaMask } from '../hit-mask';
import { HELMET_STEAM_LAYER } from './helmet-fx';

const MASK_THROTTLE_MS = 180;
const MASK_DOWNSCALE = 4;
const MASK_DILATE_CELLS = 1;

export interface ProjectedSkeletonAnchors {
  headX: number;
  headY: number;
  chestY: number;
  feetY: number;
  leftX: number;
  rightX: number;
  rightHand?: { x: number; y: number };
  waist?: { x: number; y: number };
  /** 双手、双脚各自的中点 */
  hands?: { x: number; y: number };
  feet?: { x: number; y: number };
}

/**
 * 3D 点击穿透掩码采样器：
 * - 以 1/4 逻辑分辨率渲染至离屏 WebGLRenderTarget，按 180ms 节流读回（仅 ~26KB），避免主画布 preserveDrawingBuffer；
 * - 同时将 VRM 头/胸/脚骨骼实时投影到窗口归一化坐标 [0, 1]，让坐姿/蜷缩/站立时的摸头、戳身体、挠脚判定均精确跟随骨骼。
 */
export class HitMask3D {
  private target?: THREE.WebGLRenderTarget;
  private pixelBuf?: Uint8Array;
  private maskW = 0;
  private maskH = 0;
  private lastSampleAt = -Infinity;
  private lastSignature = '';
  private lastMask?: AlphaMask;
  private readonly tmpVec = new THREE.Vector3();

  get currentMask(): AlphaMask | undefined {
    return this.lastMask;
  }

  reset(): void {
    this.lastSampleAt = -Infinity;
    this.lastSignature = '';
    this.lastMask = undefined;
  }

  private ensureTarget(fullWidth: number, fullHeight: number): void {
    const w = Math.max(16, Math.round(fullWidth / MASK_DOWNSCALE));
    const h = Math.max(16, Math.round(fullHeight / MASK_DOWNSCALE));
    if (this.target && this.maskW === w && this.maskH === h) return;
    this.target?.dispose();
    this.maskW = w;
    this.maskH = h;
    this.target = new THREE.WebGLRenderTarget(w, h, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.pixelBuf = new Uint8Array(w * h * 4);
    this.lastSignature = '';
  }

  sample(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    fullWidth: number,
    fullHeight: number,
    nowMs: number,
    force = false,
  ): AlphaMask | undefined {
    if (fullWidth <= 0 || fullHeight <= 0) return undefined;
    if (!force && this.lastMask && nowMs - this.lastSampleAt < MASK_THROTTLE_MS) {
      return undefined;
    }
    this.lastSampleAt = nowMs;
    this.ensureTarget(fullWidth, fullHeight);
    if (!this.target || !this.pixelBuf) return undefined;

    const prevTarget = renderer.getRenderTarget();
    const steamLayers = camera.layers?.isEnabled(HELMET_STEAM_LAYER) ? camera.layers : undefined;
    // 蒸汽随角色渲染，点击区域只采样角色与原有场景。
    steamLayers?.disable(HELMET_STEAM_LAYER);
    try {
      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(this.target, 0, 0, this.maskW, this.maskH, this.pixelBuf);
    } finally {
      steamLayers?.enable(HELMET_STEAM_LAYER);
      renderer.setRenderTarget(prevTarget);
    }

    const w = this.maskW;
    const h = this.maskH;
    const solid = new Uint8Array(w * h);
    // WebGL 像素行自底向上，翻转至 Canvas 自顶向下坐标
    for (let y = 0; y < h; y++) {
      const srcRow = (h - 1 - y) * w;
      for (let x = 0; x < w; x++) {
        if (this.pixelBuf[(srcRow + x) * 4 + 3]! > 14) {
          // 外扩 1 格安全余量，避免轻微发梢晃动导致漏点
          const y0 = Math.max(0, y - MASK_DILATE_CELLS);
          const y1 = Math.min(h - 1, y + MASK_DILATE_CELLS);
          const x0 = Math.max(0, x - MASK_DILATE_CELLS);
          const x1 = Math.min(w - 1, x + MASK_DILATE_CELLS);
          for (let dy = y0; dy <= y1; dy++) {
            const rowBase = dy * w;
            for (let dx = x0; dx <= x1; dx++) {
              solid[rowBase + dx] = 1;
            }
          }
        }
      }
    }

    const scaleX = fullWidth / w;
    const scaleY = fullHeight / h;
    const runs: [number, number, number][] = [];
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    let count = 0;

    for (let y = 0; y < h; y++) {
      const rowStart = Math.floor(y * scaleY);
      const rowEnd = y === h - 1 ? fullHeight : Math.min(fullHeight, Math.floor((y + 1) * scaleY));
      if (rowEnd <= rowStart) continue;

      const rowSegs: [number, number][] = [];
      let segStart = -1;
      for (let x = 0; x <= w; x++) {
        const hit = x < w && solid[y * w + x] === 1;
        if (hit) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          count++;
        }
        if (hit && segStart === -1) segStart = x;
        if (!hit && segStart >= 0) {
          const left = Math.max(0, Math.floor(segStart * scaleX));
          const right = Math.min(fullWidth, Math.ceil(x * scaleX));
          if (right > left) {
            const prev = rowSegs[rowSegs.length - 1];
            if (prev && left <= prev[1]) {
              prev[1] = Math.max(prev[1], right);
            } else {
              rowSegs.push([left, right]);
            }
          }
          segStart = -1;
        }
      }

      if (rowSegs.length > 0) {
        // 按行严格升序输出（同一行内按 left 升序且互不重叠），满足原生端 AlphaMask::validate 校验
        for (let row = rowStart; row < rowEnd; row++) {
          for (const [left, right] of rowSegs) {
            runs.push([row, left, right]);
          }
        }
      }
    }

    // 粗略包络签名未变且非强制刷新时跳过重复 IPC
    const sig = `${fullWidth}x${fullHeight}:${minX},${minY},${maxX},${maxY}:${Math.round(count / 8)}`;
    if (!force && sig === this.lastSignature) return undefined;
    this.lastSignature = sig;

    const mask: AlphaMask = { width: fullWidth, height: fullHeight, runs };
    this.lastMask = mask;
    return mask;
  }

  /** 将 3D 角色关键骨骼投影至归一化窗口坐标 [0, 1] */
  projectAnchors(vrm: VRM, camera: THREE.Camera): ProjectedSkeletonAnchors | undefined {
    const humanoid = vrm.humanoid;
    if (!humanoid) return undefined;

    const projectNode = (
      node: THREE.Object3D | null | undefined,
    ): { x: number; y: number } | undefined => {
      if (!node) return undefined;
      node.getWorldPosition(this.tmpVec);
      this.tmpVec.project(camera);
      return {
        x: (this.tmpVec.x + 1) * 0.5,
        y: (1 - this.tmpVec.y) * 0.5,
      };
    };

    const head = projectNode(humanoid.getNormalizedBoneNode('head'));
    const chest = projectNode(
      humanoid.getNormalizedBoneNode('chest') ?? humanoid.getNormalizedBoneNode('spine'),
    );
    const leftFoot = projectNode(humanoid.getNormalizedBoneNode('leftFoot'));
    const rightFoot = projectNode(humanoid.getNormalizedBoneNode('rightFoot'));
    const leftArm = projectNode(humanoid.getNormalizedBoneNode('leftUpperArm'));
    const rightArm = projectNode(humanoid.getNormalizedBoneNode('rightUpperArm'));

    if (!head || !chest) return undefined;
    const feetY =
      leftFoot && rightFoot
        ? Math.max(leftFoot.y, rightFoot.y)
        : Math.min(0.98, chest.y + Math.max(0.14, (chest.y - head.y) * 2.1));
    const halfSpan =
      leftArm && rightArm ? Math.max(0.06, Math.abs(leftArm.x - rightArm.x) * 0.55) : 0.08;

    const midpoint = (a: typeof head | undefined, b: typeof head | undefined) =>
      a && b ? { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 } : (a ?? b);
    const rightHand = projectNode(humanoid.getNormalizedBoneNode('rightHand'));

    return {
      headX: head.x,
      headY: head.y,
      chestY: chest.y,
      feetY,
      leftX: head.x - halfSpan,
      rightX: head.x + halfSpan,
      rightHand,
      waist: projectNode(humanoid.getNormalizedBoneNode('hips')),
      hands: midpoint(projectNode(humanoid.getNormalizedBoneNode('leftHand')), rightHand),
      feet: midpoint(leftFoot, rightFoot),
    };
  }

  classifyZone(
    x: number,
    y: number,
    anchors: ProjectedSkeletonAnchors | undefined,
  ): PetHitZone | undefined {
    if (!anchors) return undefined;
    const headBodySplit = anchors.headY + (anchors.chestY - anchors.headY) * 0.65;
    if (y <= headBodySplit) return 'head';
    const bodyFeetSplit = anchors.chestY + (anchors.feetY - anchors.chestY) * 0.68;
    if (y >= bodyFeetSplit) return 'feet';
    if (x < anchors.leftX) return 'body-left';
    if (x > anchors.rightX) return 'body-right';
    return 'body-center';
  }

  dispose(): void {
    this.target?.dispose();
    this.target = undefined;
    this.pixelBuf = undefined;
  }
}
