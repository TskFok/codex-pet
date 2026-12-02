import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const OUT_DIR = join(REPO_ROOT, 'apps/desktop/src/assets/animations');

// 标准 VRM 1.0 人形骨架（T-Pose，hips 位于 y = 1.0，面朝 +Z，+Y 向上，+X 为角色左侧）
const SKELETON = [
  { name: 'hips', parent: -1, pos: [0, 1.0, 0] },
  { name: 'spine', parent: 0, pos: [0, 0.14, 0] },
  { name: 'chest', parent: 1, pos: [0, 0.16, 0] },
  { name: 'neck', parent: 2, pos: [0, 0.16, 0] },
  { name: 'head', parent: 3, pos: [0, 0.08, 0] },
  { name: 'leftShoulder', parent: 2, pos: [0.06, 0.13, 0] },
  { name: 'leftUpperArm', parent: 5, pos: [0.08, 0, 0] },
  { name: 'leftLowerArm', parent: 6, pos: [0.22, 0, 0] },
  { name: 'leftHand', parent: 7, pos: [0.20, 0, 0] },
  { name: 'rightShoulder', parent: 2, pos: [-0.06, 0.13, 0] },
  { name: 'rightUpperArm', parent: 9, pos: [-0.08, 0, 0] },
  { name: 'rightLowerArm', parent: 10, pos: [-0.22, 0, 0] },
  { name: 'rightHand', parent: 11, pos: [-0.20, 0, 0] },
  { name: 'leftUpperLeg', parent: 0, pos: [0.10, -0.05, 0] },
  { name: 'leftLowerLeg', parent: 13, pos: [0, -0.44, 0] },
  { name: 'leftFoot', parent: 14, pos: [0, -0.44, 0] },
  { name: 'rightUpperLeg', parent: 0, pos: [-0.10, -0.05, 0] },
  { name: 'rightLowerLeg', parent: 16, pos: [0, -0.44, 0] },
  { name: 'rightFoot', parent: 17, pos: [0, -0.44, 0] },
  // 左右手五指骨骼（供边缘扒框钩握、捉迷藏挥手与自然放松手型使用；无指骨模型会被 VRMAnimation 自动忽略）
  { name: 'leftThumbMetacarpal', parent: 8, pos: [0.02, -0.01, 0.025] },
  { name: 'leftThumbProximal', parent: 19, pos: [0.022, 0, 0.014] },
  { name: 'leftThumbDistal', parent: 20, pos: [0.018, 0, 0.008] },
  { name: 'leftIndexProximal', parent: 8, pos: [0.06, 0, 0.022] },
  { name: 'leftIndexIntermediate', parent: 22, pos: [0.028, 0, 0] },
  { name: 'leftIndexDistal', parent: 23, pos: [0.02, 0, 0] },
  { name: 'leftMiddleProximal', parent: 8, pos: [0.062, 0, 0.006] },
  { name: 'leftMiddleIntermediate', parent: 25, pos: [0.03, 0, 0] },
  { name: 'leftMiddleDistal', parent: 26, pos: [0.022, 0, 0] },
  { name: 'leftRingProximal', parent: 8, pos: [0.06, 0, -0.01] },
  { name: 'leftRingIntermediate', parent: 28, pos: [0.028, 0, 0] },
  { name: 'leftRingDistal', parent: 29, pos: [0.02, 0, 0] },
  { name: 'leftLittleProximal', parent: 8, pos: [0.055, 0, -0.025] },
  { name: 'leftLittleIntermediate', parent: 31, pos: [0.022, 0, 0] },
  { name: 'leftLittleDistal', parent: 32, pos: [0.016, 0, 0] },
  { name: 'rightThumbMetacarpal', parent: 12, pos: [-0.02, -0.01, 0.025] },
  { name: 'rightThumbProximal', parent: 34, pos: [-0.022, 0, 0.014] },
  { name: 'rightThumbDistal', parent: 35, pos: [-0.018, 0, 0.008] },
  { name: 'rightIndexProximal', parent: 12, pos: [-0.06, 0, 0.022] },
  { name: 'rightIndexIntermediate', parent: 37, pos: [-0.028, 0, 0] },
  { name: 'rightIndexDistal', parent: 38, pos: [-0.02, 0, 0] },
  { name: 'rightMiddleProximal', parent: 12, pos: [-0.062, 0, 0.006] },
  { name: 'rightMiddleIntermediate', parent: 40, pos: [-0.03, 0, 0] },
  { name: 'rightMiddleDistal', parent: 41, pos: [-0.022, 0, 0] },
  { name: 'rightRingProximal', parent: 12, pos: [-0.06, 0, -0.01] },
  { name: 'rightRingIntermediate', parent: 43, pos: [-0.028, 0, 0] },
  { name: 'rightRingDistal', parent: 44, pos: [-0.02, 0, 0] },
  { name: 'rightLittleProximal', parent: 12, pos: [-0.055, 0, -0.025] },
  { name: 'rightLittleIntermediate', parent: 46, pos: [-0.022, 0, 0] },
  { name: 'rightLittleDistal', parent: 47, pos: [-0.016, 0, 0] },
];

const BONE_INDEX = Object.fromEntries(SKELETON.map((bone, index) => [bone.name, index]));
const DEG = Math.PI / 180;

