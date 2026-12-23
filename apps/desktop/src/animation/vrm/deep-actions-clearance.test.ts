import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SHARED_VRMA_CLIPS } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import { IDLE_ACTIONS } from '../idle-actions';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';
import { SurfaceVoxels } from './skinned-surface-test-fixture';

const manifest = builtinPets.get('deep-3d')!.manifest;
const actions = [
  'deep-dance',
  'deep-bubble-blow',
  'deep-think-eureka',
  'deep-maid-curtsy',
  'deep-tail-boogie',
] as const;
const baseline = process.env.VRMA_CLEARANCE_BASELINE;
const report = Boolean(baseline || process.env.VRMA_CLEARANCE_REPORT);

const regions = [
  'L',
  'R',
  'L_upper',
  'R_upper',
  'head',
  'hair',
  'torso',
  'skirt',
  'legs',
  'tail',
] as const;
type Region = (typeof regions)[number];
const pairs: [Region, Region][] = [
  ...(['L', 'R', 'L_upper', 'R_upper'] as const).flatMap((arm) =>
    (['head', 'hair', 'torso', 'skirt'] as const).map((body): [Region, Region] => [arm, body]),
  ),
  ['L', 'R'],
  ['L', 'R_upper'],
  ['L_upper', 'R'],
  ['L_upper', 'R_upper'],
  ['legs', 'skirt'],
  ['legs', 'tail'],
];

function regionOf(bone: string): Region | undefined {
  if (/^left(LowerArm|Hand)$/.test(bone)) return 'L';
  if (/^right(LowerArm|Hand)$/.test(bone)) return 'R';
  if (bone === 'leftUpperArm') return 'L_upper';
  if (bone === 'rightUpperArm') return 'R_upper';
  if (bone === 'head') return 'head';
  if (/^(hair|ahoge)_/.test(bone)) return 'hair';
  if (/^(hips|spine|chest|upperChest|neck)$/.test(bone)) return 'torso';
  if (bone.startsWith('skirt_')) return 'skirt';
  if (/^(left|right)(UpperLeg|LowerLeg|Foot|Toes)$/.test(bone)) return 'legs';
  if (bone.startsWith('tail_')) return 'tail';
}

const pairNames = pairs.map(([a, b]) => `${a}:${b}`);

// 两侧前发和左后发缕在模型静止姿态下就贴着袖子，手臂抬起时会轻微接触。
// 只对上臂与头发按各动作的实测峰值（体素格数）封顶，其余部位仍要求零接触。
const contactLimits: Record<'idle' | (typeof actions)[number], Record<string, number>> = {
  idle: { 'L_upper:hair': 1 },
  'deep-dance': { 'L_upper:hair': 12, 'R_upper:hair': 4 },
  'deep-bubble-blow': { 'L_upper:hair': 25, 'R_upper:hair': 14 },
  'deep-think-eureka': { 'L_upper:hair': 27, 'R_upper:hair': 2 },
  'deep-maid-curtsy': { 'L_upper:hair': 20, 'R_upper:hair': 2 },
  'deep-tail-boogie': { 'L_upper:hair': 2 },
};

let asset: LoadedVrmAsset;
let surface: SurfaceVoxels<Region>;

beforeAll(async () => {
  mockVrmAssetFetch(baseline);
  const overrides = baseline && Object.fromEntries(actions.map((id) => [id, `baseline:${id}`]));
  asset = await loadVrmAsset(manifest, 'model:deep-3d', overrides || undefined);
  for (const id of ['idle', ...actions] as const) {
    const clip = asset.clips.get(id);
    expect(clip, `${id} 必须成功加载，否则 Animator 会回退至 idle`).toBeDefined();
    expect(clip!.duration, id).toBeCloseTo(SHARED_VRMA_CLIPS[id].durationMs / 1000);
  }
  surface = new SurfaceVoxels(asset, { regions, pairs, regionOf });
}, 30_000);

afterAll(() => {
  asset?.dispose();
  vi.unstubAllGlobals();
});

