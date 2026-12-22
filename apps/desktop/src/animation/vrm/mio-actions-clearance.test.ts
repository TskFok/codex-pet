import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SHARED_VRMA_CLIPS } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import { IDLE_ACTIONS } from '../idle-actions';
import { SkinIntersections } from './skin-intersections-test-fixture';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

const manifest = builtinPets.get('mio-3d')!.manifest;
const actions = [
  'mio-zephyr-dance',
  'mio-flute-serenade',
  'mio-ring-flourish',
  'mio-ear-twitch',
  'mio-diary-jot',
] as const;
const regions = [
  'L',
  'R',
  'L_upper',
  'R_upper',
  'head',
  'ear',
  'hair',
  'torso',
  'skirt',
  'legs',
] as const;
type Region = (typeof regions)[number];
const pairs: [Region, Region][] = [
  ...(['L', 'R', 'L_upper', 'R_upper'] as const).flatMap((arm) =>
    (['head', 'ear', 'hair', 'torso', 'skirt'] as const).map((body): [Region, Region] => [
      arm,
      body,
    ]),
  ),
  ['L', 'R'],
  ['L', 'R_upper'],
  ['L_upper', 'R'],
  ['L_upper', 'R_upper'],
  ['legs', 'skirt'],
];

function regionOf(bone: string): Region | undefined {
  if (/^left(LowerArm|Hand|Thumb|Index|Middle|Ring|Little)/.test(bone)) return 'L';
  if (/^right(LowerArm|Hand|Thumb|Index|Middle|Ring|Little)/.test(bone)) return 'R';
  if (bone === 'leftUpperArm') return 'L_upper';
  if (bone === 'rightUpperArm') return 'R_upper';
  if (bone === 'head') return 'head';
  if (/^hair_/.test(bone)) return 'hair';
  if (/^(hips|spine|chest|upperChest|neck)$/.test(bone)) return 'torso';
  if (bone.startsWith('skirt_')) return 'skirt';
  if (/^(left|right)(UpperLeg|LowerLeg|Foot|Toes)$/.test(bone)) return 'legs';
  if (bone.startsWith('ear_')) return 'ear';
}

const pairNames = pairs.map(([a, b]) => `${a}:${b}`);

const FINGER_BONES = [
  'ThumbMetacarpal',
  'ThumbProximal',
  'ThumbDistal',
  'IndexProximal',
  'IndexIntermediate',
  'IndexDistal',
  'MiddleProximal',
  'MiddleIntermediate',
  'MiddleDistal',
  'RingProximal',
  'RingIntermediate',
  'RingDistal',
  'LittleProximal',
  'LittleIntermediate',
  'LittleDistal',
] as const;

let asset: LoadedVrmAsset;
let surface: SkinIntersections<Region>;

beforeAll(async () => {
  mockVrmAssetFetch();
  asset = await loadVrmAsset(manifest, 'model:mio-3d');
  expect([...asset.clips.keys()].filter((id) => id.startsWith('deep-'))).toEqual([]);
  for (const id of ['idle', ...actions] as const) {
    const clip = asset.clips.get(id);
    expect(clip, `${id} 必须成功加载，否则 Animator 会回退至 idle`).toBeDefined();
    expect(clip!.duration, id).toBeCloseTo(SHARED_VRMA_CLIPS[id].durationMs / 1000);
  }
  for (const side of ['left', 'right'] as const) {
    for (const suffix of FINGER_BONES) {
      expect(
        asset.vrm.humanoid.getRawBoneNode(`${side}${suffix}`),
        `${side}${suffix}`,
      ).toBeDefined();
    }
  }
  // 真实手指骨骼存在后，无需再挂载程序化 Morph Target 兜底。
  expect(asset.mioHands).toBeUndefined();
  expect(asset.mioProps).toBeDefined();
  expect(asset.mioProps!.flute.getObjectByName('FluteTassel')).toBeDefined();
  surface = new SkinIntersections(asset, regions, pairs, regionOf);
}, 30_000);

afterAll(() => {
  asset?.dispose();
  vi.unstubAllGlobals();
});

function handPose(side: 'left' | 'right') {
  const hand = asset.vrm.humanoid.getNormalizedBoneNode(`${side}Hand`)!;
  const wrist = hand.getWorldPosition(new THREE.Vector3());
  const palm = new THREE.Vector3(0, -1, 0).applyQuaternion(
    hand.getWorldQuaternion(new THREE.Quaternion()),
  );
  return { wrist, palm };
}