/** 与 Three.js Euler(x, y, z, 'XYZ') 一致的四元数转换。 */
function eulerXYZ(rxDeg, ryDeg, rzDeg) {
  const hx = (rxDeg * DEG) / 2;
  const hy = (ryDeg * DEG) / 2;
  const hz = (rzDeg * DEG) / 2;
  const cx = Math.cos(hx);
  const sx = Math.sin(hx);
  const cy = Math.cos(hy);
  const sy = Math.sin(hy);
  const cz = Math.cos(hz);
  const sz = Math.sin(hz);
  const qx = sx * cy * cz + cx * sy * sz;
  const qy = cx * sy * cz - sx * cy * sz;
  const qz = cx * cy * sz + sx * sy * cz;
  const qw = cx * cy * cz - sx * sy * sz;
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / len, qy / len, qz / len, qw / len];
}

function alignQuat(prev, next) {
  if (!prev) return next;
  const dot = prev[0] * next[0] + prev[1] * next[1] + prev[2] * next[2] + prev[3] * next[3];
  return dot < 0 ? [-next[0], -next[1], -next[2], -next[3]] : next;
}

/**
 * 根据时间点与采样函数构造标准 VRMC_vrm_animation 1.0 二进制 GLB。
 * sample(u) 接收归一化进度 u ∈ [0, 1]，返回：
 * - hipsPos?: [x, y, z]（相对于 restHipsPosition y=1.0 的绝对坐标）
 * - bones: Record<boneName, [rxDeg, ryDeg, rzDeg]>
 */
function buildVrmaGlb(name, durationSec, steps, sample) {
  const times = new Float32Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    times[i] = (durationSec * i) / steps;
  }

  const samples = [];
  for (let i = 0; i <= steps; i++) {
    samples.push(sample(i / steps));
  }

  // 每个动画写入完整骨骼（含五指），防止 CrossFade 遗留旧手型或旧姿势
  const coreBones = SKELETON.map((bone) => bone.name);

  const buffers = [];
  const bufferViews = [];
  const accessors = [];
  let byteOffset = 0;

  function pushTypedArray(typed, componentType, type, includeMinMax = false) {
    const pad = (4 - (byteOffset % 4)) % 4;
    if (pad > 0) {
      buffers.push(Buffer.alloc(pad));
      byteOffset += pad;
    }
    const raw = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: raw.byteLength,
    });
    buffers.push(raw);
    byteOffset += raw.byteLength;

    const components = type === 'SCALAR' ? 1 : type === 'VEC3' ? 3 : 4;
    const count = typed.length / components;
    const acc = {
      bufferView: viewIndex,
      componentType,
      count,
      type,
    };
    if (includeMinMax) {
      const min = new Array(components).fill(Infinity);
      const max = new Array(components).fill(-Infinity);
      for (let i = 0; i < count; i++) {
        for (let c = 0; c < components; c++) {
          const v = typed[i * components + c];
          if (v < min[c]) min[c] = v;
          if (v > max[c]) max[c] = v;
        }
      }
      acc.min = min;
      acc.max = max;
    }
    const accessorIndex = accessors.length;
    accessors.push(acc);
    return accessorIndex;
  }

  const timeAccessor = pushTypedArray(times, 5126, 'SCALAR', true);
  const samplers = [];
  const channels = [];

  // hips translation 轨道
  const hipsTrans = new Float32Array((steps + 1) * 3);
  for (let i = 0; i <= steps; i++) {
    const pos = samples[i].hipsPos ?? [0, 1.0, 0];
    hipsTrans[i * 3] = pos[0];
    hipsTrans[i * 3 + 1] = pos[1];
    hipsTrans[i * 3 + 2] = pos[2];
  }
  const hipsTransAcc = pushTypedArray(hipsTrans, 5126, 'VEC3');
  samplers.push({ input: timeAccessor, interpolation: 'LINEAR', output: hipsTransAcc });
  channels.push({
    sampler: samplers.length - 1,
    target: { node: BONE_INDEX.hips, path: 'translation' },
  });

  // 所有人形骨骼 rotation 轨道
  for (const boneName of coreBones) {
    const quats = new Float32Array((steps + 1) * 4);
    let prev = null;
    for (let i = 0; i <= steps; i++) {
      const rot = samples[i].bones?.[boneName] ?? [0, 0, 0];
      const q = alignQuat(prev, eulerXYZ(rot[0], rot[1], rot[2]));
      prev = q;
      quats[i * 4] = q[0];
      quats[i * 4 + 1] = q[1];
      quats[i * 4 + 2] = q[2];
      quats[i * 4 + 3] = q[3];
    }
    const rotAcc = pushTypedArray(quats, 5126, 'VEC4');
    samplers.push({ input: timeAccessor, interpolation: 'LINEAR', output: rotAcc });
    channels.push({
      sampler: samplers.length - 1,
      target: { node: BONE_INDEX[boneName], path: 'rotation' },
    });
  }

  // 构建 glTF 节点树
  const childrenMap = new Map();
  SKELETON.forEach((bone, idx) => {
    if (bone.parent >= 0) {
      if (!childrenMap.has(bone.parent)) childrenMap.set(bone.parent, []);
      childrenMap.get(bone.parent).push(idx);
    }
  });

  const nodes = SKELETON.map((bone, idx) => {
    const node = {
      name: bone.name,
      translation: bone.pos,
    };
    const children = childrenMap.get(idx);
    if (children && children.length > 0) node.children = children;
    return node;
  });

  const humanBones = {};
  SKELETON.forEach((bone, idx) => {
    humanBones[bone.name] = { node: idx };
  });

  const binPad = (4 - (byteOffset % 4)) % 4;
  if (binPad > 0) {
    buffers.push(Buffer.alloc(binPad));
    byteOffset += binPad;
  }
  const binChunk = Buffer.concat(buffers);

  const gltf = {
    asset: { version: '2.0', generator: 'codex-pet-vrma-generator' },
    extensionsUsed: ['VRMC_vrm_animation'],
    extensions: {
      VRMC_vrm_animation: {
        specVersion: '1.0',
        humanoid: { humanBones },
      },
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    buffers: [{ byteLength: binChunk.byteLength }],
    bufferViews,
    accessors,
    animations: [
      {
        name,
        channels,
        samplers,
      },
    ],
  };

  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.byteLength % 4)) % 4;
  if (jsonPad > 0) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  }

  const totalLength = 12 + 8 + jsonBuf.byteLength + 8 + binChunk.byteLength;
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 4, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonBuf.byteLength, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4); // JSON

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.byteLength, 0);
  binHeader.writeUInt32LE(0x004e4942, 4); // BIN

  return Buffer.concat([header, jsonHeader, jsonBuf, binHeader, binChunk]);
}