function measure(
  action: (typeof actions)[number] | undefined,
  fps: 30 | 60,
  idleSeconds: number,
  includeEndpoint: boolean,
) {
  const dt = 1 / fps;
  const scene = new THREE.Scene();
  scene.add(asset.root);
  asset.vrm.humanoid.resetNormalizedPose();
  asset.vrm.humanoid.update();
  asset.root.updateMatrixWorld(true);
  asset.vrm.springBoneManager!.reset();
  const animator = new VrmAnimator(asset, manifest, scene);

  const peak = new Uint32Array(pairs.length);
  const peakAt = Array<string>(pairs.length).fill('');
  const sample = (at: string) =>
    surface.sample().forEach((value, i) => {
      if (value > peak[i]!) {
        peak[i] = value;
        peakAt[i] = at;
      }
    });
  try {
    // 先让 idle 及弹簧稳定，再走实际的 idle → 专属动作 → idle 淡化。
    for (let frame = 0; frame < Math.round(idleSeconds * fps); frame++)
      animator.update(dt, { clipId: 'idle' });
    if (action) {
      const spec = IDLE_ACTIONS[action];
      const frames = Math.ceil(spec.durationMs / (dt * 1000));
      const context = {
        petId: manifest.id,
        hasLookDirections: true,
        availableStates: new Set(asset.clips.keys()),
        side: 1,
      };
      let expression: ReturnType<typeof spec.pose>['expression'];
      let expressionFrames = 0;
      const sampledFrames = frames + Number(includeEndpoint);
      for (let frame = 0; frame < sampledFrames; frame++) {
        const progress = Math.min(1, (frame * dt * 1000) / spec.durationMs);
        const pose = spec.pose(progress, context);
        expressionFrames = pose.expression === expression ? expressionFrames + 1 : 0;
        expression = pose.expression;
        animator.update(dt, {
          clipId: pose.clipId ?? 'idle',
          clipProgress: progress,
          expression,
          expressionWeight: Math.min(1, (expressionFrames * dt) / 0.14),
          lookX: pose.lookX,
          lookY: pose.lookY,
          lookActive: pose.lookX !== undefined || pose.lookY !== undefined,
          inertiaX: pose.inertiaX,
          inertiaY: pose.inertiaY,
        });
        const phase = frame * dt < SHARED_VRMA_CLIPS[action].fadeSec ? '淡入' : '动作';
        sample(`${fps} FPS ${phase} u=${progress.toFixed(3)}`);
      }
    }

    const idleDuration = action ? 0.6 : SHARED_VRMA_CLIPS.idle.durationMs / 1000;
    for (let frame = 0; frame <= Math.ceil(idleDuration * fps); frame++) {
      animator.update(dt, { clipId: 'idle' });
      sample(`${fps} FPS ${action ? '淡出' : 'idle'} 第 ${frame + 1} 帧`);
    }
    return { peak, peakAt };
  } finally {
    animator.dispose(scene);
    scene.remove(asset.root);
  }
}

it.each(['idle', ...actions] as const)(
  '真实 DeepSeek 蒙皮 %s 逐帧避开头、头发、衣裙、另一只手臂和鲸尾',
  (clipId) => {
    const { peak, peakAt } = measure(clipId === 'idle' ? undefined : clipId, 60, 1.5, true);
    if (clipId !== 'idle') {
      // 默认 30 FPS 下按正常时间结束，并从另一个待机相位开始混合。
      const normalPlayback = measure(clipId, 30, 2.4, false);
      normalPlayback.peak.forEach((value, i) => {
        if (value <= peak[i]!) return;
        peak[i] = value;
        peakAt[i] = normalPlayback.peakAt[i]!;
      });
    }
    const overlaps = Object.fromEntries(
      pairNames.flatMap((name, i) =>
        peak[i]! > (contactLimits[clipId][name] ?? 0) ? [[name, `${peak[i]}（${peakAt[i]}）`]] : [],
      ),
    );
    if (report)
      console.log(
        clipId,
        JSON.stringify(Object.fromEntries(pairNames.map((name, i) => [name, peak[i]]))),
      );
    expect(overlaps).toEqual({});
  },
  30_000,
);
