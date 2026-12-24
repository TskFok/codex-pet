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
  { name: 'leftHand', parent: 7, pos: [0.2, 0, 0] },
  { name: 'rightShoulder', parent: 2, pos: [-0.06, 0.13, 0] },
  { name: 'rightUpperArm', parent: 9, pos: [-0.08, 0, 0] },
  { name: 'rightLowerArm', parent: 10, pos: [-0.22, 0, 0] },
  { name: 'rightHand', parent: 11, pos: [-0.2, 0, 0] },
  { name: 'leftUpperLeg', parent: 0, pos: [0.1, -0.05, 0] },
  { name: 'leftLowerLeg', parent: 13, pos: [0, -0.44, 0] },
  { name: 'leftFoot', parent: 14, pos: [0, -0.44, 0] },
  { name: 'rightUpperLeg', parent: 0, pos: [-0.1, -0.05, 0] },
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

// 专属动作补入模型原生的上胸骨，肩颈保留原有的静止世界位置。
const DEEP_UPPER_CHEST_Y = 0.075;
const DEEP_SKELETON = [
  ...SKELETON.map((bone) =>
    bone.parent === 2
      ? {
          ...bone,
          parent: SKELETON.length,
          pos: [bone.pos[0], bone.pos[1] - DEEP_UPPER_CHEST_Y, bone.pos[2]],
        }
      : bone,
  ),
  { name: 'upperChest', parent: 2, pos: [0, DEEP_UPPER_CHEST_Y, 0] },
];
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
function buildVrmaGlb(name, durationSec, steps, sample, skeleton = SKELETON) {
  const times = new Float32Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    times[i] = (durationSec * i) / steps;
  }

  const samples = [];
  for (let i = 0; i <= steps; i++) {
    samples.push(sample(i / steps));
  }

  // 每个动画写入完整骨骼（含五指），防止 CrossFade 遗留旧手型或旧姿势
  const coreBones = skeleton.map((bone) => bone.name);
  const boneIndex = Object.fromEntries(coreBones.map((bone, index) => [bone, index]));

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
    target: { node: boneIndex.hips, path: 'translation' },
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
      target: { node: boneIndex[boneName], path: 'rotation' },
    });
  }

  // 构建 glTF 节点树
  const childrenMap = new Map();
  skeleton.forEach((bone, idx) => {
    if (bone.parent >= 0) {
      if (!childrenMap.has(bone.parent)) childrenMap.set(bone.parent, []);
      childrenMap.get(bone.parent).push(idx);
    }
  });

  const nodes = skeleton.map((bone, idx) => {
    const node = {
      name: bone.name,
      translation: bone.pos,
    };
    const children = childrenMap.get(idx);
    if (children && children.length > 0) node.children = children;
    return node;
  });

  const humanBones = {};
  skeleton.forEach((bone, idx) => {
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
  // XYZ 中前后俯仰最后作用于已下垂的手臂，负 rx 才会将肘带向 +Z。
  return {
    hips: [0, 0, 0],
    spine: [2, 0, 0],
    chest: [1, 0, 0],
    neck: [0, 0, 0],
    head: [0, 0, 0],
    leftShoulder: [0, 0, -4],
    leftUpperArm: [-6, -6, -60],
    leftLowerArm: [0, -14, -6],
    leftHand: [0, 0, 6],
    rightShoulder: [0, 0, 4],
    rightUpperArm: [-6, 6, 60],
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
    leftUpperArm: [-18, -12, -59],
    leftLowerArm: [0, -34, 8],
    leftHand: [6, 0, 4],
    rightShoulder: [0, 0, 4],
    rightUpperArm: [-18, 12, 59],
    rightLowerArm: [0, 34, -8],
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

const FAILED_CROUCH_Y = 0.5;

function failedCrouch(slump = 1, breath = 0, tremble = 0) {
  return sitBase({
    hips: [4 + slump, 0, 0],
    spine: [10 + 3 * slump - breath, 0, 0],
    chest: [8 + slump - breath, 0, tremble],
    neck: [2, 0, 0],
    head: [6 + 2 * slump - breath, 0, 8 * slump + tremble],
    leftShoulder: [0, 0, -6 + 2 * tremble],
    rightShoulder: [0, 0, 6 - tremble],
    leftUpperArm: [-32, -26, -54],
    leftLowerArm: [0, -64, -10],
    rightUpperArm: [-32, 26, 54],
    rightLowerArm: [0, 64, 10],
    leftUpperLeg: [-95, 10, 8],
    leftLowerLeg: [108, 0, 0],
    leftFoot: [-18, 0, 0],
    rightUpperLeg: [-95, -10, -8],
    rightLowerLeg: [108, 0, 0],
    rightFoot: [-18, 0, 0],
  });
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
        leftUpperArm: [-5 + 38 * stride, -10 - 18 * stride, -56],
        leftLowerArm: [0, -56 - 16 * Math.max(0, stride), 0],
        rightUpperArm: [-5 - 38 * stride, 10 - 18 * stride, 56],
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

const LEG_SEGMENT = 0.44;
const HIP_JOINT_DROP = 0.05;
const ANKLE_HEIGHT = 0.07;
/** 每条腿着地的时间占比；两腿错开半圈，因此前后各有一小段双脚着地。 */
const WALK_STANCE = 0.6;
const WALK_HALF_STEP = 0.32;

/** 脚踝在一圈步伐中的位置：着地时匀速后移，离地后抬起并摆回身前。 */
function walkAnkle(phase) {
  const p = phase - Math.floor(phase);
  if (p < WALK_STANCE) {
    const t = p / WALK_STANCE;
    // 着地末段脚跟先抬起。
    const heel = smoothstep((t - 0.62) / 0.38);
    return {
      z: lerp(WALK_HALF_STEP, -WALK_HALF_STEP, t),
      y: ANKLE_HEIGHT + 0.05 * heel,
      pitch: lerp(-12, 0, smoothstep(t / 0.18)) + 22 * heel,
    };
  }
  const t = (p - WALK_STANCE) / (1 - WALK_STANCE);
  return {
    z: lerp(-WALK_HALF_STEP, WALK_HALF_STEP, smoothstep(t)),
    y: ANKLE_HEIGHT + 0.05 * (1 - smoothstep(t)) + 0.1 * Math.sin(Math.PI * t),
    pitch: lerp(22, -12, smoothstep(t)),
  };
}

/** 由脚踝位置反解大腿、小腿与脚掌的俯仰角。lean 为髋部前倾角，由大腿抵消。 */
function walkLeg(phase, hipsY, lean) {
  const ankle = walkAnkle(phase);
  const down = hipsY - HIP_JOINT_DROP - ankle.y;
  const reach = Math.min(LEG_SEGMENT * 2 - 1e-4, Math.hypot(down, ankle.z));
  const half = Math.acos(reach / (LEG_SEGMENT * 2)) / DEG;
  // 负 rx 将大腿带向 +Z（身前），正 rx 使小腿向后弯。
  const upper = -Math.atan2(ankle.z, down) / DEG - half;
  const lower = half * 2;
  return { upper: upper - lean, lower, foot: ankle.pitch - upper - lower };
}

/** 走路循环：首尾与正中都是双腿交错并拢的瞬间，从站姿起步、停回站姿都不突兀。 */
function makeWalkCycle(facingYawDeg) {
  const lean = 3;
  return (u) => {
    const phase = u + WALK_STANCE / 2;
    // 左腿在前时 stride 为正，手臂与之反向摆动。
    const stride = Math.cos((phase - 0.04) * 2 * Math.PI);
    const rise = Math.cos(u * 4 * Math.PI);
    const hipsY = 0.948 + 0.016 * rise;
    const left = walkLeg(phase, hipsY, lean);
    const right = walkLeg(phase + 0.5, hipsY, lean);
    return {
      hipsPos: [0, hipsY, 0],
      bones: standBase({
        hips: [lean, facingYawDeg, 0],
        spine: [2, 5 * stride, -1.5 * stride],
        chest: [1, 5 * stride, 0],
        head: [-4 + 1.2 * rise, -facingYawDeg * 0.2 - 6 * stride, 1.5 * stride],
        leftUpperArm: [-4 + 22 * stride, -8 - 8 * stride, -60],
        leftLowerArm: [0, -24 + 8 * stride, -4],
        rightUpperArm: [-4 - 22 * stride, 8 - 8 * stride, 60],
        rightLowerArm: [0, 24 + 8 * stride, 4],
        leftUpperLeg: [left.upper, 0, 2],
        leftLowerLeg: [left.lower, 0, 0],
        leftFoot: [left.foot, 0, 0],
        rightUpperLeg: [right.upper, 0, -2],
        rightLowerLeg: [right.lower, 0, 0],
        rightFoot: [right.foot, 0, 0],
      }),
    };
  };
}

/**
 * 深海全息工位专用坐姿基准（无靠背高脚凳，hipsPos.y = 0.62，双脚自然悬空可俏皮轻晃）。
 * 躯干微向左前方（-X, +Z）偏转，保持约 80% 正脸朝向用户，同时触发 Q 版裙摆防穿模形态键。
 */
function workSitBase(overrides = {}) {
  return sitBase({
    hips: [-2, -4, 0],
    spine: [6, -3, 0],
    chest: [4, -3, 0],
    neck: [-3, -4, 0],
    head: [-2, -7, 1],
    leftShoulder: [0, -6, -2],
    leftUpperArm: [-16, -50, -34],
    leftLowerArm: [0, -44, 14],
    leftHand: [10, 0, 6],
    rightShoulder: [0, 6, 2],
    rightUpperArm: [-16, 50, 34],
    rightLowerArm: [0, 44, -14],
    rightHand: [10, 0, -6],
    leftUpperLeg: [-84, 5, 5],
    leftLowerLeg: [76, 0, 0],
    leftFoot: [12, 0, 0],
    rightUpperLeg: [-84, -5, -5],
    rightLowerLeg: [76, 0, 0],
    rightFoot: [12, 0, 0],
    ...overrides,
  });
}

/**
 * 敲击全息键带时的独立五指交替点按姿态。
 * phaseA / phaseB ∈ [-1, 1] 控制食指/无名指与中指/小指的交替起伏。
 */
function typingFingers(side, phaseA, phaseB) {
  const s = side === 'left' ? -1 : 1;
  const tapA = Math.max(0, phaseA);
  const tapB = Math.max(0, phaseB);
  const idx = 0.24 + 0.34 * tapA;
  const mid = 0.24 + 0.36 * tapB;
  const rng = 0.26 + 0.3 * tapA;
  const lit = 0.3 + 0.22 * tapB;
  return {
    [`${side}ThumbMetacarpal`]: [0, -s * 10, s * 6],
    [`${side}ThumbProximal`]: [0, -s * 12, s * 10],
    [`${side}ThumbDistal`]: [0, -s * 8, s * 8],
    [`${side}IndexProximal`]: [0, -s * 3, s * (46 * idx)],
    [`${side}IndexIntermediate`]: [0, 0, s * (58 * idx)],
    [`${side}IndexDistal`]: [0, 0, s * (34 * idx)],
    [`${side}MiddleProximal`]: [0, 0, s * (46 * mid)],
    [`${side}MiddleIntermediate`]: [0, 0, s * (58 * mid)],
    [`${side}MiddleDistal`]: [0, 0, s * (34 * mid)],
    [`${side}RingProximal`]: [0, s * 2, s * (46 * rng)],
    [`${side}RingIntermediate`]: [0, 0, s * (58 * rng)],
    [`${side}RingDistal`]: [0, 0, s * (34 * rng)],
    [`${side}LittleProximal`]: [0, s * 5, s * (46 * lit)],
    [`${side}LittleIntermediate`]: [0, 0, s * (56 * lit)],
    [`${side}LittleDistal`]: [0, 0, s * (32 * lit)],
  };
}

/**
 * 轻点全息思维节点手势：食指自然舒展微指，其余三指轻收。
 */
function pointerGesture(side, press = 0) {
  const s = side === 'left' ? -1 : 1;
  return {
    ...handCurl(side, 0.52, 0.1),
    [`${side}IndexProximal`]: [0, -s * 2, s * (6 + 18 * press)],
    [`${side}IndexIntermediate`]: [0, 0, s * (8 + 14 * press)],
    [`${side}IndexDistal`]: [0, 0, s * (6 + 10 * press)],
  };
}

const PERFORMANCE_STAND = { hipsPos: [0, 1, 0], bones: standBase() };

/** 左侧姿态作为基准，右侧手臂和手腕沿身体中线镜像。 */
function posedArm(side, upper, lower, wrist, curl = 0.15, spread = 0.4) {
  const sign = side === 'left' ? 1 : -1;
  const mirror = ([x, y, z]) => [x, y * sign, z * sign];
  return {
    [`${side}UpperArm`]: mirror(upper),
    [`${side}LowerArm`]: mirror(lower),
    [`${side}Hand`]: mirror(wrist),
    ...handCurl(side, curl, spread),
  };
}

function standingPose(strength, hipsPos, bones) {
  return {
    hipsPos: lerp3(PERFORMANCE_STAND.hipsPos, hipsPos, strength),
    bones: blendPose(PERFORMANCE_STAND.bones, standBase(bones), strength),
  };
}

/** 在表演的定势之间缓入缓出，整段动作从同一站姿出入。 */
function standingPoseSequence(poses) {
  const frames = [
    [0, PERFORMANCE_STAND],
    ...poses.map(([at, hipsPos, pose]) => [at, { hipsPos, bones: standBase(pose) }]),
    [1, PERFORMANCE_STAND],
  ];
  return (u) => {
    const next = frames.findIndex(([at]) => at > u);
    if (next === -1) return PERFORMANCE_STAND;
    const [start, a] = frames[next - 1];
    const [end, b] = frames[next];
    const mix = smoothstep((u - start) / (end - start));
    return { hipsPos: lerp3(a.hipsPos, b.hipsPos, mix), bones: blendPose(a.bones, b.bones, mix) };
  };
}

function deepDanceSample(u) {
  const strength = smoothstep(u / 0.12) * smoothstep((1 - u) / 0.14);
  const beat = sin(u, 4, -0.3);
  const knee = sin(u, 4, -0.9) ** 2;
  const leftTap = Math.max(0, beat) ** 2;
  const rightTap = Math.max(0, -beat) ** 2;
  const cheer = smoothstep((u - 0.43) / 0.12) * smoothstep((0.81 - u) / 0.13);
  const wink = smoothstep((u - 0.76) / 0.1);
  const waveArm = (side, wave) => {
    // 欢呼时用展开的肘部托起外侧弧线，手腕随拍子摆动。
    const lift = lerp(-28 + 22 * wave, -8 + 5 * knee, cheer);
    return posedArm(
      side,
      [-7, -22 + 6 * wave, lift],
      [6, lerp(-24, -7, cheer), lerp(14, 31, cheer) + 7 * wave],
      [-13, 6, 13 * wave],
      0.1,
      0.8,
    );
  };
  return standingPose(strength, [0.037 * beat, 0.998 - 0.024 * knee, 0], {
    hips: [2, 9 * beat, -6 * beat],
    spine: [3 + 3 * knee, -4 * beat, 8 * beat],
    chest: [1, -6 * beat, 2 * beat],
    upperChest: [-6 * cheer, 0, 3 * beat],
    head: [-3 - 4 * cheer, 1 * beat, -4 * beat + 9 * wink],
    ...waveArm('left', beat),
    ...waveArm('right', lerp(-beat, 0.82, wink)),
    leftUpperLeg: [-5 - 14 * knee - 10 * leftTap, 7, 6],
    leftLowerLeg: [8 + 23 * knee + 16 * leftTap, 0, 0],
    leftFoot: [-3 - 8 * knee + 9 * leftTap, 2, 0],
    rightUpperLeg: [-5 - 14 * knee - 10 * rightTap, -7, -6],
    rightLowerLeg: [8 + 23 * knee + 16 * rightTap, 0, 0],
    rightFoot: [-3 - 8 * knee + 9 * rightTap, -2, 0],
  });
}

const deepBubbleCupArm = (side) =>
  posedArm(side, [-16, -7, -59], [62, 32, 65], [-24, -13, 11], 0.32, 0.22);
const deepBubbleCup = {
  ...deepBubbleCupArm('left'),
  ...deepBubbleCupArm('right'),
  leftShoulder: [0, -3, 1],
  rightShoulder: [0, 3, -1],
};

const deepBubbleBlowSample = standingPoseSequence([
  // 吸气微蹲，双手在下巴前下方轻捧，手肘分开。
  [
    0.18,
    [0, 0.957, 0.014],
    {
      ...deepBubbleCup,
      spine: [9, 0, 0],
      chest: [4, 0, 0],
      head: [7, 0, 0],
      leftUpperLeg: [-19, 6, 4],
      rightUpperLeg: [-19, -6, -4],
      leftLowerLeg: [32, 0, 0],
      rightLowerLeg: [32, 0, 0],
      leftFoot: [-11, 0, 0],
      rightFoot: [-11, 0, 0],
    },
  ],
  [
    0.32,
    [0, 0.981, 0.021],
    {
      ...deepBubbleCup,
      chest: [9, 0, 0],
      head: [-7, -2, 3],
    },
  ],
  [
    0.43,
    [0.006, 0.969, 0.028],
    {
      ...deepBubbleCup,
      chest: [7, 2, 1],
      head: [-9, 3, -4],
    },
  ],
  // 泡泡升起时在身前松手，右肘从外侧带起点戳。
  [
    0.55,
    [0.013, 1.002, 0.016],
    {
      ...posedArm('left', [-15, -17, -50], [54, 29, 62], [-18, 6, 10], 0.22),
      ...posedArm('right', [-28, -24, -59], [53, 27, 59], [-20, 3, 7], 0.22),
      leftShoulder: [0, -7, -3],
      rightShoulder: [0, 3, 4],
      spine: [1, -4, 0],
      head: [-13, 4, -3],
    },
  ],
  [
    0.66,
    [0, 0.962, 0.018],
    {
      ...posedArm('left', [-9, -37, 12], [-1, -19, 18], [4, 0, 10]),
      ...posedArm('right', [-14, -32, -8], [14, -23, 29], [-12, 0, 5]),
      leftShoulder: [0, -8, -4],
      rightShoulder: [0, 8, 4],
      head: [-21, -8, 4],
      leftUpperLeg: [-18, 6, 5],
      rightUpperLeg: [-17, -5, -4],
      leftLowerLeg: [29, 0, 0],
      rightLowerLeg: [26, 0, 0],
      leftFoot: [-9, 0, 0],
      rightFoot: [-7, 0, 0],
    },
  ],
  // 指尖在泡泡上升的方向轻点，双脚顺势离地。
  [
    0.76,
    [-0.018, 1.103, 0.021],
    {
      ...posedArm('left', [-16, -42, 8], [13, -37, 7], [-12, 0, 10], 0.08, 0.63),
      ...posedArm('right', [2, -23, 16], [7, 2, 22], [-7, 0, 4]),
      ...pointerGesture('right'),
      spine: [0, -7, -4],
      head: [-11, -6, 0],
      leftUpperLeg: [-10, 6, 8],
      leftLowerLeg: [22, 0, 0],
      leftFoot: [12, 0, 0],
      rightUpperLeg: [-5, -6, -6],
      rightLowerLeg: [15, 0, 0],
      rightFoot: [9, 0, 0],
    },
  ],
  // 落地时右手沿外侧回落，左肘延迟收近。
  [
    0.88,
    [-0.008, 0.972, 0.007],
    {
      ...posedArm('left', [-11, -21, -67], [6, -30, 11], [3, 2, 7]),
      ...posedArm('right', [-5, -21, -14], [8, -17, 24], [-16, 1, 6], 0.08, 0.68),
      chest: [6, 0, 0],
      head: [-4, -3, 3],
      leftUpperLeg: [-12, 6, 4],
      rightUpperLeg: [-12, -6, -4],
      leftLowerLeg: [22, 0, 0],
      rightLowerLeg: [22, 0, 0],
    },
  ],
]);

const deepThinkSupport = posedArm('left', [-22, -21, -42], [12, -24, 19], [-8, 9, 12], 0.27, 0.12);
const deepThinkChin = {
  ...posedArm('right', [4, -18, -53], [51, 2, 69], [-18, -7, 34]),
  ...pointerGesture('right', 0.6),
};
const deepThinkWaist = posedArm('left', [0, -24, -38], [34, 14, 51], [15, 6, -16], 0.24, 0.35);

const deepThinkEurekaSample = standingPoseSequence([
  // 左手在身体外侧做托势，右手抬到下巴前外侧。
  [
    0.12,
    [0.011, 0.983, 0],
    {
      ...posedArm('left', [4, -2, -64], [7, -24, 12], [0, 4, 13]),
      ...posedArm('right', [-6, -25, -68], [40, -4, 55], [-4, 12, 13], 0.24),
      spine: [4, -4, 2],
      head: [8, 6, -6],
    },
  ],
  [
    0.24,
    [0.021, 0.98, 0.005],
    {
      ...deepThinkSupport,
      ...deepThinkChin,
      hips: [0, 4, -4],
      spine: [3, -5, 3],
      head: [8, 10, -18],
    },
  ],
  [
    0.42,
    [0.016, 0.979, 0.011],
    {
      ...deepThinkSupport,
      ...deepThinkChin,
      hips: [1, 3, -3],
      spine: [7, -3, 2],
      head: [10, 1, -14],
      ...pointerGesture('right', 0.82),
    },
  ],
  [
    0.5,
    [0.004, 0.963, 0],
    {
      ...posedArm('left', [-4, -30, -16], [5, -33, 6], [3, 2, 8]),
      ...posedArm('right', [-21, -8, -24], [21, -25, 42], [7, 1, 12]),
      head: [-1, -7, -5],
      leftUpperLeg: [-18, 5, 4],
      rightUpperLeg: [-21, -6, -5],
      leftLowerLeg: [32, 0, 0],
      rightLowerLeg: [36, 0, 0],
    },
  ],
  // 右手食指在跳跃最高处指向灵感，左手向外配重。
  [
    0.58,
    [-0.015, 1.121, 0],
    {
      ...posedArm('left', [-26, -46, -24], [8, -18, 15], [0, 4, 13], 0.08, 0.66),
      ...posedArm('right', [-3, 1, -9], [28, -14, 45], [3, 2, -3]),
      ...pointerGesture('right'),
      rightShoulder: [0, 3, 4],
      hips: [-3, -3, 5],
      spine: [0, 1, -4],
      head: [-15, -12, 4],
      leftUpperLeg: [-15, 5, 8],
      leftLowerLeg: [28, 0, 0],
      leftFoot: [17, 0, 0],
      rightUpperLeg: [-9, -5, -5],
      rightLowerLeg: [18, 0, 0],
      rightFoot: [12, 0, 0],
    },
  ],
  [
    0.7,
    [-0.009, 0.963, 0],
    {
      ...deepThinkWaist,
      ...posedArm('right', [-2, -24, -3], [9, -9, 30], [3, 4, 9]),
      ...pointerGesture('right', 0.12),
      rightShoulder: [0, 9, 4],
      chest: [5, -6, -3],
      head: [-2, -2, 12],
      leftUpperLeg: [-14, 5, 5],
      rightUpperLeg: [-14, -5, -5],
      leftLowerLeg: [24, 0, 0],
      rightLowerLeg: [24, 0, 0],
    },
  ],
  [
    0.84,
    [0.021, 1.007, 0],
    {
      ...deepThinkWaist,
      ...posedArm('right', [-13, -21, -41], [8, -25, 15], [2, 0, 14], 0.26),
      hips: [0, 11, -6],
      spine: [1, -5, 5],
      chest: [-4, 1, 0],
      head: [-6, 7, -11],
    },
  ],
]);

const deepCurtsySkirt = {
  ...posedArm('left', [-7, -15, -41], [12, -16, 13], [10, 13, -8], 0.43, 0.12),
  ...posedArm('right', [-7, -15, -41], [12, -16, 13], [10, 13, -8], 0.43, 0.12),
};
const deepCurtsySalute = posedArm('right', [-9, -14, -8], [20, 20, 52], [-16, 7, 4], 0.1, 0.34);

const deepMaidCurtsySample = standingPoseSequence([
  [
    0.16,
    [0.014, 1, 0],
    {
      ...deepCurtsySkirt,
      hips: [0, -4, -3],
      head: [-4, 3, 5],
      rightUpperLeg: [6, -9, -7],
      rightLowerLeg: [13, 0, 0],
      rightFoot: [11, 0, 0],
    },
  ],
  // 手背沿宽裙摆外沿，重心留在前脚，另一脚点在身后。
  [
    0.33,
    [0.024, 0.924, 0.01],
    {
      ...deepCurtsySkirt,
      hips: [-3, -8, -5],
      spine: [12, 6, 4],
      chest: [7, 0, 0],
      head: [11, -3, 7],
      leftUpperLeg: [-26, 4, 5],
      leftLowerLeg: [43, 0, 0],
      leftFoot: [-15, 0, 0],
      rightUpperLeg: [4, -8, -8],
      rightLowerLeg: [48, 0, 0],
      rightFoot: [-6, 0, 0],
    },
  ],
  [
    0.44,
    [0.026, 0.929, 0.011],
    {
      ...deepCurtsySkirt,
      hips: [-2, -6, -4],
      spine: [10, 5, 4],
      chest: [6, 0, 0],
      head: [6, -2, 6],
      leftUpperLeg: [-25, 5, 5],
      leftLowerLeg: [41, 0, 0],
      leftFoot: [-14, 0, 0],
      rightUpperLeg: [2, -8, -7],
      rightLowerLeg: [46, 0, 0],
      rightFoot: [-4, 0, 0],
    },
  ],
  [
    0.58,
    [0.007, 1.012, -0.012],
    {
      ...posedArm('left', [-16, -30, -43], [8, -19, 14], [3, 6, 4]),
      ...posedArm('right', [-9, -13, -23], [10, -13, 31], [-12, 8, 5]),
      hips: [0, 15, 2],
      spine: [2, 4, -3],
      chest: [1, 1, 0],
      head: [-5, -12, -4],
      leftUpperLeg: [-5, 8, 7],
      rightUpperLeg: [-10, -13, -4],
      leftFoot: [10, 10, 0],
      rightFoot: [4, 9, 0],
    },
  ],
  [
    0.74,
    [-0.008, 1.004, 0],
    {
      ...deepCurtsySalute,
      hips: [0, 10, 2],
      spine: [1, -4, -2],
      head: [-4, -6, 11],
    },
  ],
  [
    0.84,
    [-0.007, 1.001, 0],
    {
      ...posedArm('right', [2, -13, 5], [14, 5, 49], [-12, 4, 13], 0.18, 0.3),
      spine: [3, -3, 0],
      head: [3, -7, 13],
    },
  ],
]);

function deepTailBoogieSample(u) {
  const strength = smoothstep(u / 0.14) * smoothstep((1 - u) / 0.16);
  const current = sin(u, 2.75, -0.65);
  const counter = sin(u, 2.75, 0.3);
  const bob = sin(u, 5.5, -0.6);
  // 双臂交替拨水，随后一同向外舒展，把剪影让给鲸尾。
  const glide = smoothstep((u - 0.57) / 0.15) * smoothstep((0.91 - u) / 0.13);
  const paddle = (side, stroke, recover) =>
    posedArm(
      side,
      [-11 - 5 * stroke, -14 - 3 * recover, -30 + 11 * stroke + 2 * glide],
      [9, -24 + 10 * stroke + 9 * glide, 12 + 10 * recover],
      [10, -9 - 14 * stroke, -12 + 17 * recover],
      0.12 + 0.06 * recover,
      0.52,
    );
  return standingPose(strength, [0.045 * current, 0.986 + 0.021 * bob, 0.009 * counter], {
    hips: [1, 13 * current, -7 * current],
    spine: [4, -7 * counter, 7 * counter],
    chest: [2, -7 * counter, 4 * counter],
    upperChest: [-5 * glide, -3 * current, 3 * current],
    head: [-3 - 3 * bob, 7 * current, -7 * counter],
    leftShoulder: [0, -7, -3],
    rightShoulder: [0, 8, 6],
    ...paddle('left', current, counter),
    ...paddle('right', -current, -counter),
    leftUpperLeg: [-9 + 7 * bob, 5, 6 - 3 * current],
    leftLowerLeg: [15 - 11 * bob, 0, 0],
    leftFoot: [-5 + 4 * bob, 0, -3 * current],
    rightUpperLeg: [-9 + 7 * bob, -5, -6 - 3 * current],
    rightLowerLeg: [15 - 11 * bob, 0, 0],
    rightFoot: [-5 + 4 * bob, 0, -3 * current],
  });
}

const DEEP_ANIMATIONS = {
  'deep-dance': { duration: 4.8, steps: 144, sample: deepDanceSample },
  'deep-bubble-blow': { duration: 4.2, steps: 126, sample: deepBubbleBlowSample },
  'deep-think-eureka': { duration: 4.6, steps: 138, sample: deepThinkEurekaSample },
  'deep-maid-curtsy': { duration: 3.8, steps: 114, sample: deepMaidCurtsySample },
  'deep-tail-boogie': { duration: 4.0, steps: 120, sample: deepTailBoogieSample },
};

function mioZephyrDanceSample(u) {
  const strength = smoothstep(u / 0.11) * smoothstep((1 - u) / 0.13);
  const beat = sin(u, 2, -0.4);
  const downbeat = sin(u, 4, -0.4) ** 2;
  const tapL = Math.max(0, beat) ** 2;
  const tapR = Math.max(0, -beat) ** 2;
  const cheer = smoothstep((u - 0.47) / 0.12) * smoothstep((0.84 - u) / 0.14);
  const leap = Math.sin(Math.PI * Math.max(0, Math.min(1, (u - 0.57) / 0.13))) ** 2;
  const wink = smoothstep((u - 0.78) / 0.09);
  const sweep = (side, wave) =>
    posedArm(
      side,
      [-12, -19 - 9 * wave, lerp(-40 + 18 * wave, -7 + 5 * wave, cheer)],
      [5, -17 + 8 * wave, lerp(16 + 10 * wave, 22, cheer)],
      [-9, 12 * wave, -13 * wave],
      0.23,
      0.6,
    );
  return standingPose(strength, [0.041 * beat, 0.993 - 0.013 * downbeat + 0.057 * leap, 0], {
    hips: [1, 7 * beat, -3 * beat],
    spine: [2, -6 * beat, 7 * beat],
    chest: [1, -3 * beat, 1.5 * beat],
    upperChest: [-6 * cheer, 4 * beat, 1.2 * beat],
    head: [-7 * cheer, 4 * beat, -3 * beat + 9 * wink],
    ...sweep('left', lerp(beat, -0.7, wink)),
    ...sweep('right', lerp(-beat, 0.35, wink)),
    leftUpperLeg: [-2 - 5 * tapL, 4, 2 + 2 * tapL],
    leftLowerLeg: [4 + 17 * tapL + 8 * leap, 0, 0],
    leftFoot: [-2 + 9 * tapL + 8 * leap, 0, 0],
    rightUpperLeg: [-2 - 5 * tapR, -4, -2 - 2 * tapR],
    rightLowerLeg: [4 + 17 * tapR + 8 * leap, 0, 0],
    rightFoot: [-2 + 9 * tapR + 8 * leap, 0, 0],
  });
}

// 吹笛手型：拇指托住笛底，其余四指自然拱起覆按音孔并随旋律轻抬。
function mioFluteHands(u, playing) {
  const tap = (offset) => playing * Math.max(0, Math.sin(u * TAU * 3 + offset));
  const curl = (side, base, lift) => {
    const s = side === 'left' ? -1 : 1;
    const p = Math.max(12, base - 9 * lift);
    const m = Math.max(16, base * 1.25 - 11 * lift);
    const d = Math.max(10, base * 0.65 - 6 * lift);
    return [
      [0, 0, s * p],
      [0, 0, s * m],
      [0, 0, s * d],
    ];
  };
  const [liP, liM, liD] = curl('left', 34, tap(0.2));
  const [lmP, lmM, lmD] = curl('left', 38, tap(1.8));
  const [lrP, lrM, lrD] = curl('left', 42, tap(3.4));
  const [llP, llM, llD] = curl('left', 40, 0);
  const [riP, riM, riD] = curl('right', 38, tap(1.0));
  const [rmP, rmM, rmD] = curl('right', 42, tap(2.6));
  const [rrP, rrM, rrD] = curl('right', 46, tap(4.2));
  const [rlP, rlM, rlD] = curl('right', 44, 0);
  return {
    leftThumbMetacarpal: [18, 22, -14],
    leftThumbProximal: [10, 14, -14],
    leftThumbDistal: [0, 6, -12],
    leftIndexProximal: liP,
    leftIndexIntermediate: liM,
    leftIndexDistal: liD,
    leftMiddleProximal: lmP,
    leftMiddleIntermediate: lmM,
    leftMiddleDistal: lmD,
    leftRingProximal: lrP,
    leftRingIntermediate: lrM,
    leftRingDistal: lrD,
    leftLittleProximal: llP,
    leftLittleIntermediate: llM,
    leftLittleDistal: llD,
    rightThumbMetacarpal: [20, -24, 14],
    rightThumbProximal: [10, -14, 16],
    rightThumbDistal: [0, -6, 12],
    rightIndexProximal: riP,
    rightIndexIntermediate: riM,
    rightIndexDistal: riD,
    rightMiddleProximal: rmP,
    rightMiddleIntermediate: rmM,
    rightMiddleDistal: rmD,
    rightRingProximal: rrP,
    rightRingIntermediate: rrM,
    rightRingDistal: rrD,
    rightLittleProximal: rlP,
    rightLittleIntermediate: rlM,
    rightLittleDistal: rlD,
  };
}

// 左腕在唇线下方靠近吹口，右腕略低，前臂滚转让手指沿笛身斜向外侧覆按。
function mioFluteSerenadeSample(u) {
  if (u === 0 || u === 1) return PERFORMANCE_STAND;
  const lift = smoothstep((u - 0.04) / 0.2) * smoothstep((0.95 - u) / 0.24);
  const playing = smoothstep((u - 0.18) / 0.07) * smoothstep((0.8 - u) / 0.12);
  const sway = sin(u, 3, -0.5) * lift;
  const farewell = smoothstep((u - 0.65) / 0.16) * smoothstep((1 - u) / 0.12);
  const settle = smoothstep(u / 0.14) * smoothstep((1 - u) / 0.14);
  return standingPose(settle, [-0.012 * lift + 0.008 * sway, 0.997, 0.008 * lift], {
    ...blendPose(
      standBase(),
      standBase({
        leftShoulder: [-17.8, -48.7, 24.3],
        leftUpperArm: [-32.9, 15.5, -48.8],
        leftLowerArm: lerp3([89.2, -6.5, 90.4], [100.2, -5.9, 85.9], playing),
        leftHand: lerp3([-0.8, -10.1, -9.5], [0.6, -10.5, -12.1], playing),
        rightShoulder: [7.7, 49.1, -27.3],
        rightUpperArm: [-38.7, -6.8, 31],
        rightLowerArm: lerp3([-104.2, -29.2, 83.2], [-114.5, -54, 63.4], playing),
        rightHand: lerp3([-25.4, 49.9, 51.7], [-48.4, 37.1, 55.7], playing),
        ...mioFluteHands(u, playing),
      }),
      lift,
    ),
    hips: [0, -2 * lift, 0.9 * sway],
    spine: [2 + 2 * lift, -2 * lift, -1.4 * sway],
    chest: [1, -1 * lift, -1.3 * sway],
    upperChest: [2 * lift, -1 * lift, -1.1 * sway],
    neck: [-2 * lift, -7 * lift, 2 * lift],
    head: [4 * lift - 17 * farewell, -7 * lift, 4 * lift + 2 * sway],
    leftUpperLeg: [-2 - 4 * lift, 4, 2],
    leftLowerLeg: [4 + 3 * lift, 0, 0],
    rightUpperLeg: [-2 + 3 * lift, -4, -2],
    rightFoot: [-2 - 3 * lift, 0, 0],
  });
}

const mioRingFlourishSample = standingPoseSequence([
  // 压低重心，两环从身侧打开，踏向左侧后迅速反向闪避。
  [
    0.17,
    [0.028, 0.965, 0.015],
    {
      hips: [4, 11, -4],
      spine: [7, -5, 6],
      head: [2, 15, -5],
      ...posedArm('left', [-8, -15, -46], [2, -24, 42], [5, -12, 14], 0.38),
      ...posedArm('right', [4, 14, -35], [7, -16, 17], [-12, 18, -12], 0.38),
      leftUpperLeg: [-4, 6, 2],
      leftLowerLeg: [19, 0, 0],
      leftFoot: [-12, 0, 0],
      rightUpperLeg: [-3, -6, -2],
      rightLowerLeg: [15, 0, 0],
      rightFoot: [-8, 0, 0],
    },
  ],
  [
    0.33,
    [-0.103, 0.968, 0.019],
    {
      hips: [2, -11, 7],
      spine: [6, -6, 6],
      upperChest: [0, -4, -4],
      head: [-6, 9, -8],
      ...posedArm('left', [-15, -23, -17], [5, -13, 28], [-6, 18, 14], 0.38),
      ...posedArm('right', [4, 25, -23], [3, -24, -7], [12, -17, -18], 0.38),
      leftUpperLeg: [-3, 8, 2],
      leftLowerLeg: [14, 0, 0],
      leftFoot: [-9, 0, 5],
      rightUpperLeg: [-3, -8, -2],
      rightLowerLeg: [19, 0, 0],
      rightFoot: [-12, 0, -3],
    },
  ],
  [
    0.49,
    [-0.064, 1.043, 0.035],
    {
      hips: [0, 19, -2],
      chest: [-8, 14, -4],
      upperChest: [-4, 9, 0],
      head: [-6, -17, 5],
      ...posedArm('left', [-12, -8, 2], [0, -18, 16], [13, 9, 10], 0.38),
      ...posedArm('right', [-10, -21, -3], [4, -13, 25], [-16, -5, 14], 0.38),
      leftLowerLeg: [16, 0, 0],
      leftFoot: [12, 0, 0],
      rightLowerLeg: [12, 0, 0],
      rightFoot: [9, 0, 0],
    },
  ],
  [
    0.64,
    [-0.022, 0.965, 0.017],
    {
      hips: [2, -7, -3],
      spine: [9, 4, 5],
      head: [3, -6, -4],
      ...posedArm('left', [-11, -9, -24], [0, -29, 9], [14, 0, -6], 0.38),
      ...posedArm('right', [-11, -29, -20], [0, -22, 11], [-9, 14, 4], 0.38),
      leftUpperLeg: [-4, 4, 2],
      leftLowerLeg: [19, 0, 0],
      leftFoot: [-10, 0, 0],
      rightUpperLeg: [-4, -4, -2],
      rightLowerLeg: [19, 0, 0],
      rightFoot: [-10, 0, 0],
    },
  ],
  [
    0.83,
    [0, 1, 0],
    {
      hips: [0, -7, -2],
      upperChest: [-3, 5, 1],
      head: [-8, 6, 5],
      ...posedArm('left', [-18, -10, -43], [5, -18, 48], [8, 4, 11], 0.26),
      ...posedArm('right', [-15, -26, -37], [0, -17, 12], [0, 7, 13], 0.24),
    },
  ],
]);

const mioEarTwitchSample = standingPoseSequence([
  [
    0.12,
    [0, 1.018, 0],
    {
      spine: [-5, 0, 0],
      neck: [-6, 2, 0],
      head: [-9, -7, 0],
      ...posedArm('left', [-12, -10, -48], [0, -10, 7], [-6, 0, 9]),
      ...posedArm('right', [-12, -10, -48], [0, -10, 7], [-6, 0, 9]),
      leftFoot: [8, 0, 0],
      rightFoot: [8, 0, 0],
    },
  ],
  [0.26, [-0.018, 1, 0], { upperChest: [0, 2, 0], neck: [-4, 3, -2], head: [-5, 8, -6] }],
  [0.42, [0.017, 1, 0], { upperChest: [1, -2, 0], neck: [-4, -3, 2], head: [-5, -8, 6] }],
  [0.53, [0, 1, 0], { neck: [-3, 6, -3], head: [-7, 7, -7] }],
  [0.61, [0.007, 0.998, 0], { neck: [-3, -5, 3], head: [-7, -6, 7] }],
  [0.69, [-0.006, 1, 0], { neck: [1, 4, -2], head: [-3, 7, -7] }],
  [
    0.86,
    [0, 0.997, 0],
    {
      spine: [3, 0, 2],
      head: [4, -6, 8],
      ...posedArm('right', [-20, -19, -47], [10, -29, 46], [-8, -9, 12], 0.12, 0.72),
    },
  ],
]);

// 左手托本：四指平展轻托书底，拇指略向手背侧外展贴稳封面下缘，避免穿出书页。
const mioDiaryLeftHand = {
  ...handCurl('left', 0.1),
  leftThumbMetacarpal: [-14, 4, 10],
  leftThumbProximal: [-8, 2, 8],
  leftThumbDistal: [-4, 0, 6],
};

// 右手三指握笔：拇指掌向对掌压住笔杆内侧，食指呈拱形扣住笔杆前上方，中指托底，无名指与小指内卷收拢。
function mioDiaryRightPenGrip(press = 0) {
  return {
    rightThumbMetacarpal: [22, -26, 14],
    rightThumbProximal: [10, -12, 16 + 4 * press],
    rightThumbDistal: [4, -6, 14 + 4 * press],
    rightIndexProximal: [0, 2, 34 + 5 * press],
    rightIndexIntermediate: [0, 0, 52 + 4 * press],
    rightIndexDistal: [0, 0, 28 + 3 * press],
    rightMiddleProximal: [0, 2, 58 + 3 * press],
    rightMiddleIntermediate: [0, 0, 66 + 2 * press],
    rightMiddleDistal: [0, 0, 36],
    rightRingProximal: [0, -2, 80],
    rightRingIntermediate: [0, 0, 88],
    rightRingDistal: [0, 0, 52],
    rightLittleProximal: [0, -4, 86],
    rightLittleIntermediate: [0, 0, 90],
    rightLittleDistal: [0, 0, 56],
  };
}

// 左手始终托住同一页，肩向前送，旋前臂把掌心托起。
const mioDiaryHold = {
  spine: [5, 0, 1],
  upperChest: [5, 3, 0],
  leftShoulder: [-9.7, -40.7, 2.7],
  leftUpperArm: [-11.5, -17.7, -1.2],
  leftLowerArm: [5.6, 80.8, -139.2],
  leftHand: [-10.5, -33.6, -34],
  ...mioDiaryLeftHand,
};

function mioDiaryPen(sweep, lift, wristFlex = 0, nextLine = 0, press = 0) {
  return {
    rightShoulder: [-8.8 - lift * 0.25, 49.7 + sweep, -2 + lift * 0.7],
    rightUpperArm: [8.8, 0.1, -0.5],
    rightLowerArm: [-14.5 - 1.4 * lift, 102.4 + nextLine, -12.9],
    rightHand: [16, -12, 15.5 + wristFlex],
    ...mioDiaryRightPenGrip(press),
  };
}

const mioDiaryBeats = standingPoseSequence(
  [
    // 构思时右手悬起，头稍歪向本面。
    [0.18, { ...mioDiaryPen(-3, 9, 1, 0, 0.15), head: [2, 6, 6] }],
    // 写第一行，向角色右侧横移，再抬笔换行。
    [0.29, { ...mioDiaryPen(11, -2, 0, 0, 0.85), head: [7, 8, 1] }],
    [0.37, { ...mioDiaryPen(-6, -2, 1, 0, 1.0), head: [8, 2, -1] }],
    [0.41, { ...mioDiaryPen(-6, -2, 1, 0, 0.7), head: [9, 1, -1] }],
    [0.445, { ...mioDiaryPen(-1, 9, 4, 0, 0.15), head: [6, 3, 0] }],
    // 第二行往本子近身一侧错开。
    [0.475, { ...mioDiaryPen(11, 0, 2, 4, 0.85), head: [7, 8, 1] }],
    [0.62, { ...mioDiaryPen(-6.5, -3, 4, 4, 1.0), head: [10, 0, -1] }],
    // 停笔端详，左腕翻起书页，右腕下落合本。
    [0.74, { ...mioDiaryPen(-3, 7, 2, 0, 0.25), head: [1, 6, 5] }],
    [
      0.85,
      {
        ...mioDiaryPen(0, -5, 6, 0, 0.1),
        leftHand: [-18, -34, -54],
        ...handCurl('left', 0.26),
        neck: [4, 0, 0],
        head: [8, 2, 1],
      },
    ],
  ].map(([u, pose]) => [u, [0.013, 0.994, 0.008], { ...mioDiaryHold, ...pose }]),
);

function mioDiaryJotSample(u) {
  // 两端直接取站姿，保留手指轨道的有符号零及逐字节一致性。
  return u === 0 || u === 1 ? PERFORMANCE_STAND : mioDiaryBeats(u);
}

const MIO_ANIMATIONS = {
  'mio-zephyr-dance': { duration: 4.8, steps: 144, sample: mioZephyrDanceSample },
  'mio-flute-serenade': { duration: 5.0, steps: 150, sample: mioFluteSerenadeSample },
  'mio-ring-flourish': { duration: 4.4, steps: 132, sample: mioRingFlourishSample },
  'mio-ear-twitch': { duration: 4.0, steps: 120, sample: mioEarTwitchSample },
  'mio-diary-jot': { duration: 4.6, steps: 138, sample: mioDiaryJotSample },
};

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
          leftUpperArm: [-6 - 3 * breath, -6, -60 + 3 * breath],
          rightUpperArm: [-6 - 3 * breath, 6, 60 - 3 * breath],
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

  'walking-right': {
    duration: 0.96,
    steps: 32,
    sample: makeWalkCycle(68),
  },

  'walking-left': {
    duration: 0.96,
    steps: 32,
    sample: makeWalkCycle(-68),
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
          rightUpperArm: [lerp(-6, -12, lift), lerp(6, 12, lift), lerp(60, -68, lift)],
          rightLowerArm: [0, lerp(14, 24, lift), lerp(6, -34 + 28 * wave, lift)],
          rightHand: [0, 0, 14 * wave],
          leftUpperArm: [-8, -8, -60 - 6 * lift],
          leftLowerArm: [0, -28 * lift - 14, -8],
        }),
      };
    },
  },

  jumping: {
    duration: 1.05,
    steps: 24,
    sample: (u) => {
      let y;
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
          leftUpperArm: [-6 - 12 * crouch - 10 * air, -12, -60 + 104 * air],
          leftLowerArm: [0, -26 - 24 * air, -6],
          rightUpperArm: [-6 - 12 * crouch - 10 * air, 12, 60 - 104 * air],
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

  'ask-call': {
    duration: 1.15,
    steps: 30,
    sample: (u) => {
      // 前倾向头侧外方举手，两次挥动都在手臂举稳后完成。
      const raise = smoothstep(u / 0.23) * smoothstep((1 - u) / 0.26);
      const wavePhase = Math.min(1, Math.max(0, (u - 0.23) / 0.51));
      const wave = sin(wavePhase, 2);
      return {
        hipsPos: [0.012 * raise, 1, 0.035 * raise],
        bones: blendPose(
          standBase(),
          standBase({
            hips: [-4, -5, -4],
            spine: [12, 2, 5],
            chest: [7, 0, 4],
            head: [-14, 0, 11],
            leftShoulder: [0, 0, 11],
            leftUpperArm: [4, -9, 19],
            leftLowerArm: [4, -7, 20 + 5 * wave],
            leftHand: [-74, 4 + 23 * wave, 0],
            rightUpperArm: [-24, 18, 56],
            rightLowerArm: [0, 46, 4],
            ...handCurl('left', 0.05, 0.72),
          }),
          raise,
        ),
      };
    },
  },

  'ask-nudge': {
    duration: 1.3,
    steps: 30,
    sample: (u) => {
      const lean = smoothstep(u / 0.28) * smoothstep((1 - u) / 0.36);
      const tiptoe = Math.sin(Math.PI * u) ** 2;
      const flick = sin(u, 3) * lean;
      return {
        hipsPos: [0.035 * lean, 1 + 0.045 * tiptoe, 0.04 * lean],
        bones: blendPose(
          standBase(),
          standBase({
            spine: [11, 4, 7],
            chest: [6, 2, 2],
            head: [-12, -4, -12 + 3 * flick],
            leftUpperArm: [-30, -20, 7],
            leftLowerArm: [-8, -65, 26],
            leftHand: [0, 14, 10 + 22 * flick],
            rightUpperArm: [-20, 22, 53],
            rightLowerArm: [0, 50, 8],
            leftFoot: [18 * tiptoe, 0, 0],
            rightFoot: [18 * tiptoe, 0, 0],
            ...handCurl('left', 0.1, 0.56),
          }),
          lean,
        ),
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
          spine: [10, -3 * sway, -3 * sway],
          chest: [6, 0, 0],
          head: [-12, 5 * sway, -9 + 5 * sway],
          leftUpperArm: [-24, -36, -46],
          leftLowerArm: [0, -76, -12],
          leftHand: [0, 0, 12],
          rightUpperArm: [-24, 36, 46],
          rightLowerArm: [0, 76, 12],
          rightHand: [0, 0, -12],
          leftUpperLeg: [-4, 4, 3],
          rightUpperLeg: [-4, -4, -3],
          ...handCurl('left', 0.06, 0.65),
          ...handCurl('right', 0.08, 0.55),
        }),
      };
    },
  },

  review: {
    duration: 2.4,
    steps: 24,
    sample: (u) => {
      const think = sin(u);
      const nod = Math.max(0, sin(u, 1, -Math.PI / 2)) ** 4;
      return {
        hipsPos: [0, 0.995 + 0.008 * think, 0],
        bones: standBase({
          spine: [3, -6, 2],
          chest: [2, -4, 2],
          head: [-8 + 13 * nod, 8 + 3 * think, 12 + 4 * think],
          rightShoulder: [0, 6, 4],
          rightUpperArm: [-34, 42, 34],
          rightLowerArm: [0, 104, 18],
          rightHand: [-10, 0, -14],
          leftUpperArm: [-22, -30, -52],
          leftLowerArm: [0, -68, -6],
          ...handCurl('right', 0.38),
        }),
      };
    },
  },

  interrupted: {
    duration: 1.4,
    steps: 32,
    sample: (u) => {
      // 停手后仰，歪头辨认，最后摊手耸肩。
      const jolt = smoothstep(u / 0.12) * smoothstep((0.46 - u) / 0.3);
      const tilt = smoothstep((u - 0.13) / 0.2) * smoothstep((1 - u) / 0.26);
      const shrug = smoothstep((u - 0.31) / 0.22) * smoothstep((1 - u) / 0.28);
      return {
        hipsPos: [-0.021 * tilt, 1 - 0.027 * jolt + 0.014 * shrug, -0.05 * jolt],
        bones: standBase({
          hips: [-5 * jolt, 0, 3 * tilt],
          spine: [2 - 11 * jolt + 4 * shrug, 5 * tilt, -3 * tilt],
          chest: [1 - 9 * jolt, 0, 0],
          head: [-9 * jolt + 3 * shrug, -11 * tilt, 17 * tilt],
          leftShoulder: [0, 0, -4 + 12 * shrug],
          rightShoulder: [0, 0, 4 - 9 * shrug],
          leftUpperArm: [-6 - 25 * jolt - 8 * shrug, -6 - 22 * shrug, -60 + 13 * jolt + 25 * shrug],
          rightUpperArm: [-6 - 20 * jolt - 7 * shrug, 6 + 24 * shrug, 60 - 15 * jolt - 21 * shrug],
          leftLowerArm: [0, -14 - 45 * jolt - 36 * shrug, -6 - 15 * shrug],
          rightLowerArm: [0, 14 + 49 * jolt + 42 * shrug, 6 + 14 * shrug],
          leftHand: [18 * shrug, -12 * shrug, 6 + 18 * shrug],
          rightHand: [17 * shrug, 14 * shrug, -6 - 18 * shrug],
          ...handCurl('left', 0.18 - 0.13 * shrug, 0.7 * shrug),
          ...handCurl('right', 0.18 - 0.12 * shrug, 0.65 * shrug),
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
      return {
        hipsPos: [0, lerp(1, FAILED_CROUCH_Y, drop), 0],
        bones: blendPose(standBase(), failedCrouch(slump), drop),
      };
    },
  },

  'failed-loop': {
    duration: 2.4,
    steps: 36,
    sample: (u) => {
      const breath = sin(u);
      const tremble = sin(u, 5) * Math.max(0, -breath);
      return {
        hipsPos: [0, FAILED_CROUCH_Y + 0.007 * breath, 0],
        bones: failedCrouch(1, breath, tremble),
      };
    },
  },

  'failed-recover': {
    duration: 0.65,
    steps: 24,
    sample: (u) => {
      // 先扶住膝盖、抬头，再重心前移平稳起身。
      const brace = smoothstep(u / 0.24) * smoothstep((1 - u) / 0.55);
      const rise = smoothstep((u - 0.11) / 0.89);
      const bones = blendPose(failedCrouch(), standBase(), rise);
      bones.spine[0] += 3 * brace;
      bones.neck[0] -= 5 * brace;
      bones.head[0] -= 18 * brace;
      bones.leftUpperArm[0] -= 11 * brace;
      bones.rightUpperArm[0] -= 16 * brace;
      bones.leftLowerArm[1] += 12 * brace;
      bones.rightLowerArm[1] -= 16 * brace;
      return {
        hipsPos: [0, lerp(FAILED_CROUCH_Y, 1, rise), 0.06 * brace],
        bones,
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
          leftUpperArm: [lerp(-6, -8, env), lerp(-6, -10, env), lerp(-60, 72, env)],
          leftLowerArm: [0, lerp(-14, -22, env), 14 * env],
          rightShoulder: [0, 0, -16 * env],
          rightUpperArm: [lerp(-6, -8, env), lerp(6, 10, env), lerp(60, -72, env)],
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
          leftUpperArm: [-18, -12, -59 + 3 * breath],
          rightUpperArm: [-18, 12, 59 - 3 * breath],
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
      let nod;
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
          leftUpperArm: [-24 - 8 * nod + 16 * jolt, -16, -59 + 9 * jolt],
          rightUpperArm: [-24 - 8 * nod + 16 * jolt, 16, 59 - 9 * jolt],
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
          leftUpperArm: [-46, -24, -46],
          leftLowerArm: [0, -82, -14],
          rightUpperArm: [-46, 24, 46],
          rightLowerArm: [0, 82, 14],
          leftUpperLeg: [-102, 14, 14],
          leftLowerLeg: [124, 0, 0],
          rightUpperLeg: [-102, -14, -14],
          rightLowerLeg: [124, 0, 0],
        }),
      };
    },
  },

  // 深海全息开放工位（六段式）：work-enter -> work-typing -> work-sprint -> work-think -> work-confirm -> work-exit
  'work-enter': {
    duration: 0.45,
    steps: 16,
    sample: (u) => {
      const seatT = smoothstep(u / 0.72);
      const bounce = Math.sin(Math.min(1, u / 0.82) * Math.PI) * 0.04;
      const sweep = smoothstep((u - 0.14) / 0.34) * smoothstep((1 - u) / 0.34);
      const openPose = workSitBase({
        spine: [2, -2, 0],
        chest: [0, -2, 0],
        head: [-4 * sweep, -4 * seatT, -3 * sweep],
        leftUpperArm: [-16, -32, -24 + 14 * sweep],
        leftLowerArm: [0, -28, 18],
        leftHand: [-6, 0, 8],
        rightUpperArm: [-16, 32, 24 - 14 * sweep],
        rightLowerArm: [0, 28, -18],
        rightHand: [-6, 0, -8],
        ...handCurl('left', 0.12, 0.35),
        ...handCurl('right', 0.12, 0.35),
      });
      const baseBlend = blendPose(standBase(), workSitBase(), seatT);
      return {
        hipsPos: [0, lerp(1.0, 0.62, seatT) + bounce, 0],
        bones: blendPose(baseBlend, openPose, sweep * 0.75),
      };
    },
  },

  'work-typing': {
    duration: 1.4,
    steps: 28,
    sample: (u) => {
      const tapL = sin(u, 3);
      const tapR = sin(u, 3, Math.PI);
      const tapL2 = sin(u, 3, 1.3);
      const tapR2 = sin(u, 3, Math.PI + 1.3);
      const sway = sin(u, 1);
      const kick = sin(u, 1, 0.6);
      const breath = sin(u, 2);
      return {
        hipsPos: [0, 0.62 + 0.006 * breath, 0],
        bones: workSitBase({
          hips: [-2, -4 + 2.5 * sway, 1.5 * sway],
          spine: [6 + 1.5 * breath, -3 + 2 * sway, -1.5 * sway],
          chest: [4 + 1 * breath, -3 + 1.5 * sway, 0],
          neck: [-3, -4, 0],
          head: [-2 + 2.5 * sin(u, 2), -7 + 4 * sway, 2.5 * sway],
          leftShoulder: [0, -6, -2 + 1.5 * tapL],
          leftUpperArm: [-16 + 3 * tapL, -50, -34 + 2.5 * tapL],
          leftLowerArm: [0, -44 - 5 * tapL, 14 + 3 * tapL],
          leftHand: [10 + 12 * Math.max(0, tapL), 0, 6],
          rightShoulder: [0, 6, 2 - 1.5 * tapR],
          rightUpperArm: [-16 + 3 * tapR, 50, 34 - 2.5 * tapR],
          rightLowerArm: [0, 44 + 5 * tapR, -14 - 3 * tapR],
          rightHand: [10 + 12 * Math.max(0, tapR), 0, -6],
          // 坐姿悬空双脚随敲代码节奏惬意轻晃
          leftUpperLeg: [-84 - 2.5 * kick, 5, 5],
          leftLowerLeg: [76 - 11 * kick, 0, 0],
          leftFoot: [12 - 8 * kick, 0, 0],
          rightUpperLeg: [-84 + 2.5 * kick, -5, -5],
          rightLowerLeg: [76 + 11 * kick, 0, 0],
          rightFoot: [12 + 8 * kick, 0, 0],
          ...typingFingers('left', tapL, tapL2),
          ...typingFingers('right', tapR, tapR2),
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
      const tapL2 = sin(u, 4, 1.4);
      const tapR2 = sin(u, 4, Math.PI + 1.4);
      const pulse = sin(u, 2);
      const kick = sin(u, 2, 0.35);
      return {
        hipsPos: [0, 0.615 + 0.008 * Math.abs(pulse), 0.015],
        bones: workSitBase({
          hips: [2, -5, 2 * pulse],
          spine: [12 + 2.5 * pulse, -4, -2 * pulse],
          chest: [8 + 1.5 * pulse, -4, 0],
          neck: [-6, -4, 0],
          head: [-6 + 3 * pulse, -9, 2.5 * pulse],
          leftShoulder: [0, -8, 2 + 2 * tapL],
          leftUpperArm: [-15 + 5 * tapL, -54, -30 + 4 * tapL],
          leftLowerArm: [0, -48 - 9 * tapL, 16 + 4 * tapL],
          leftHand: [12 + 18 * Math.max(0, tapL), 0, 6],
          rightShoulder: [0, 8, -2 - 2 * tapR],
          rightUpperArm: [-15 + 5 * tapR, 54, 30 - 4 * tapR],
          rightLowerArm: [0, 48 + 9 * tapR, -16 - 4 * tapR],
          rightHand: [12 + 18 * Math.max(0, tapR), 0, -6],
          leftUpperLeg: [-85, 5, 5],
          leftLowerLeg: [82 - 8 * kick, 0, 0],
          leftFoot: [16 - 6 * kick, 0, 0],
          rightUpperLeg: [-85, -5, -5],
          rightLowerLeg: [82 + 8 * kick, 0, 0],
          rightFoot: [16 + 6 * kick, 0, 0],
          ...typingFingers('left', tapL, tapL2),
          ...typingFingers('right', tapR, tapR2),
        }),
      };
    },
  },

  'work-think': {
    duration: 2.4,
    steps: 28,
    sample: (u) => {
      const breath = sin(u, 1);
      const slowKick = sin(u, 1, 0.5);
      const touchPulse = sin(u, 2, -0.4);
      // 末段 20% 灵光一现轻抬头
      const aha = smoothstep((u - 0.76) / 0.14) * smoothstep((1 - u) / 0.12);
      return {
        hipsPos: [0, 0.62 + 0.008 * breath + 0.012 * aha, -0.01],
        bones: workSitBase({
          hips: [-4, -6, 1.5 * breath],
          spine: [-3 + 2 * breath - 2 * aha, -4, -2],
          chest: [-2 + 1.5 * breath - 2 * aha, -4, -2],
          neck: [2 - 4 * aha, -5, -2],
          head: [-3 + 2.5 * breath - 6 * aha, -10, 10 - 6 * aha + 2.5 * breath],
          // 左手（观众右侧）轻抬托腮/点脸颊，避开长发与围裙
          leftShoulder: [0, -8, 4],
          leftUpperArm: [-34, -48, -28 + 3 * breath],
          leftLowerArm: [0, -98, 22],
          leftHand: [-8, 0, 10],
          // 右手（观众左侧）舒展前伸，轻点/轻划左侧 R1 思维链浮窗
          rightShoulder: [0, 10, -4 - 2 * aha],
          rightUpperArm: [-18 - 6 * aha, 42 + 4 * touchPulse, 12 - 5 * touchPulse],
          rightLowerArm: [0, 30 + 6 * touchPulse, -14 - 4 * aha],
          rightHand: [-6 + 8 * Math.max(0, touchPulse), 0, -6],
          leftUpperLeg: [-84, 5, 5],
          leftLowerLeg: [76 - 6 * slowKick, 0, 0],
          leftFoot: [12 - 5 * slowKick, 0, 0],
          rightUpperLeg: [-84, -5, -5],
          rightLowerLeg: [76 + 6 * slowKick, 0, 0],
          rightFoot: [12 + 5 * slowKick, 0, 0],
          ...handCurl('left', 0.34, 0.1),
          ...pointerGesture('right', Math.max(0, touchPulse)),
        }),
      };
    },
  },

  'work-confirm': {
    duration: 1.1,
    steps: 22,
    sample: (u) => {
      // 前 26% 干脆按回车确认，中段 54% 转头微扬小手欢呼得意，末段 20% 顺滑回落准备下一轮
      const strike = smoothstep(u / 0.16) * (1 - smoothstep((u - 0.16) / 0.14));
      const cheer = smoothstep((u - 0.24) / 0.18) * smoothstep((1 - u) / 0.22);
      return {
        hipsPos: [0, 0.62 - 0.008 * strike + 0.026 * cheer, 0],
        bones: workSitBase({
          hips: [-2 + 3 * strike - 4 * cheer, lerp(-4, 6, cheer), 0],
          spine: [6 + 6 * strike - 9 * cheer, lerp(-3, 4, cheer), 0],
          chest: [4 + 4 * strike - 8 * cheer, lerp(-3, 4, cheer), 0],
          neck: [-3 + 3 * strike - 3 * cheer, lerp(-4, 4, cheer), 0],
          head: [-2 + 8 * strike - 7 * cheer, lerp(-7, 8, cheer), -5 * cheer],
          leftShoulder: [0, -6 * (1 - cheer), -2 + 8 * cheer],
          leftUpperArm: [-16 - 10 * cheer, lerp(-50, -28, cheer), lerp(-34, -8, cheer)],
          leftLowerArm: [0, lerp(-44, -86, cheer), lerp(14, 24, cheer)],
          leftHand: [10 - 12 * cheer, 0, 6 + 6 * cheer],
          rightShoulder: [0, 6 * (1 - cheer), 2 - 8 * cheer],
          rightUpperArm: [-16 + 10 * strike - 10 * cheer, lerp(50, 28, cheer), lerp(34, 8, cheer)],
          rightLowerArm: [0, lerp(44, 86, cheer), lerp(-14, -24, cheer)],
          rightHand: [10 + 22 * strike - 12 * cheer, 0, -6 - 6 * cheer],
          leftUpperLeg: [-84 - 4 * cheer, 5, 5],
          leftLowerLeg: [76 - 18 * cheer, 0, 0],
          leftFoot: [12 - 14 * cheer, 0, 0],
          rightUpperLeg: [-84 - 4 * cheer, -5, -5],
          rightLowerLeg: [76 - 14 * cheer, 0, 0],
          rightFoot: [12 - 10 * cheer, 0, 0],
          ...handCurl('left', 0.22 + 0.56 * cheer, 0.1),
          ...pointerGesture('right', strike),
        }),
      };
    },
  },

  'work-exit': {
    duration: 0.38,
    steps: 14,
    sample: (u) => {
      const standT = smoothstep(u);
      const dismiss = Math.sin(u * Math.PI);
      const closePose = workSitBase({
        leftUpperArm: [-14, -36, -42],
        leftLowerArm: [0, -32, 10],
        rightUpperArm: [-14, 36, 42],
        rightLowerArm: [0, 32, -10],
        ...handCurl('left', 0.16, 0.25),
        ...handCurl('right', 0.16, 0.25),
      });
      const base = blendPose(workSitBase(), standBase(), standT);
      return {
        hipsPos: [0, lerp(0.62, 1.0, standT) + 0.02 * dismiss, 0],
        bones: blendPose(base, closePose, dismiss * 0.45),
      };
    },
  },

  // 被托住腰提起：腰部是最高点，上身与双腿分别向两侧垂落，四肢小幅扑腾。朝向由渲染器控制。
  'drag-dangle': {
    duration: 1.3,
    steps: 36,
    sample: (u) => {
      const paddle = sin(u, 2);
      const kick = sin(u, 2, 0.9);
      const breath = sin(u, 1);
      return {
        hipsPos: [0, 1.0, 0],
        bones: standBase({
          hips: [40 + 2 * breath, 0, 2 * paddle],
          spine: [32 - 2 * breath, 0, -2 * paddle],
          chest: [22, 0, 0],
          neck: [-22, 10, 0],
          head: [-34 - 3 * breath, 28, 4 * paddle],
          leftShoulder: [0, 0, -4],
          leftUpperArm: [-78 - 16 * paddle, 0, -66],
          leftLowerArm: [0, -20 - 8 * paddle, 0],
          rightShoulder: [0, 0, 4],
          rightUpperArm: [-78 + 16 * paddle, 0, 66],
          rightLowerArm: [0, 20 - 8 * paddle, 0],
          leftUpperLeg: [-52 - 14 * kick, 0, 3],
          leftLowerLeg: [26 + 12 * kick, 0, 0],
          leftFoot: [22, 0, 0],
          rightUpperLeg: [-52 + 14 * kick, 0, -3],
          rightLowerLeg: [26 - 12 * kick, 0, 0],
          rightFoot: [22, 0, 0],
        }),
      };
    },
  },
};

// 按归一化 VRM 骨架标定。上手从屏外伸入，下手朝边缘回扣，肘部转向后腕部只需微弯。
const EDGE_GRIP_SHOULDERS = {
  rightShoulder: [0, 22, -7],
  leftShoulder: [0, -3, -7],
};

const EDGE_HIDE_ARMS = {
  rightUpperArm: [-55, 15, 78],
  rightLowerArm: [-71, 30, 82],
  rightHand: [0, -2, 13],
  leftUpperArm: [0, -30, -18],
  leftLowerArm: [-29, -66, -30],
  leftHand: [1, 6, -24],
};

const EDGE_PEEK_ARMS = {
  rightUpperArm: [-40, -5, 69],
  rightLowerArm: [-77, 28, 96],
  rightHand: [0, -7, 8],
  leftUpperArm: [-3, -42, -38],
  leftLowerArm: [-16, -69, -18],
  leftHand: [1, 14, -11],
};

/** 近端指节摊开贴边，中远端错落回扣，拇指轻撑。 */
function edgeGripFingers(side, strength = 1.0) {
  const s = side === 'left' ? -1 : 1;
  const fingers = {
    [`${side}ThumbMetacarpal`]: [0, s * 6, s * 7],
    [`${side}ThumbProximal`]: [0, -s * 8, s * 12 * strength],
    [`${side}ThumbDistal`]: [0, -s * 5, s * 12 * strength],
  };
  for (const [finger, spread, proximal, middle, distal] of [
    ['Index', 12, 4, 28, 16],
    ['Middle', 3, 7, 34, 18],
    ['Ring', -4, 11, 38, 20],
    ['Little', -13, 16, 33, 19],
  ]) {
    fingers[`${side}${finger}Proximal`] = [0, s * spread, s * proximal * strength];
    fingers[`${side}${finger}Intermediate`] = [0, 0, s * middle * strength];
    fingers[`${side}${finger}Distal`] = [0, 0, s * distal * strength];
  }
  return fingers;
}

function edgeHideLeftSample(u) {
  const breath = sin(u, 1);
  // 偶发轻微紧张微颤，让扒边手指与呆毛更有活人感
  const twitch = u > 0.62 && u < 0.84 ? Math.sin(((u - 0.62) / 0.22) * Math.PI) : 0;
  const grip = 1 + 0.04 * sin(u, 2);
  return {
    hipsPos: [0, 0.98 + 0.008 * breath, 0],
    bones: standBase({
      // 正对屏幕（yaw = 0°），配合根节点 ±0.26 rad 倾斜将裙摆与双脚藏于屏外，仅露半个脑袋偷瞄鼠标
      hips: [0, 0, 0],
      spine: [2 + 1.0 * breath, 0, -2],
      chest: [2 + 0.8 * breath, 0, -2],
      neck: [0, 0, 2],
      head: [2 + 1.0 * breath, 0, 7 - 1.5 * breath - 2 * twitch],
      ...EDGE_GRIP_SHOULDERS,
      ...EDGE_HIDE_ARMS,
      leftUpperLeg: [-10, 4, 2],
      leftLowerLeg: [18, 0, 0],
      leftFoot: [-8, 0, 0],
      rightUpperLeg: [-10, -4, -2],
      rightLowerLeg: [18, 0, 0],
      rightFoot: [-8, 0, 0],
      ...edgeGripFingers('right', grip),
      ...edgeGripFingers('left', grip),
    }),
  };
}

function edgePeekLeftSample(u) {
  const breath = sin(u, 1);
  // 非对称偷瞄节奏：正对屏幕多探一点 -> 停顿偷看 -> 轻微歪头 -> 轻收
  const peer = smoothstep(u / 0.26) * smoothstep((1 - u) / 0.24);
  const tilt = sin(u, 2, 0.4) * peer;
  const grip = 0.98 + 0.05 * sin(u, 3);
  return {
    hipsPos: [0.01 * peer, 0.985 + 0.008 * breath, 0.01],
    bones: standBase({
      hips: [0, 0, 0],
      spine: [2 + 0.8 * breath, 0, -2 - 0.8 * peer],
      chest: [2 + 0.8 * breath, 0, -2 - 0.7 * peer],
      neck: [0, 0, 2],
      head: [0 + 1.5 * tilt, 0, 5 - 3.5 * tilt],
      ...EDGE_GRIP_SHOULDERS,
      ...EDGE_PEEK_ARMS,
      leftUpperLeg: [-10, 4, 2],
      leftLowerLeg: [18, 0, 0],
      leftFoot: [-8, 0, 0],
      rightUpperLeg: [-10, -4, -2],
      rightLowerLeg: [18, 0, 0],
      rightFoot: [-8, 0, 0],
      ...edgeGripFingers('right', grip + 0.015 * breath),
      ...edgeGripFingers('left', grip - 0.015 * breath),
    }),
  };
}

function edgeRecoilLeftSample(u) {
  const jolt = Math.sin(Math.min(1, u / 0.35) * Math.PI);
  const tuck = smoothstep(u / 0.75);
  return {
    hipsPos: [-0.035 * jolt, 0.98 - 0.065 * jolt, -0.02 * jolt],
    bones: standBase({
      hips: [5 * jolt, 0, 0],
      spine: [2 + 4 * jolt, 0, -2],
      chest: [2 + 3 * jolt, 0, -2],
      neck: [3 * jolt, 0, 2],
      head: [6 * jolt + 4 * tuck, 0, lerp(6, 12, tuck)],
      ...EDGE_GRIP_SHOULDERS,
      ...blendPose(EDGE_PEEK_ARMS, EDGE_HIDE_ARMS, tuck),
      leftUpperLeg: [-10 - 11 * jolt, 4, 2],
      leftLowerLeg: [18 + 18 * jolt, 0, 0],
      leftFoot: [-8 - 4 * jolt, 0, 0],
      rightUpperLeg: [-10 - 11 * jolt, -4, -2],
      rightLowerLeg: [18 + 18 * jolt, 0, 0],
      rightFoot: [-8 - 4 * jolt, 0, 0],
      ...edgeGripFingers('right', 1 + 0.16 * jolt),
      ...edgeGripFingers('left', 1 + 0.16 * jolt),
    }),
  };
}

function edgeCaughtLeftSample(u) {
  const env = smoothstep(u / 0.22) * smoothstep((1 - u) / 0.22);
  const wave = sin(u, 2.8) * env;
  return {
    hipsPos: [0.01 * env, 0.985 + 0.01 * Math.abs(wave), 0.01],
    bones: standBase({
      // 正对屏幕认输：右手继续扒住左边框，左手抬起俏皮招手
      hips: [0, 0, 0],
      spine: [2, 0, -2 - 0.8 * env],
      chest: [2, 0, -2 - 0.7 * env],
      neck: [-1 * env, 0, 2],
      head: [-3 * env, 0, 6 - 10 * env + 4 * wave],
      ...EDGE_GRIP_SHOULDERS,
      rightUpperArm: [-21, -7, 49],
      rightLowerArm: [-75, 18, 101],
      rightHand: [0, 7, 8],
      leftUpperArm: lerp3(EDGE_PEEK_ARMS.leftUpperArm, [-64, -1, -37], env),
      leftLowerArm: lerp3(EDGE_PEEK_ARMS.leftLowerArm, [40, -47, 49], env),
      leftHand: lerp3(EDGE_PEEK_ARMS.leftHand, [4, -22, 19 + 8 * wave], env),
      leftUpperLeg: [-10, 4, 2],
      leftLowerLeg: [18, 0, 0],
      leftFoot: [-8, 0, 0],
      rightUpperLeg: [-10, -4, -2],
      rightLowerLeg: [18, 0, 0],
      rightFoot: [-8, 0, 0],
      ...edgeGripFingers('right'),
      ...blendPose(edgeGripFingers('left'), handCurl('left', 0.12, 0.45), env),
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

const ALL_ANIMATIONS = { ...ANIMATIONS, ...EDGE_ANIMATIONS, ...DEEP_ANIMATIONS, ...MIO_ANIMATIONS };

await mkdir(OUT_DIR, { recursive: true });
let totalBytes = 0;
for (const [name, spec] of Object.entries(ALL_ANIMATIONS)) {
  const skeleton =
    Object.hasOwn(DEEP_ANIMATIONS, name) || Object.hasOwn(MIO_ANIMATIONS, name)
      ? DEEP_SKELETON
      : SKELETON;
  const glb = buildVrmaGlb(name, spec.duration, spec.steps, spec.sample, skeleton);
  await writeFile(join(OUT_DIR, `${name}.vrma`), glb);
  totalBytes += glb.byteLength;
}
console.log(
  `已生成 ${Object.keys(ALL_ANIMATIONS).length} 个标准 .vrma 动作到 ${OUT_DIR}（总计 ${(totalBytes / 1024).toFixed(1)} KiB）`,
);