const TAU = Math.PI * 2;
const sin = (u, freq = 1, phase = 0) => Math.sin(u * TAU * freq + phase);
const cos = (u, freq = 1, phase = 0) => Math.cos(u * TAU * freq + phase);
const smoothstep = (t) => {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
};
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/**
 * 生成单手五指弯曲姿态：curl ∈ [0, 1]（0 为平伸，0.2 为自然放松，0.85 为扒边钩握）。
 * 左手（+X）向手心（-Y）卷曲为负 Z，右手（-X）向手心卷曲为正 Z。
 */
function handCurl(side, curl, spread = 0) {
  const s = side === 'left' ? -1 : 1;
  const p = 52 * curl;
  const m = 68 * curl;
  const d = 42 * curl;
  return {
    [`${side}ThumbMetacarpal`]: [0, -s * (14 * curl), s * (10 * curl)],
    [`${side}ThumbProximal`]: [0, -s * (22 * curl), s * (16 * curl)],
    [`${side}ThumbDistal`]: [0, -s * (16 * curl), s * (12 * curl)],
    [`${side}IndexProximal`]: [0, -s * spread * 6, s * p * 0.94],
    [`${side}IndexIntermediate`]: [0, 0, s * m * 0.94],
    [`${side}IndexDistal`]: [0, 0, s * d * 0.94],
    [`${side}MiddleProximal`]: [0, -s * spread * 2, s * p],
    [`${side}MiddleIntermediate`]: [0, 0, s * m],
    [`${side}MiddleDistal`]: [0, 0, s * d],
    [`${side}RingProximal`]: [0, s * spread * 2, s * p * 1.04],
    [`${side}RingIntermediate`]: [0, 0, s * m * 1.04],
    [`${side}RingDistal`]: [0, 0, s * d * 1.04],
    [`${side}LittleProximal`]: [0, s * spread * 6, s * p * 1.08],
    [`${side}LittleIntermediate`]: [0, 0, s * m * 1.08],
    [`${side}LittleDistal`]: [0, 0, s * d * 1.08],
  };
}

/** 严格左右镜像采样函数（x 取反、ry/rz 取反、left/right 骨骼互换），保证左右屏幕边缘动作完全对称。 */
function mirrorSample(sampleFn) {
  return (u) => {
    const src = sampleFn(u);
    const hipsPos = src.hipsPos ? [-src.hipsPos[0], src.hipsPos[1], src.hipsPos[2]] : undefined;
    const bones = {};
    for (const [name, rot] of Object.entries(src.bones ?? {})) {
      let mirroredName = name;
      if (name.startsWith('left')) mirroredName = `right${name.slice(4)}`;
      else if (name.startsWith('right')) mirroredName = `left${name.slice(5)}`;
      bones[mirroredName] = [rot[0], -rot[1], -rot[2]];
    }
    return { ...(hipsPos ? { hipsPos } : {}), bones };
  };
}

/** 自然站立基准姿势（双臂自然下垂微弯，取代僵硬 T-Pose） */
function standBase(overrides = {}) {
  return {
    hips: [0, 0, 0],
    spine: [2, 0, 0],
    chest: [1, 0, 0],
    neck: [0, 0, 0],
    head: [0, 0, 0],
    leftShoulder: [0, 0, -4],
    leftUpperArm: [6, -6, -68],
    leftLowerArm: [0, -14, -6],
    leftHand: [0, 0, 6],
    rightShoulder: [0, 0, 4],
    rightUpperArm: [6, 6, 68],
    rightLowerArm: [0, 14, 6],
    rightHand: [0, 0, -6],
    leftUpperLeg: [-2, 4, 2],
    leftLowerLeg: [4, 0, 0],
    leftFoot: [-2, 0, 0],
    rightUpperLeg: [-2, -4, -2],
    rightLowerLeg: [4, 0, 0],
    rightFoot: [-2, 0, 0],
    ...handCurl('left', 0.18),
    ...handCurl('right', 0.18),
    ...overrides,
  };
}

/** 坐姿基准姿势（hips 下沉至 0.56，大腿水平前伸，小腿垂落） */
function sitBase(overrides = {}) {
  return {
    hips: [-4, 0, 0],
    spine: [6, 0, 0],
    chest: [4, 0, 0],
    neck: [-3, 0, 0],
    head: [-2, 0, 0],
    leftShoulder: [0, 0, -4],
    leftUpperArm: [18, -12, -62],
    leftLowerArm: [0, -34, -8],
    leftHand: [6, 0, 4],
    rightShoulder: [0, 0, 4],
    rightUpperArm: [18, 12, 62],
    rightLowerArm: [0, 34, 8],
    rightHand: [6, 0, -4],
    leftUpperLeg: [-86, 6, 6],
    leftLowerLeg: [86, 0, 0],
    leftFoot: [8, 0, 0],
    rightUpperLeg: [-86, -6, -6],
    rightLowerLeg: [86, 0, 0],
    rightFoot: [8, 0, 0],
    ...handCurl('left', 0.22),
    ...handCurl('right', 0.22),
    ...overrides,
  };
}