function fingerCurlDeg(
  side: 'left' | 'right',
  finger: 'Index' | 'Middle' | 'Ring' | 'Little',
): number {
  const s = side === 'left' ? -1 : 1;
  const euler = new THREE.Euler();
  return (['Proximal', 'Intermediate', 'Distal'] as const).reduce((sum, part) => {
    const bone = asset.vrm.humanoid.getNormalizedBoneNode(`${side}${finger}${part}`)!;
    euler.setFromQuaternion(bone.quaternion, 'XYZ');
    return sum + THREE.MathUtils.radToDeg(euler.z) * s;
  }, 0);
}

function thumbBendDeg(side: 'left' | 'right'): number {
  const bone = asset.vrm.humanoid.getNormalizedBoneNode(`${side}ThumbMetacarpal`)!;
  return THREE.MathUtils.radToDeg(bone.quaternion.angleTo(new THREE.Quaternion()));
}

function measure(action: (typeof actions)[number] | undefined) {
  const fps = 60;
  const dt = 1 / fps;
  const scene = new THREE.Scene();
  scene.add(asset.root);
  asset.vrm.humanoid.resetNormalizedPose();
  asset.vrm.humanoid.update();
  asset.root.updateMatrixWorld(true);
  asset.vrm.springBoneManager!.reset();
  const animator = new VrmAnimator(asset, manifest, scene);

  const crossingFrames = new Uint32Array(pairs.length);
  const firstCrossing = Array<string>(pairs.length).fill('');
  const gestures = new Map<
    number,
    {
      left: ReturnType<typeof handPose>;
      right: ReturnType<typeof handPose>;
      fluteBlowhole?: THREE.Vector3;
      tasselRotZ?: number;
      nibInDiary?: THREE.Vector3;
    }
  >();
  const sample = (at: string) =>
    surface.sample().forEach((value, i) => {
      if (value) {
        if (crossingFrames[i] === 0) firstCrossing[i] = `${at} @ ${value}`;
        crossingFrames[i]!++;
      }
    });
  try {
    // 先让 idle 及弹簧稳定，再走实际的 idle → 专属动作 → idle 淡化。
    for (let frame = 0; frame < Math.round(1.5 * fps); frame++)
      animator.update(dt, { clipId: 'idle' });
    const props = asset.mioProps!;
    expect(props.flute.visible).toBe(false);
    expect(props.diary.visible).toBe(false);
    expect(props.pen.visible).toBe(false);
    if (action) {
      const spec = IDLE_ACTIONS[action];
      const frames = Math.ceil(spec.durationMs / (dt * 1000));
      const gestureTimes =
        action === 'mio-flute-serenade'
          ? [0.35, 0.5]
          : action === 'mio-diary-jot'
            ? [0.18, 0.3, 0.41, 0.455, 0.49, 0.62]
            : [];
      const gestureFrames = new Map(
        gestureTimes.map((progress) => [Math.round(progress * frames), progress]),
      );
      const context = {
        petId: manifest.id,
        hasLookDirections: true,
        availableStates: new Set(asset.clips.keys()),
        side: 1,
      };
      let expression: ReturnType<typeof spec.pose>['expression'];
      let expressionFrames = 0;
      for (let frame = 0; frame <= frames; frame++) {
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
        if (action !== 'mio-flute-serenade' && action !== 'mio-diary-jot') {
          expect(props.flute.visible).toBe(false);
          expect(props.diary.visible).toBe(false);
          expect(props.pen.visible).toBe(false);
        }
        const gestureTime = gestureFrames.get(frame);
        if (gestureTime !== undefined) {
          asset.root.updateMatrixWorld(true);
          const flute = action === 'mio-flute-serenade';
          expect(props.flute.visible).toBe(flute);
          expect(props.diary.visible).toBe(!flute);
          expect(props.pen.visible).toBe(!flute);
          if (flute) {
            expect(fingerCurlDeg('left', 'Index')).toBeGreaterThan(55);
            expect(fingerCurlDeg('right', 'Index')).toBeGreaterThan(60);
            expect(thumbBendDeg('left')).toBeGreaterThan(20);
            expect(thumbBendDeg('right')).toBeGreaterThan(20);
            const fluteBlowhole = new THREE.Vector3(0.125, 0, 0).applyMatrix4(
              props.flute.matrixWorld,
            );
            const tasselRotZ = props.flute.getObjectByName('FluteTassel')!.rotation.z;
            gestures.set(gestureTime, {
              left: handPose('left'),
              right: handPose('right'),
              fluteBlowhole,
              tasselRotZ,
            });
          } else {
            // 右手三指握笔：食指与中指弯曲围握笔杆、无名指/小指收拢入掌、拇指对掌夹持；左手平展托本
            expect(fingerCurlDeg('right', 'Index')).toBeGreaterThan(90);
            expect(fingerCurlDeg('right', 'Middle')).toBeGreaterThan(130);
            expect(fingerCurlDeg('right', 'Ring')).toBeGreaterThan(180);
            expect(fingerCurlDeg('right', 'Little')).toBeGreaterThan(190);
            expect(thumbBendDeg('right')).toBeGreaterThan(30);
            expect(fingerCurlDeg('left', 'Index')).toBeLessThan(35);
            const penNib = new THREE.Vector3(0, 0, 0).applyMatrix4(props.pen.matrixWorld);
            const nibInDiary = penNib.applyMatrix4(props.diary.matrixWorld.clone().invert());
            gestures.set(gestureTime, {
              left: handPose('left'),
              right: handPose('right'),
              nibInDiary,
            });
          }
        }
      }
    }

    const idleDuration = action ? 0.6 : SHARED_VRMA_CLIPS.idle.durationMs / 1000;
    for (let frame = 0; frame <= Math.ceil(idleDuration * fps); frame++) {
      animator.update(dt, { clipId: 'idle' });
      sample(`${fps} FPS ${action ? '淡出' : 'idle'} 第 ${frame + 1} 帧`);
    }
    expect(fingerCurlDeg('right', 'Index')).toBeLessThan(65);
    expect(fingerCurlDeg('right', 'Ring')).toBeLessThan(70);
    expect(props.flute.visible).toBe(false);
    expect(props.diary.visible).toBe(false);
    expect(props.pen.visible).toBe(false);
    return { crossingFrames, firstCrossing, gestures };
  } finally {
    animator.dispose(scene);
    scene.remove(asset.root);
  }
}

