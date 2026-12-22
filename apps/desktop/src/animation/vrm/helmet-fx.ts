import * as THREE from 'three';
import type {
  HelmetEyeGlowState,
  HelmetFxConfig,
  HelmetSteamConfig,
  PetExpressionId,
} from '../../types';

const TAU = 2 * Math.PI;
const MAX_PARTICLES = 112;
export const HELMET_STEAM_LAYER = 1;

interface EyeMaterial {
  color: THREE.Color;
  originalColor: THREE.Color;
  material: THREE.Material & { emissiveIntensity?: number };
  originalIntensity?: number;
}

function findEyeMaterials(model: THREE.Object3D, names: readonly string[]): EyeMaterial[] {
  const found = new Map<THREE.Material, EyeMaterial>();
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!names.includes(material.name) || found.has(material)) continue;
      const { emissive, color, emissiveIntensity } = material;
      const channel = emissive instanceof THREE.Color ? emissive : color;
      if (!(channel instanceof THREE.Color)) continue;
      found.set(material, {
        color: channel,
        originalColor: channel.clone(),
        material,
        originalIntensity:
          emissive === channel && typeof emissiveIntensity === 'number'
            ? emissiveIntensity
            : undefined,
      });
    }
  });
  return [...found.values()];
}

function compileGlow(state: HelmetEyeGlowState) {
  return { ...state, color: new THREE.Color(state.color), flicker: state.flicker ?? 0 };
}

export class HelmetFxController {
  private readonly eyes: EyeMaterial[];
  private readonly neutral: ReturnType<typeof compileGlow>;
  private readonly expressions = new Map<string, ReturnType<typeof compileGlow>>();
  private readonly steam?: HelmetSteam;
  private readonly color = new THREE.Color();
  private readonly targetColor = new THREE.Color();
  private intensity = 0;
  private pulseHz = 0;
  private pulseAmplitude = 0;
  private flicker = 0;
  private phase = 0;
  private elapsed = 0;
  private disposed = false;

  constructor(
    model: THREE.Object3D,
    scene: THREE.Scene,
    config: HelmetFxConfig,
    head?: THREE.Object3D | null,
  ) {
    this.eyes = findEyeMaterials(model, config.eyeMaterialNames);
    this.neutral = compileGlow(config.neutral);
    for (const [id, state] of Object.entries(config.expressions ?? {})) {
      this.expressions.set(id, compileGlow(state));
    }
    const steam = config.angrySteam;
    if (steam && steam.particlesPerSecond > 0) {
      const anchor = model.getObjectByName(steam.anchorName);
      const emitter = anchor ?? head;
      if (emitter) this.steam = new HelmetSteam(scene, emitter, steam, Boolean(anchor));
    }
    this.reset();
  }

  update(dt: number, expression?: PetExpressionId, expressionWeight = 1): void {
    if (this.disposed || !Number.isFinite(dt) || dt < 0) return;
    const weight =
      expression && Number.isFinite(expressionWeight)
        ? THREE.MathUtils.clamp(expressionWeight, 0, 1)
        : 0;
    if (this.eyes.length) {
      const neutral = this.neutral;
      const target = (expression && this.expressions.get(expression)) || neutral;
      const blend = 1 - Math.exp(-12 * dt);
      const lerp = THREE.MathUtils.lerp;
      this.color.lerp(this.targetColor.copy(neutral.color).lerp(target.color, weight), blend);
      this.intensity = lerp(
        this.intensity,
        lerp(neutral.intensity, target.intensity, weight),
        blend,
      );
      this.pulseHz = lerp(this.pulseHz, lerp(neutral.pulseHz, target.pulseHz, weight), blend);
      this.pulseAmplitude = lerp(
        this.pulseAmplitude,
        lerp(neutral.pulseAmplitude, target.pulseAmplitude, weight),
        blend,
      );
      this.flicker = lerp(this.flicker, lerp(neutral.flicker, target.flicker, weight), blend);
      this.phase = (this.phase + this.pulseHz * TAU * dt) % TAU;
      this.elapsed += dt;

      const pulse =
        this.pulseHz > 0.001 ? 0.78 * Math.sin(this.phase) + 0.22 * Math.sin(3 * this.phase) : 0;
      const flicker = Math.sin(41 * this.elapsed) * Math.sin(63 * this.elapsed + 0.6);
      this.applyGlow(
        this.intensity * Math.max(0, 1 + this.pulseAmplitude * pulse + this.flicker * flicker),
      );
    }
    if (dt > 0) this.steam?.update(dt, expression, weight);
  }