function blendPose(a, b, t) {
  const out = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    out[key] = lerp3(a[key] ?? [0, 0, 0], b[key] ?? [0, 0, 0], t);
  }
  return out;
}

function makeRunCycle(facingYawDeg) {
  return (u) => {
    const stride = sin(u, 1);
    const bounce = Math.abs(cos(u, 1));
    return {
      hipsPos: [0, 0.94 + 0.065 * bounce, 0],
      bones: standBase({
        hips: [10, facingYawDeg, 4 * stride],
        spine: [6, -6 * stride, -3 * stride],
        chest: [4, -8 * stride, 0],
        head: [-8, -facingYawDeg * 0.14, -4 * stride],
        leftUpperArm: [8 + 38 * stride, -10 - 18 * stride, -56],
        leftLowerArm: [0, -56 - 16 * Math.max(0, stride), 0],
        rightUpperArm: [8 - 38 * stride, 10 - 18 * stride, 56],
        rightLowerArm: [0, 56 + 16 * Math.max(0, -stride), 0],
        leftUpperLeg: [-14 - 44 * stride, 0, 2],
        leftLowerLeg: [34 + 34 * Math.max(0, -stride) + 12 * Math.max(0, stride), 0, 0],
        leftFoot: [-14 + 18 * stride, 0, 0],
        rightUpperLeg: [-14 + 44 * stride, 0, -2],
        rightLowerLeg: [34 + 34 * Math.max(0, stride) + 12 * Math.max(0, -stride), 0, 0],
        rightFoot: [-14 - 18 * stride, 0, 0],
      }),
    };
  };
}

