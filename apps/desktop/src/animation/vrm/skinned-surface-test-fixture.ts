import * as THREE from 'three';
import { expect } from 'vitest';
import type { LoadedVrmAsset } from './vrm-loader';

const regionWeight = 0.75;
const voxelSize = 0.012;

/** 缓存每根骨骼的蒙皮矩阵及稀疏形态差值，供整段 60 Hz 采样。 */
export class SkinnedSurface {
  readonly regionCounts: Uint32Array;
  readonly bindPositions: Float32Array;
  private readonly morphPositions: Float32Array;
  readonly skinnedPositions: Float64Array;
  readonly regions: Uint16Array;
  private readonly boneOffsets: Uint16Array;
  private readonly weights: Float32Array;
  private readonly matrices: Float64Array;
  private readonly surfaceSamples: {
    a: number;
    b: number;
    c: number;
    wb: number;
    wc: number;
    bit: number;
  }[] = [];
  private readonly morphs: { index: number; offsets: Uint32Array; deltas: Float32Array }[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly toWorld = new THREE.Matrix4();

  constructor(
    private readonly mesh: THREE.SkinnedMesh,
    zoneIndices: readonly number[],
    regionCount: number,
    cell?: number,
  ) {
    this.regionCounts = new Uint32Array(regionCount);
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    this.bindPositions = new Float32Array(position!.count * 3);
    this.morphPositions = new Float32Array(this.bindPositions.length);
    this.skinnedPositions = new Float64Array(this.bindPositions.length);
    this.regions = new Uint16Array(position!.count);
    this.boneOffsets = new Uint16Array(position!.count * 4);
    this.weights = new Float32Array(this.boneOffsets.length);
    this.matrices = new Float64Array(mesh.skeleton.bones.length * 16);
    const regionWeights = new Float32Array(position!.count * regionCount);
    for (let i = 0; i < position!.count; i++) {
      for (let j = 0; j < 3; j++) this.bindPositions[i * 3 + j] = position!.getComponent(i, j);
      for (let j = 0; j < 4; j++) {
        const bone = skinIndex!.getComponent(i, j);
        const weight = skinWeight!.getComponent(i, j);
        this.boneOffsets[i * 4 + j] = bone * 16;
        this.weights[i * 4 + j] = weight;
        const zone = zoneIndices[bone]!;
        if (zone >= 0) regionWeights[i * regionCount + zone]! += weight;
      }
      for (let zone = 0; zone < regionCount; zone++) {
        if (regionWeights[i * regionCount + zone]! < regionWeight) continue;
        // 关节的混合权重带是相连表面，按部位的蒙皮权重识别独立表面。
        this.regions[i] = 1 << zone;
        this.regionCounts[zone]!++;
      }
    }
    const indices = mesh.geometry.getIndex()!;
    const scale = mesh.matrixWorld.getMaxScaleOnAxis();
    const edge = (a: number, b: number) =>
      Math.hypot(
        this.bindPositions[a]! - this.bindPositions[b]!,
        this.bindPositions[a + 1]! - this.bindPositions[b + 1]!,
        this.bindPositions[a + 2]! - this.bindPositions[b + 2]!,
      ) * scale;
    for (let i = 0; i < indices.count; i += 3) {
      const a = indices.getX(i);
      const b = indices.getX(i + 1);
      const c = indices.getX(i + 2);
      const candidates = this.regions[a]! | this.regions[b]! | this.regions[c]!;
      if (!candidates) continue;
      // 补采稀疏袖面、衣褶和鞋面。跨区三角面按采样点的插值权重归属。
      const steps = Math.ceil(
        Math.max(edge(a * 3, b * 3), edge(b * 3, c * 3), edge(c * 3, a * 3)) / (cell ?? Infinity),
      );
      if (steps < 2) continue;
      for (let j = 0; j < steps; j++) {
        for (let k = 0; k <= steps - j; k++) {
          if (k === steps || j + k === 0) continue;
          const wb = j / steps,
            wc = k / steps,
            wa = 1 - wb - wc;
          for (let zone = 0; zone < regionCount; zone++) {
            const bit = 1 << zone;
            if (!(candidates & bit)) continue;
            const weight =
              wa * regionWeights[a * regionCount + zone]! +
              wb * regionWeights[b * regionCount + zone]! +
              wc * regionWeights[c * regionCount + zone]!;
            if (weight >= regionWeight)
              this.surfaceSamples.push({ a: a * 3, b: b * 3, c: c * 3, wb, wc, bit });
          }
        }
      }
    }
    mesh.geometry.morphAttributes.position?.forEach((attribute, index) => {
      const offsets: number[] = [];
      const deltas: number[] = [];
      for (let i = 0; i < position!.count; i++) {
        for (let j = 0; j < 3; j++) {
          const offset = i * 3 + j;
          const delta =
            attribute.getComponent(i, j) -
            (mesh.geometry.morphTargetsRelative ? 0 : this.bindPositions[offset]!);
          if (delta === 0) continue;
          offsets.push(offset);
          deltas.push(delta);
        }
      }
      if (offsets.length)
        this.morphs.push({
          index,
          offsets: Uint32Array.from(offsets),
          deltas: Float32Array.from(deltas),
        });
    });
  }

  refit(): void {
    const { mesh, matrices, skinnedPositions } = this;
    this.toWorld.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
    const { bones, boneInverses } = mesh.skeleton;
    bones.forEach((bone, i) => {
      this.matrix
        .multiplyMatrices(bone.matrixWorld, boneInverses[i]!)
        .multiply(mesh.bindMatrix)
        .premultiply(this.toWorld);
      matrices.set(this.matrix.elements, i * 16);
    });

    let positions = this.bindPositions;
    for (const { index, offsets, deltas } of this.morphs) {
      const influence = mesh.morphTargetInfluences?.[index] ?? 0;
      if (!influence) continue;
      if (positions === this.bindPositions) {
        positions = this.morphPositions;
        positions.set(this.bindPositions);
      }
      for (let i = 0; i < offsets.length; i++) positions[offsets[i]!]! += influence * deltas[i]!;
    }

    for (let i = 0; i < this.regions.length; i++) {
      const x = positions[i * 3]!,
        y = positions[i * 3 + 1]!,
        z = positions[i * 3 + 2]!;
      let sx = 0,
        sy = 0,
        sz = 0;
      for (let j = i * 4; j < i * 4 + 4; j++) {
        const weight = this.weights[j];
        if (!weight) continue;
        const m = this.boneOffsets[j]!;
        sx +=
          weight *
          (matrices[m]! * x + matrices[m + 4]! * y + matrices[m + 8]! * z + matrices[m + 12]!);
        sy +=
          weight *
          (matrices[m + 1]! * x + matrices[m + 5]! * y + matrices[m + 9]! * z + matrices[m + 13]!);
        sz +=
          weight *
          (matrices[m + 2]! * x + matrices[m + 6]! * y + matrices[m + 10]! * z + matrices[m + 14]!);
      }
      skinnedPositions[i * 3] = sx;
      skinnedPositions[i * 3 + 1] = sy;
      skinnedPositions[i * 3 + 2] = sz;
    }
  }

  sample(occupy: (x: number, y: number, z: number, bit: number) => void): void {
    this.refit();
    const { skinnedPositions } = this;
    for (let i = 0; i < this.regions.length; i++) {
      if (this.regions[i])
        occupy(
          skinnedPositions[i * 3]!,
          skinnedPositions[i * 3 + 1]!,
          skinnedPositions[i * 3 + 2]!,
          this.regions[i]!,
        );
    }
    for (const { a, b, c, wb, wc, bit } of this.surfaceSamples) {
      const wa = 1 - wb - wc;
      occupy(
        wa * skinnedPositions[a]! + wb * skinnedPositions[b]! + wc * skinnedPositions[c]!,
        wa * skinnedPositions[a + 1]! +
          wb * skinnedPositions[b + 1]! +
          wc * skinnedPositions[c + 1]!,
        wa * skinnedPositions[a + 2]! +
          wb * skinnedPositions[b + 2]! +
          wc * skinnedPositions[c + 2]!,
        bit,
      );
    }
  }
}

interface SurfaceRegions<Region extends string> {
  regions: readonly Region[];
  pairs: readonly (readonly [Region, Region])[];
  regionOf: (bone: string) => Region | undefined;
}

export class SurfaceVoxels<Region extends string> {
  private readonly cells = new Uint16Array(256 * 128 * 128);
  private readonly usedCells: number[] = [];
  private readonly surfaces: SkinnedSurface[] = [];
  private readonly pairMasks: number[];