  reset(): void {
    if (this.disposed) return;
    this.color.copy(this.neutral.color);
    this.intensity = this.neutral.intensity;
    this.pulseHz = this.neutral.pulseHz;
    this.pulseAmplitude = this.neutral.pulseAmplitude;
    this.flicker = this.neutral.flicker;
    this.phase = 0;
    this.elapsed = 0;
    this.applyGlow(this.intensity);
    this.steam?.reset();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.steam?.dispose();
    for (const eye of this.eyes) {
      eye.color.copy(eye.originalColor);
      if (eye.originalIntensity !== undefined)
        eye.material.emissiveIntensity = eye.originalIntensity;
    }
  }

  private applyGlow(brightness: number): void {
    for (const eye of this.eyes) {
      eye.color.copy(this.color);
      if (eye.originalIntensity === undefined) eye.color.multiplyScalar(brightness);
      else eye.material.emissiveIntensity = brightness;
    }
  }
}

function createSteamTexture(): THREE.Texture {
  const size = 64;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const v = ((y + 0.5) / size) * 2 - 1;
      const envelope = Math.max(0, 1 - Math.hypot(u, v));
      const wisps = 0.86 + 0.14 * Math.sin(12 * u - 8 * v) * Math.cos(9 * u + 7 * v);
      const i = (y * size + x) * 4;
      pixels.set([255, 255, 255, Math.round(255 * envelope ** 1.5 * wisps)], i);
    }
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext?.('2d');
    if (ctx) {
      const image = ctx.createImageData(size, size);
      image.data.set(pixels);
      ctx.putImageData(image, 0, 0);
      return new THREE.CanvasTexture(canvas);
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

interface SteamParticle {
  center: THREE.Vector3;
  velocity: THREE.Vector3;
  age: number;
  life: number;
  size: number;
  curl: number;
}

class HelmetSteam {
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly texture = createSteamTexture();
  private readonly centers = new THREE.InstancedBufferAttribute(
    new Float32Array(MAX_PARTICLES * 3),
    3,
  );
  private readonly styles = new THREE.InstancedBufferAttribute(
    new Float32Array(MAX_PARTICLES * 2),
    2,
  );
  private readonly particles: SteamParticle[] = Array.from({ length: MAX_PARTICLES }, () => ({
    center: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    age: 0,
    life: 0,
    size: 0,
    curl: 0,
  }));
  private readonly position = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly offset: THREE.Vector3;
  private readonly jetRotation: THREE.Quaternion;
  private readonly worldJetRotation = new THREE.Quaternion();
  private count = 0;
  private carry = 0;
  private hole = 0;

  constructor(
    scene: THREE.Scene,
    private readonly emitter: THREE.Object3D,
    private readonly config: HelmetSteamConfig,
    atAnchor: boolean,
  ) {
    this.offset = atAnchor ? new THREE.Vector3() : new THREE.Vector3(...config.localOffset);
    // 资产锚点骨以局部 +Y 指向骨尾。回退头骨的轴按 VRM 标准姿态对齐。
    const forward = atAnchor
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(0, -1 / 6, 1).normalize();
    this.jetRotation = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      forward,
    );

    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3),
    );
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute('steamCenter', this.centers.setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('steamStyle', this.styles.setUsage(THREE.DynamicDrawUsage));
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      uniforms: { cloud: { value: this.texture }, tint: { value: new THREE.Color(config.color) } },
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      vertexShader: `
        attribute vec3 steamCenter;
        attribute vec2 steamStyle;
        varying vec2 cloudUv;
        varying float cloudOpacity;
        void main() {
          cloudUv = position.xy + 0.5;
          cloudOpacity = steamStyle.y;
          vec4 viewCenter = viewMatrix * vec4(steamCenter, 1.0);
          viewCenter.xy += position.xy * steamStyle.x;
          gl_Position = projectionMatrix * viewCenter;
        }
      `,
      fragmentShader: `
        uniform sampler2D cloud;
        uniform vec3 tint;
        varying vec2 cloudUv;
        varying float cloudOpacity;
        void main() {
          gl_FragColor = vec4(tint, texture2D(cloud, cloudUv).a * cloudOpacity);
          #include <colorspace_fragment>
        }
      `,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'HelmetSteam';
    this.mesh.layers.set(HELMET_STEAM_LAYER);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(dt: number, expression: PetExpressionId | undefined, weight: number): void {
    const emitting =
      expression && weight > 0 && this.config.triggerExpressions.includes(expression);
    if (!emitting && this.count === 0) {
      this.carry = 0;
      return;
    }
    const drag = Math.exp(-2.8 * dt);
    for (let i = 0; i < this.count;) {
      const particle = this.particles[i]!;
      particle.age += dt;
      if (particle.age >= particle.life) {
        this.particles[i] = this.particles[--this.count]!;
        this.particles[this.count] = particle;
        continue;
      }
      particle.center.addScaledVector(particle.velocity, dt);
      particle.velocity.multiplyScalar(drag);
      particle.velocity.y += particle.size * 9 * dt;
      particle.velocity.x += Math.sin(particle.age * 12 + particle.curl) * particle.size * 6 * dt;
      i++;
    }

    if (emitting) {
      this.carry += this.config.particlesPerSecond * weight * dt;
      const births = Math.floor(this.carry);
      this.carry -= births;
      if (births > 0 && this.count < MAX_PARTICLES) this.emit(births);
    } else {
      this.carry = 0;
    }

    const smoothstep = THREE.MathUtils.smoothstep;
    for (let i = 0; i < this.count; i++) {
      const { center, size, age, life } = this.particles[i]!;
      const opacity = 0.57 * smoothstep(age, 0, 0.065) * (1 - smoothstep(age / life, 0.2, 1));
      this.centers.setXYZ(i, center.x, center.y, center.z);
      this.styles.setXY(i, size * (1 + (2.6 * age) / life), opacity);
    }
    this.centers.needsUpdate = this.styles.needsUpdate = true;
    this.mesh.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
  }

  reset(): void {
    this.count = this.carry = this.hole = 0;
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
  }

  private emit(births: number): void {
    this.emitter.updateWorldMatrix(true, false);
    this.emitter.matrixWorld.decompose(this.position, this.rotation, this.scale);
    this.worldJetRotation.copy(this.rotation).multiply(this.jetRotation);
    const unitScale =
      (Math.abs(this.scale.x) + Math.abs(this.scale.y) + Math.abs(this.scale.z)) / 3;
    const { holeOffsets, speed, spread } = this.config;
    const random = Math.random;
    const end = Math.min(this.count + births, MAX_PARTICLES);
    while (this.count < end) {
      const particle = this.particles[this.count++]!;
      particle.center.copy(this.offset);
      particle.center.x += holeOffsets[this.hole]!;
      particle.center.applyMatrix4(this.emitter.matrixWorld);
      this.hole = (this.hole + 1) % holeOffsets.length;
      particle.velocity
        .set((2 * random() - 1) * spread, (2 * random() - 1) * spread * 0.55, 1)
        .normalize()
        .applyQuaternion(this.worldJetRotation)
        .multiplyScalar(unitScale * speed * (0.85 + random() * 0.3));
      particle.age = 0;
      particle.life = 0.52 + random() * 0.2;
      particle.size = unitScale * (0.025 + random() * 0.013);
      particle.curl = random() * TAU;
    }
  }
}
