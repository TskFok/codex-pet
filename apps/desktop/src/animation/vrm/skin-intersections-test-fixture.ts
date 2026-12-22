import * as THREE from 'three';
import { expect } from 'vitest';
import { SkinnedSurface } from './skinned-surface-test-fixture';
import type { LoadedVrmAsset } from './vrm-loader';

interface Face {
  surface: SkinnedSurface;
  offsets: readonly [number, number, number];
}

/** 用绑定姿势划分三角面，每帧更新蒙皮包围盒，只对候选叶节点做精确相交检测。 */
class FaceBounds {
  readonly bounds = new THREE.Box3();
  readonly children?: readonly [FaceBounds, FaceBounds];

  constructor(readonly faces: Face[]) {
    if (faces.length <= 8) return;
    const axis = this.splitAxis();
    this.faces.sort((a, b) => this.center(a, axis) - this.center(b, axis));
    const middle = Math.floor(faces.length / 2);
    this.children = [new FaceBounds(faces.slice(0, middle)), new FaceBounds(faces.slice(middle))];
  }

  private center({ surface: { bindPositions }, offsets: [a, b, c] }: Face, axis: number) {
    return (bindPositions[a + axis]! + bindPositions[b + axis]! + bindPositions[c + axis]!) / 3;
  }

  private splitAxis(): number {
    const spans = [0, 1, 2].map((axis) => {
      let min = Infinity;
      let max = -Infinity;
      for (const face of this.faces) {
        const value = this.center(face, axis);
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      return max - min;
    });
    return spans.indexOf(Math.max(...spans));
  }

  refit(point: THREE.Vector3): void {
    this.bounds.makeEmpty();
    if (this.children) {
      for (const child of this.children) {
        child.refit(point);
        this.bounds.union(child.bounds);
      }
      return;
    }
    for (const { surface, offsets } of this.faces) {
      for (const offset of offsets)
        this.bounds.expandByPoint(point.fromArray(surface.skinnedPositions, offset));
    }
  }
}

class CrossingFaces {
  private readonly a = new THREE.Triangle();
  private readonly b = new THREE.Triangle();
  private readonly ray = new THREE.Ray();
  readonly hit = new THREE.Vector3();
  private readonly min = new THREE.Vector3();
  private readonly max = new THREE.Vector3();

  intersects(a: FaceBounds, b: FaceBounds): boolean {
    if (!a.bounds.intersectsBox(b.bounds)) return false;
    if (a.children && (!b.children || a.faces.length >= b.faces.length)) {
      return a.children.some((child) => this.intersects(child, b));
    }
    if (b.children) return b.children.some((child) => this.intersects(a, child));
    return this.intersectsLeaves(a, b);
  }

  private setTriangle(target: THREE.Triangle, { surface, offsets: [a, b, c] }: Face) {
    const p = surface.skinnedPositions;
    target.a.fromArray(p, a);
    target.b.fromArray(p, b);
    target.c.fromArray(p, c);
  }

  private intersectsLeaves(a: FaceBounds, b: FaceBounds): boolean {
    for (const face of a.faces) {
      this.setTriangle(this.a, face);
      const { a: p, b: q, c: r } = this.a;
      this.min.copy(p).min(q).min(r);
      this.max.copy(p).max(q).max(r);
      for (const other of b.faces) {
        this.setTriangle(this.b, other);
        const { a: x, b: y, c: z } = this.b;
        if (
          Math.max(x.x, y.x, z.x) < this.min.x ||
          Math.min(x.x, y.x, z.x) > this.max.x ||
          Math.max(x.y, y.y, z.y) < this.min.y ||
          Math.min(x.y, y.y, z.y) > this.max.y ||
          Math.max(x.z, y.z, z.z) < this.min.z ||
          Math.min(x.z, y.z, z.z) > this.max.z
        )
          continue;
        if (
          this.crosses(p, q, this.b) ||
          this.crosses(q, r, this.b) ||
          this.crosses(r, p, this.b) ||
          this.crosses(x, y, this.a) ||
          this.crosses(y, z, this.a) ||
          this.crosses(z, x, this.a)
        )
          return true;
      }
    }
    return false;
  }

  private crosses(start: THREE.Vector3, end: THREE.Vector3, { a, b, c }: THREE.Triangle): boolean {
    this.ray.origin.copy(start);
    const length = this.ray.direction.subVectors(end, start).length();
    if (length <= 1e-7) return false;
    this.ray.direction.divideScalar(length);
    if (!this.ray.intersectTriangle(a, b, c, false, this.hit)) return false;
    // 共面或只在顶点相接的蒙皮面没有互相穿过。
    return (
      this.hit.distanceToSquared(start) > 1e-14 &&
      this.hit.distanceToSquared(end) > 1e-14 &&
      this.hit.distanceToSquared(start) < length * length
    );
  }
}

export class SkinIntersections<Region extends string> {
  private readonly surfaces: SkinnedSurface[] = [];
  private readonly pairs: readonly (readonly [FaceBounds, FaceBounds])[];
  private readonly bounds: FaceBounds[];
  private readonly probe = new CrossingFaces();
  private readonly point = new THREE.Vector3();

  constructor(
    private readonly asset: LoadedVrmAsset,
    regions: readonly Region[],
    pairs: readonly (readonly [Region, Region])[],
    regionOf: (bone: string) => Region | undefined,
  ) {
    const groups: Face[][] = regions.map(() => []);
    asset.vrm.scene.traverse((mesh) => {
      if (!(mesh instanceof THREE.SkinnedMesh)) return;
      const zones = mesh.skeleton.bones.map((bone) => {
        const region = regionOf(bone.name);
        return region === undefined ? -1 : regions.indexOf(region);
      });
      const surface = new SkinnedSurface(mesh, zones, regions.length);
      this.surfaces.push(surface);
      const index = mesh.geometry.getIndex()!;
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i),
          b = index.getX(i + 1),
          c = index.getX(i + 2);
        // 关节混合权重带属于相连蒙皮。独立面使用三个顶点共有的区域。
        const bit = surface.regions[a]! & surface.regions[b]! & surface.regions[c]!;
        if (bit) groups[Math.log2(bit)]!.push({ surface, offsets: [a * 3, b * 3, c * 3] });
      }
    });
    this.bounds = groups.map((faces, i) => {
      expect(faces.length, regions[i]).toBeGreaterThan(0);
      return new FaceBounds(faces);
    });
    this.pairs = pairs.map(([a, b]) => [
      this.bounds[regions.indexOf(a)]!,
      this.bounds[regions.indexOf(b)]!,
    ]);
  }

  sample(): (string | undefined)[] {
    this.asset.root.updateMatrixWorld(true);
    for (const surface of this.surfaces) surface.refit();
    for (const bounds of this.bounds) bounds.refit(this.point);
    return this.pairs.map(([a, b]) =>
      this.probe.intersects(a, b)
        ? this.probe.hit
            .toArray()
            .map((n) => n.toFixed(3))
            .join(', ')
        : undefined,
    );
  }
}