it.each(['idle', ...actions] as const)(
  '真实 Mio 蒙皮 %s 在 60 Hz 下保持各部位间隙',
  (clipId) => {
    const { crossingFrames, firstCrossing, gestures } = measure(
      clipId === 'idle' ? undefined : clipId,
    );
    const overlaps = Object.fromEntries(
      pairNames.flatMap((name, i) =>
        crossingFrames[i]
          ? [[name, `${crossingFrames[i]} 帧相交，首次在 ${firstCrossing[i]}`]]
          : [],
      ),
    );
    expect(overlaps).toEqual({});
    if (clipId === 'mio-flute-serenade') {
      for (const { left, right, fluteBlowhole, tasselRotZ } of gestures.values()) {
        const wristSpan = left.wrist.x - right.wrist.x;
        expect(wristSpan).toBeGreaterThan(0.09);
        expect(wristSpan).toBeLessThan(0.15);
        const tilt = THREE.MathUtils.radToDeg(Math.atan2(left.wrist.y - right.wrist.y, wristSpan));
        expect(tilt).toBeGreaterThan(8);
        expect(tilt).toBeLessThan(16);
        expect(left.wrist.y).toBeGreaterThan(0.57);
        expect(left.palm.z).toBeGreaterThan(0.6);
        expect(right.palm.z).toBeLessThan(-0.75);
        expect(Math.abs(fluteBlowhole!.x)).toBeLessThan(0.045);
        expect(fluteBlowhole!.y).toBeGreaterThan(0.57);
        expect(fluteBlowhole!.z).toBeGreaterThan(0.18);
        expect(tasselRotZ!).toBeLessThan(0);
      }
    }
    if (clipId === 'mio-diary-jot') {
      for (const { left, right, nibInDiary } of gestures.values()) {
        expect(left.palm.y).toBeGreaterThan(0.85);
        expect(right.wrist.y - left.wrist.y).toBeGreaterThan(0.05);
        // 笔尖不得穿透书页顶面（局部 y ≈ 0.0155）
        expect(nibInDiary!.y).toBeGreaterThanOrEqual(0.015);
        expect(Math.abs(nibInDiary!.x)).toBeLessThan(0.085);
        expect(Math.abs(nibInDiary!.z)).toBeLessThan(0.06);
      }
      const pen = (u: number) => gestures.get(u)!.right.wrist;
      expect(pen(0.18).y).toBeGreaterThan(pen(0.3).y + 0.008);
      expect(pen(0.3).x - pen(0.41).x).toBeGreaterThan(0.03);
      expect(pen(0.455).y).toBeGreaterThan(pen(0.41).y + 0.008);
      expect(pen(0.49).x - pen(0.62).x).toBeGreaterThan(0.03);
      expect(pen(0.3).z - pen(0.49).z).toBeGreaterThan(0.003);
      // 构思与换行抬笔时笔尖离纸明显高于书写触纸状态
      const nib = (u: number) => gestures.get(u)!.nibInDiary!;
      expect(nib(0.18).y).toBeGreaterThan(nib(0.3).y + 0.01);
      expect(nib(0.455).y).toBeGreaterThan(nib(0.49).y + 0.01);
    }
  },
  30_000,
);