const ANIMATIONS = {
  idle: {
    duration: 2.8,
    steps: 28,
    sample: (u) => {
      const breath = sin(u, 1);
      const sway = sin(u, 1, 0.4);
      return {
        hipsPos: [0.008 * sway, 0.995 + 0.012 * breath, 0],
        bones: standBase({
          hips: [0, 2 * sway, 1.5 * sway],
          spine: [2 + 2.5 * breath, -1.5 * sway, -1 * sway],
          chest: [1 + 2 * breath, 0, 0],
          head: [-1.5 * breath, 2.5 * sway, 2 * sin(u, 1, 1.2)],
          leftUpperArm: [6 + 3 * breath, -6, -68 + 3 * breath],
          rightUpperArm: [6 + 3 * breath, 6, 68 - 3 * breath],
          leftLowerArm: [0, -14 - 4 * breath, -6],
          rightLowerArm: [0, 14 + 4 * breath, 6],
        }),
      };
    },
  },

  'running-right': {
    duration: 0.72,
    steps: 18,
    sample: makeRunCycle(74),
  },

  'running-left': {
    duration: 0.72,
    steps: 18,
    sample: makeRunCycle(-74),
  },

  running: {
    duration: 0.84,
    steps: 20,
    sample: makeRunCycle(12),
  },

  waving: {
    duration: 1.5,
    steps: 24,
    sample: (u) => {
      const lift = smoothstep(u / 0.22) * smoothstep((1 - u) / 0.24);
      const wave = sin(u, 3.2) * lift;
      return {
        hipsPos: [0, 1.0 + 0.015 * Math.abs(wave), 0],
        bones: standBase({
          spine: [2, -5 * lift, -4 * lift],
          chest: [0, -4 * lift, -3 * lift],
          head: [-4 * lift, 6 * lift, -8 * lift + 4 * wave],
          rightShoulder: [0, 0, 4 - 16 * lift],
          rightUpperArm: [-12 * lift, 12 * lift, lerp(68, -68, lift)],
          rightLowerArm: [0, lerp(14, 24, lift), lerp(6, -34 + 28 * wave, lift)],
          rightHand: [0, 0, 14 * wave],
          leftUpperArm: [8, -8, -62 - 6 * lift],
          leftLowerArm: [0, -28 * lift - 14, -8],
        }),
      };
    },
  },

  jumping: {
    duration: 1.05,
    steps: 24,
    sample: (u) => {
      let y = 1.0;
      let crouch = 0;
      let air = 0;
      if (u < 0.22) {
        crouch = Math.sin((u / 0.22) * Math.PI * 0.5);
        y = 1.0 - 0.16 * crouch;
      } else if (u < 0.78) {
        const a = (u - 0.22) / 0.56;
        air = Math.sin(a * Math.PI);
        y = 1.0 + 0.34 * air;
      } else {
        const l = (u - 0.78) / 0.22;
        crouch = Math.sin(l * Math.PI);
        y = 1.0 - 0.12 * crouch;
      }
      return {
        hipsPos: [0, y, 0],
        bones: standBase({
          spine: [12 * crouch - 8 * air, 0, 0],
          chest: [8 * crouch - 6 * air, 0, 0],
          head: [-6 * crouch - 6 * air, 0, 0],
          leftUpperArm: [18 * crouch - 16 * air, -12, -68 + 112 * air],
          leftLowerArm: [0, -26 - 24 * air, -6],
          rightUpperArm: [18 * crouch - 16 * air, 12, 68 - 112 * air],
          rightLowerArm: [0, 26 + 24 * air, 6],
          leftUpperLeg: [-44 * crouch - 38 * air, 4, 4 + 8 * air],
          leftLowerLeg: [78 * crouch + 72 * air, 0, 0],
          leftFoot: [-28 * crouch + 24 * air, 0, 0],
          rightUpperLeg: [-44 * crouch - 24 * air, -4, -4 - 8 * air],
          rightLowerLeg: [78 * crouch + 56 * air, 0, 0],
          rightFoot: [-28 * crouch + 24 * air, 0, 0],
        }),
      };
    },
  },

  waiting: {
    duration: 2.2,
    steps: 24,
    sample: (u) => {
      const sway = sin(u, 1);
      const bob = Math.abs(sin(u, 1));
      return {
        hipsPos: [0.02 * sway, 0.99 + 0.015 * bob, 0],
        bones: standBase({
          hips: [0, 5 * sway, 3 * sway],
          spine: [6, -3 * sway, -3 * sway],
          chest: [4, 0, 0],
          head: [-6, 5 * sway, 7 * sway],
          leftUpperArm: [24, -36, -46],
          leftLowerArm: [0, -76, -12],
          leftHand: [0, 0, 12],
          rightUpperArm: [24, 36, 46],
          rightLowerArm: [0, 76, 12],
          rightHand: [0, 0, -12],
          leftUpperLeg: [-4, 4, 3],
          rightUpperLeg: [-4, -4, -3],
        }),
      };
    },
  },

  review: {
    duration: 2.4,
    steps: 24,
    sample: (u) => {
      const think = sin(u, 1);
      return {
        hipsPos: [0, 0.995 + 0.008 * think, 0],
        bones: standBase({
          spine: [3, -6, 2],
          chest: [2, -4, 2],
          head: [4 + 3 * think, 10, 12 + 4 * think],
          rightShoulder: [0, 6, 4],
          rightUpperArm: [34, 42, 34],
          rightLowerArm: [0, 104, 18],
          rightHand: [-10, 0, -14],
          leftUpperArm: [22, -30, -52],
          leftLowerArm: [0, -68, -6],
        }),
      };
    },
  },

  failed: {
    duration: 1.5,
    steps: 24,
    sample: (u) => {
      const drop = smoothstep(u / 0.65);
      const slump = smoothstep((u - 0.5) / 0.5);
      const crouchPose = sitBase({
        hips: [16 * slump, 0, 0],
        spine: [24 + 14 * slump, 0, 0],
        chest: [18 + 12 * slump, 0, 0],
        neck: [14, 0, 0],
        head: [26 + 8 * slump, 0, 6 * slump],
        leftUpperArm: [32, -26, -54],
        leftLowerArm: [0, -64, -10],
        rightUpperArm: [32, 26, 54],
        rightLowerArm: [0, 64, 10],
        leftUpperLeg: [-104, 10, 8],
        leftLowerLeg: [122, 0, 0],
        rightUpperLeg: [-104, -10, -8],
        rightLowerLeg: [122, 0, 0],
      });
      return {
        hipsPos: [0, lerp(1.0, 0.44, drop), 0],
        bones: blendPose(standBase(), crouchPose, drop),
      };
    },
  },

  stretch: {
    duration: 2.4,
    steps: 28,
    sample: (u) => {
      const env = smoothstep(u / 0.24) * smoothstep((1 - u) / 0.26);
      const sway = sin(u, 1) * env;
      return {
        hipsPos: [0, 1.0 + 0.03 * env, 0],
        bones: standBase({
          spine: [-10 * env, 0, 6 * sway],
          chest: [-12 * env, 0, 6 * sway],
          head: [-14 * env, 0, 5 * sway],
          leftShoulder: [0, 0, 16 * env],
          leftUpperArm: [-8 * env, -10 * env, lerp(-68, 72, env)],
          leftLowerArm: [0, lerp(-14, -22, env), 14 * env],
          rightShoulder: [0, 0, -16 * env],
          rightUpperArm: [-8 * env, 10 * env, lerp(68, -72, env)],
          rightLowerArm: [0, lerp(14, 22, env), -14 * env],
        }),
      };
    },
  },

  'sit-enter': {
    duration: 0.48,
    steps: 16,
    sample: (u) => {
      const t = smoothstep(u);
      return {
        hipsPos: [0, lerp(1.0, 0.56, t), lerp(0, -0.04, t)],
        bones: blendPose(standBase(), sitBase(), t),
      };
    },
  },

  'sit-idle': {
    duration: 2.6,
    steps: 28,
    sample: (u) => {
      const kick = sin(u, 1);
      const breath = sin(u, 2);
      return {
        hipsPos: [0, 0.56 + 0.008 * breath, -0.04],
        bones: sitBase({
          spine: [6 + 2 * breath, 3 * kick, 2 * kick],
          chest: [4 + 2 * breath, 2 * kick, 0],
          head: [-3 + 3 * breath, 5 * kick, 5 * sin(u, 1, 0.7)],
          leftUpperArm: [18, -12, -62 + 3 * breath],
          rightUpperArm: [18, 12, 62 - 3 * breath],
          // 坐姿双脚交替俏皮晃动
          leftUpperLeg: [-86 - 4 * kick, 6, 6],
          leftLowerLeg: [82 - 22 * kick, 0, 0],
          leftFoot: [10 - 12 * kick, 0, 0],
          rightUpperLeg: [-86 + 4 * kick, -6, -6],
          rightLowerLeg: [82 + 22 * kick, 0, 0],
          rightFoot: [10 + 12 * kick, 0, 0],
        }),
      };
    },
  },

  'sit-doze': {
    duration: 3.6,
    steps: 36,
    sample: (u) => {
      // 坐姿打盹：缓慢点头下垂，末段突然惊醒抬头
      let nod = 0;
      let jolt = 0;
      if (u < 0.76) {
        const p = u / 0.76;
        nod = smoothstep(p) * (0.65 + 0.35 * Math.sin(p * Math.PI * 3));
      } else if (u < 0.88) {
        const p = (u - 0.76) / 0.12;
        nod = (1 - smoothstep(p)) * 0.8;
        jolt = Math.sin(p * Math.PI);
      } else {
        const p = (u - 0.88) / 0.12;
        nod = 0;
        jolt = (1 - p) * 0.15;
      }
      const breath = sin(u, 2);
      return {
        hipsPos: [0, 0.56 + 0.02 * jolt, -0.04],
        bones: sitBase({
          spine: [8 + 14 * nod - 8 * jolt, 0, 6 * nod],
          chest: [6 + 10 * nod - 6 * jolt, 0, 4 * nod],
          neck: [10 * nod - 6 * jolt, 0, 0],
          head: [28 * nod - 16 * jolt, 5 * nod, 12 * nod],
          leftUpperArm: [24 + 8 * nod - 16 * jolt, -16, -64 + 14 * jolt],
          rightUpperArm: [24 + 8 * nod - 16 * jolt, 16, 64 - 14 * jolt],
          leftLowerLeg: [92 - 6 * breath, 0, 0],
          rightLowerLeg: [92 + 6 * breath, 0, 0],
        }),
      };
    },
  },

  'sit-exit': {
    duration: 0.44,
    steps: 14,
    sample: (u) => {
      const t = smoothstep(u);
      return {
        hipsPos: [0, lerp(0.56, 1.0, t), lerp(-0.04, 0, t)],
        bones: blendPose(sitBase(), standBase(), t),
      };
    },
  },

  'sleep-curl': {
    duration: 3.2,
    steps: 28,
    sample: (u) => {
      const breath = sin(u, 1);
      return {
        hipsPos: [0, 0.48 + 0.012 * breath, -0.04],
        bones: sitBase({
          hips: [10, 6, 4],
          spine: [26 + 4 * breath, 0, 6],
          chest: [20 + 3 * breath, 0, 6],
          neck: [12, 0, 4],
          head: [24 + 3 * breath, -14, 22],
          leftUpperArm: [46, -24, -46],
          leftLowerArm: [0, -82, -14],
          rightUpperArm: [46, 24, 46],
          rightLowerArm: [0, 82, 14],
          leftUpperLeg: [-102, 14, 14],
          leftLowerLeg: [124, 0, 0],
          rightUpperLeg: [-102, -14, -14],
          rightLowerLeg: [124, 0, 0],
        }),
      };
    },
  },

  // 工位场景：角色坐在右侧椅子上，微向左前方（-X, +Z）朝向 3D 显示器与键盘
  'work-typing': {
    duration: 1.2,
    steps: 24,
    sample: (u) => {
      const tapL = sin(u, 3);
      const tapR = sin(u, 3, Math.PI);
      const sway = sin(u, 1);
      return {
        hipsPos: [0, 0.58, 0],
        bones: sitBase({
          hips: [-2, -16, 0],
          spine: [12, -8 + 2 * sway, 2 * sway],
          chest: [8, -6, 0],
          neck: [-6, -4, 0],
          head: [-4 + 3 * sin(u, 2), -6 + 4 * sway, 2 * sway],
          leftShoulder: [0, -10, -4],
          leftUpperArm: [28 + 4 * tapL, -54, -46],
          leftLowerArm: [0, -68 - 8 * tapL, -6],
          leftHand: [12 + 16 * Math.max(0, tapL), 0, 0],
          rightShoulder: [0, 10, 4],
          rightUpperArm: [28 + 4 * tapR, 54, 46],
          rightLowerArm: [0, 68 + 8 * tapR, 6],
          rightHand: [12 + 16 * Math.max(0, tapR), 0, 0],
          leftUpperLeg: [-88, 6, 4],
          leftLowerLeg: [88, 0, 0],
          rightUpperLeg: [-88, -6, -4],
          rightLowerLeg: [88, 0, 0],
        }),
      };
    },
  },

  'work-sprint': {
    duration: 0.72,
    steps: 18,
    sample: (u) => {
      const tapL = sin(u, 4);
      const tapR = sin(u, 4, Math.PI);
      const pulse = sin(u, 2);
      return {
        hipsPos: [0, 0.57, 0.03],
        bones: sitBase({
          hips: [4, -18, 0],
          spine: [20 + 3 * pulse, -8, 3 * pulse],
          chest: [14, -6, -2 * pulse],
          neck: [-10, -4, 0],
          head: [-8 + 4 * pulse, -8, 3 * pulse],
          leftShoulder: [0, -14, -2],
          leftUpperArm: [34 + 8 * tapL, -60, -40],
          leftLowerArm: [0, -74 - 14 * tapL, -8],
          leftHand: [16 + 22 * Math.max(0, tapL), 0, 0],
          rightShoulder: [0, 14, 2],
          rightUpperArm: [34 + 8 * tapR, 60, 40],
          rightLowerArm: [0, 74 + 14 * tapR, 8],
          rightHand: [16 + 22 * Math.max(0, tapR), 0, 0],
          leftUpperLeg: [-88, 6, 4],
          leftLowerLeg: [92, 0, 0],
          rightUpperLeg: [-88, -6, -4],
          rightLowerLeg: [92, 0, 0],
        }),
      };
    },
  },

  'work-think': {
    duration: 2.0,
    steps: 24,
    sample: (u) => {
      const breath = sin(u, 1);
      return {
        hipsPos: [0, 0.58, -0.02],
        bones: sitBase({
          hips: [-6, -14, 0],
          spine: [-4 + 2 * breath, -8, 2],
          chest: [-4, -6, 2],
          neck: [2, -6, 0],
          head: [-4 + 3 * breath, -12, 10 + 4 * breath],
          rightShoulder: [0, 8, 4],
          rightUpperArm: [36, 44, 34],
          rightLowerArm: [0, 106, 16],
          rightHand: [-8, 0, -12],
          leftUpperArm: [24, -36, -54],
          leftLowerArm: [0, -64, -6],
          leftUpperLeg: [-86, 6, 5],
          leftLowerLeg: [84 - 6 * breath, 0, 0],
          rightUpperLeg: [-86, -6, -5],
          rightLowerLeg: [88 + 6 * breath, 0, 0],
        }),
      };
    },
  },

  'work-confirm': {
    duration: 0.9,
    steps: 20,
    sample: (u) => {
      const strike = smoothstep(u / 0.22) * (1 - smoothstep((u - 0.22) / 0.2));
      const cheer = smoothstep((u - 0.26) / 0.24) * smoothstep((1 - u) / 0.25);
      return {
        hipsPos: [0, 0.58 + 0.03 * cheer, 0],
        bones: sitBase({
          hips: [-2, -12, 0],
          spine: [10 * strike - 8 * cheer, -6, 0],
          chest: [8 * strike - 8 * cheer, -4, 0],
          head: [10 * strike - 10 * cheer, -6 * (1 - cheer), 0],
          leftUpperArm: [24 - 28 * cheer, -44 * (1 - cheer), lerp(-48, 36, cheer)],
          leftLowerArm: [0, -64, 10 * cheer],
          rightUpperArm: [32 * strike - 20 * cheer + 18, 46 * (1 - cheer), lerp(48, -36, cheer)],
          rightLowerArm: [0, 64, -10 * cheer],
          leftUpperLeg: [-88, 6, 4],
          leftLowerLeg: [88 - 10 * cheer, 0, 0],
          rightUpperLeg: [-88, -6, -4],
          rightLowerLeg: [88 - 10 * cheer, 0, 0],
        }),
      };
    },
  },

  'drag-dangle': {
    duration: 0.65,
    steps: 18,
    sample: (u) => {
      const flail = sin(u, 1);
      const kick = sin(u, 2);
      return {
        hipsPos: [0, 0.96, 0],
        bones: standBase({
          hips: [-6, 4 * flail, 5 * flail],
          spine: [10, -4 * flail, -4 * flail],
          chest: [8, 0, 0],
          head: [12, 8 * flail, 8 * flail],
          leftShoulder: [0, 0, 12],
          leftUpperArm: [18, -22 - 14 * flail, -22 + 26 * flail],
          leftLowerArm: [0, -48 - 18 * flail, 10],
          rightShoulder: [0, 0, -12],
          rightUpperArm: [18, 22 - 14 * flail, 22 + 26 * flail],
          rightLowerArm: [0, 48 - 18 * flail, -10],
          leftUpperLeg: [-14 - 22 * kick, 6, 8],
          leftLowerLeg: [36 + 24 * Math.max(0, kick), 0, 0],
          leftFoot: [24, 0, 0],
          rightUpperLeg: [-14 + 22 * kick, -6, -8],
          rightLowerLeg: [36 + 24 * Math.max(0, -kick), 0, 0],
          rightFoot: [24, 0, 0],
        }),
      };
    },
  },
};