  constructor(
    private readonly asset: LoadedVrmAsset,
    { regions, pairs, regionOf }: SurfaceRegions<Region>,
  ) {
    const coverage = new Uint32Array(regions.length);
    asset.vrm.scene.traverse((mesh) => {
      if (!(mesh instanceof THREE.SkinnedMesh)) return;
      const zoneIndices = mesh.skeleton.bones.map((bone) => {
        const region = regionOf(bone.name);
        return region === undefined ? -1 : regions.indexOf(region);
      });
      const surface = new SkinnedSurface(mesh, zoneIndices, regions.length, voxelSize);
      surface.regionCounts.forEach((count, i) => {
        coverage[i]! += count;
      });
      this.surfaces.push(surface);
    });
    regions.forEach((region, i) => expect(coverage[i], region).toBeGreaterThan(0));
    this.pairMasks = pairs.map(([a, b]) => (1 << regions.indexOf(a)) | (1 << regions.indexOf(b)));
  }

  private readonly occupy = (x: number, y: number, z: number, bit: number) => {
    const ix = Math.floor(x / voxelSize) + 64;
    const iy = Math.floor(y / voxelSize) + 16;
    const iz = Math.floor(z / voxelSize) + 128;
    if (!(ix >= 0 && ix < 128 && iy >= 0 && iy < 128 && iz >= 0 && iz < 256)) {
      throw new Error(`蒙皮顶点超出检测范围 (${x}, ${y}, ${z})`);
    }
    const key = ix + 128 * (iy + 128 * iz);
    if (this.cells[key] === 0) this.usedCells.push(key);
    this.cells[key]! |= bit;
  };

  sample() {
    this.asset.root.updateMatrixWorld(true);
    for (const surface of this.surfaces) surface.sample(this.occupy);

    const counts = new Uint32Array(this.pairMasks.length);
    const { pairMasks } = this;
    for (const key of this.usedCells) {
      const occupied = this.cells[key]!;
      this.cells[key] = 0;
      if ((occupied & (occupied - 1)) === 0) continue;
      for (let i = 0; i < pairMasks.length; i++) {
        if ((occupied & pairMasks[i]!) === pairMasks[i]) counts[i]!++;
      }
    }
    this.usedCells.length = 0;
    return counts;
  }
}