function edgeHideLeftSample(u) {
  const breath = sin(u, 1);
  // 末段偶发一次轻微紧张微颤，让露出边框的呆毛与小手更有活人感
  const twitch = u > 0.62 && u < 0.84 ? Math.sin(((u - 0.62) / 0.22) * Math.PI) : 0;
  const grip = 0.5 + 0.5 * sin(u, 2);
  return {
    hipsPos: [-0.04, 0.90 + 0.008 * breath, 0],
    bones: standBase({
      hips: [6, 36, -4],
      spine: [8 + 2 * breath, 8, -7 - 1.5 * breath],
      chest: [6 + 1.5 * breath, 6, -5],
      neck: [4, 4, -4],
      head: [6 + 1.2 * breath - 2 * twitch, 10 + 4 * twitch, -10 - 1.5 * breath - 3 * twitch],
      leftShoulder: [0, -10, 6],
      leftUpperArm: [18, -32, -24 + 2 * breath],
      leftLowerArm: [0, -64, 14],
      leftHand: [-12, 16, -24 + 4 * grip],
      rightShoulder: [0, 14, -2],
      rightUpperArm: [24, 44, 42],
      rightLowerArm: [0, 82, 10],
      rightHand: [-8, -14, 20],
      leftUpperLeg: [-24, 6, 4],
      leftLowerLeg: [42, 0, 0],
      leftFoot: [-16, 0, 0],
      rightUpperLeg: [-20, -4, -4],
      rightLowerLeg: [36, 0, 0],
      rightFoot: [-14, 0, 0],
      ...handCurl('left', 0.82 + 0.08 * grip, 0.25),
      ...handCurl('right', 0.72, 0.2),
    }),
  };
}

function edgePeekLeftSample(u) {
  const breath = sin(u, 1);
  // 非对称侦察节奏：慢探 -> 停顿观察 -> 歪头 -> 轻收
  const peer = smoothstep(u / 0.26) * smoothstep((1 - u) / 0.24);
  const scan = sin(u, 1, -0.35);
  const tilt = sin(u, 2, 0.5) * peer;
  return {
    hipsPos: [-0.07, 0.92 + 0.008 * breath, 0.02],
    bones: standBase({
      hips: [4, 30, -5],
      spine: [6, 10, -11 - 3 * peer],
      chest: [5, 8, -9 - 2.5 * peer],
      neck: [-2, 6, -4],
      head: [-4 + 2 * tilt, 14 + 9 * scan, -8 - 4 * tilt],
      leftShoulder: [0, -8, 4],
      leftUpperArm: [20, -34, -26 + 2 * breath],
      leftLowerArm: [0, -68, 12],
      leftHand: [-10, 14, -22],
      rightShoulder: [0, 10, 2],
      rightUpperArm: [18, 28, 52],
      rightLowerArm: [0, 68, 12],
      rightHand: [-4, 0, 10],
      leftUpperLeg: [-20, 6, 3],
      leftLowerLeg: [36, 0, 0],
      leftFoot: [-14, 0, 0],
      rightUpperLeg: [-18, -6, -3],
      rightLowerLeg: [32, 0, 0],
      rightFoot: [-12, 0, 0],
      ...handCurl('left', 0.78, 0.2),
      ...handCurl('right', 0.45, 0.15),
    }),
  };
}

function edgeRecoilLeftSample(u) {
  const jolt = Math.sin(Math.min(1, u / 0.35) * Math.PI);
  const tuck = smoothstep(u / 0.75);
  return {
    hipsPos: [lerp(-0.04, -0.11, tuck), 0.90 - 0.06 * jolt - 0.02 * tuck, -0.02 * tuck],
    bones: standBase({
      hips: [8 + 4 * jolt, lerp(28, 42, tuck), lerp(-6, -2, tuck)],
      spine: [10 + 4 * jolt, 12 * (1 - tuck), lerp(-12, -2, tuck)],
      chest: [8 + 4 * jolt, 8 * (1 - tuck), lerp(-9, -2, tuck)],
      neck: [6 * jolt, 4 * (1 - tuck), lerp(-4, 2, tuck)],
      head: [10 * jolt + 6 * tuck, 8 * (1 - tuck), lerp(-12, 4, tuck)],
      leftShoulder: [0, -8, 14 * jolt],
      leftUpperArm: [24, -36, -28 + 10 * jolt],
      leftLowerArm: [0, -76, 16],
      leftHand: [-14, 16, -26],
      rightShoulder: [0, 8, -14 * jolt],
      rightUpperArm: [34, 48, 36],
      rightLowerArm: [0, 96, 16],
      rightHand: [-10, -10, 18],
      leftUpperLeg: [-28 - 8 * jolt, 6, 4],
      leftLowerLeg: [50 + 10 * jolt, 0, 0],
      leftFoot: [-20, 0, 0],
      rightUpperLeg: [-24 - 6 * jolt, -6, -4],
      rightLowerLeg: [44 + 8 * jolt, 0, 0],
      rightFoot: [-18, 0, 0],
      ...handCurl('left', 0.92, 0.15),
      ...handCurl('right', 0.78, 0.15),
    }),
  };
}

function edgeCaughtLeftSample(u) {
  const env = smoothstep(u / 0.22) * smoothstep((1 - u) / 0.22);
  const wave = sin(u, 2.8) * env;
  return {
    hipsPos: [0.02 * env, 0.96 + 0.015 * Math.abs(wave), 0.02],
    bones: standBase({
      hips: [0, 22, -6],
      spine: [3, 8, -4 - 10 * env],
      chest: [2, 6, -3 - 6 * env],
      neck: [-2 * env, 4, -3 * env],
      head: [-5 * env, 10, -10 * env + 4 * wave],
      leftShoulder: [0, -4, 14 * env],
      leftUpperArm: [-8 * env, -18 * env, lerp(-36, 48, env)],
      leftLowerArm: [0, -24, lerp(-14, 34 + 26 * wave, env)],
      leftHand: [0, 0, -14 * wave],
      rightShoulder: [0, 10, 2],
      rightUpperArm: [24, 34, 44],
      rightLowerArm: [0, 74, 10],
      rightHand: [-8, -12, 18],
      leftUpperLeg: [-10, 6, 3],
      leftLowerLeg: [18, 0, 0],
      leftFoot: [-8, 0, 0],
      rightUpperLeg: [-12, -6, -3],
      rightLowerLeg: [20, 0, 0],
      rightFoot: [-8, 0, 0],
      ...handCurl('left', 0.14, 0.45),
      ...handCurl('right', 0.78, 0.2),
    }),
  };
}

const EDGE_ANIMATIONS = {
  'edge-hide-left': { duration: 2.6, steps: 26, sample: edgeHideLeftSample },
  'edge-hide-right': { duration: 2.6, steps: 26, sample: mirrorSample(edgeHideLeftSample) },
  'edge-peek-left': { duration: 2.8, steps: 28, sample: edgePeekLeftSample },
  'edge-peek-right': { duration: 2.8, steps: 28, sample: mirrorSample(edgePeekLeftSample) },
  'edge-recoil-left': { duration: 0.38, steps: 14, sample: edgeRecoilLeftSample },
  'edge-recoil-right': { duration: 0.38, steps: 14, sample: mirrorSample(edgeRecoilLeftSample) },
  'edge-caught-left': { duration: 1.1, steps: 22, sample: edgeCaughtLeftSample },
  'edge-caught-right': { duration: 1.1, steps: 22, sample: mirrorSample(edgeCaughtLeftSample) },
};

const ALL_ANIMATIONS = { ...ANIMATIONS, ...EDGE_ANIMATIONS };

await mkdir(OUT_DIR, { recursive: true });
let totalBytes = 0;
for (const [name, spec] of Object.entries(ALL_ANIMATIONS)) {
  const glb = buildVrmaGlb(name, spec.duration, spec.steps, spec.sample);
  await writeFile(join(OUT_DIR, `${name}.vrma`), glb);
  totalBytes += glb.byteLength;
}
console.log(
  `已生成 ${Object.keys(ALL_ANIMATIONS).length} 个标准 .vrma 动作到 ${OUT_DIR}（总计 ${(totalBytes / 1024).toFixed(1)} KiB）`,
);
