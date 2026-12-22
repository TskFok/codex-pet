import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { VrmClipId } from '../../assets/animations';
import { builtinPets } from '../../assets/builtin-pets';
import type { IdleActionId } from '../../types';
import { IDLE_ACTIONS, IdleChoreographer, petExclusiveIdleActions } from '../idle-actions';
import { VrmAnimator } from './vrm-animator';
import { loadVrmAsset } from './vrm-loader';
import { mockVrmAssetFetch } from './vrm-test-fixture';

const manifest = builtinPets.get('deep-3d')!.manifest;
const dt = 1 / 60;

beforeAll(() => mockVrmAssetFetch());
afterAll(() => vi.unstubAllGlobals());

it('真实 deepseek 裙摆在静止时不偏折，切换动作时不突然甩动', async () => {
  const asset = await loadVrmAsset(manifest, 'model:deep-3d');
  const scene = new THREE.Scene();
  scene.add(asset.root);
  const animator = new VrmAnimator(asset, manifest, scene);

  try {
    const skirt = [...asset.vrm.springBoneManager!.joints]
      .filter(({ bone }) => bone.name.startsWith('skirt_'))
      .map(({ bone }) => ({ bone, rest: bone.quaternion.clone(), last: bone.quaternion.clone() }));
    expect(skirt).toHaveLength(16);
    const springGroups = ['tail_', 'hair_', 'ahoge_'].map((prefix) =>
      [...asset.vrm.springBoneManager!.joints]
        .filter(({ bone }) => bone.name.startsWith(prefix))
        .map(({ bone }) => bone),
    );

    for (let frame = 0; frame < 60; frame++) {
      asset.vrm.update(dt);
      for (const { bone, rest } of skirt) {
        expect(THREE.MathUtils.radToDeg(rest.angleTo(bone.quaternion)), bone.name).toBeLessThan(5);
      }
    }

    const deepActions = petExclusiveIdleActions(manifest.id);
    const choreography = new IdleChoreographer(() => 0);
    const options = {
      enabled: true,
      hasLookDirections: true,
      availableStates: new Set(asset.clips.keys()),
      petId: manifest.id,
    };
    const phases: { clipId: VrmClipId; frames: number; action?: IdleActionId }[] = [
      ...(
        ['idle', 'running', 'sit-enter', 'sit-idle', 'work-typing', 'work-exit', 'idle'] as const
      ).map((clipId) => ({ clipId, frames: 90 })),
      ...deepActions.flatMap((action) => [
        {
          clipId: 'idle' as const,
          action,
          frames: Math.ceil(IDLE_ACTIONS[action].durationMs / 1000 / dt),
        },
        { clipId: 'idle' as const, frames: 36 },
      ]),
    ];
    for (const { clipId, frames, action } of phases) {
      if (action) choreography.triggerAction(action, 0);
      for (let frame = 0; frame < frames; frame++) {
        const pose = action ? choreography.update(frame * dt * 1000, options) : undefined;
        animator.update(dt, {
          clipId: pose?.clipId ?? clipId,
          clipProgress: pose?.progress,
          inertiaX: pose?.inertiaX,
          inertiaY: pose?.inertiaY,
          lookX: pose?.lookX,
          lookY: pose?.lookY,
          lookActive: pose?.lookX !== undefined || pose?.lookY !== undefined,
          expression: pose?.expression,
        });
        for (const { bone, rest, last } of skirt) {
          const angle = THREE.MathUtils.radToDeg(rest.angleTo(bone.quaternion));
          const step = THREE.MathUtils.radToDeg(last.angleTo(bone.quaternion));
          expect(angle, `${action ?? clipId} 帧 ${frame} ${bone.name}`).toBeLessThan(15);
          expect(step, `${action ?? clipId} 帧 ${frame} ${bone.name}`).toBeLessThan(8);
          last.copy(bone.quaternion);
        }
      }
    }
    // 固定在同一舞姿，只反转惯性，确认鲸尾、长发和呆毛确实随洋流摆动。
    for (let frame = 0; frame < 60; frame++) {
      animator.update(dt, { clipId: 'deep-tail-boogie', clipProgress: 0.5, inertiaX: 0.7 });
    }
    const poses = springGroups.map((group) => group.map((bone) => bone.quaternion.clone()));
    for (let frame = 0; frame < 60; frame++) {
      animator.update(dt, { clipId: 'deep-tail-boogie', clipProgress: 0.5, inertiaX: -0.7 });
    }
    for (const [index, group] of springGroups.entries()) {
      const angles = group.map((bone, i) =>
        THREE.MathUtils.radToDeg(poses[index]![i]!.angleTo(bone.quaternion)),
      );
      expect(Math.max(...angles), group[0]?.name).toBeGreaterThan(0.5);
    }
    // 拖拽方向反转时裙摆仍会响应惯性。
    for (let frame = 0; frame < 60; frame++)
      animator.update(dt, { clipId: 'drag-dangle', inertiaX: 1 });
    const dragPose = skirt.map(({ bone }) => bone.quaternion.clone());
    for (let frame = 0; frame < 60; frame++)
      animator.update(dt, { clipId: 'drag-dangle', inertiaX: -1 });
    const swing = Math.max(
      ...skirt.map(({ bone }, i) =>
        THREE.MathUtils.radToDeg(dragPose[i]!.angleTo(bone.quaternion)),
      ),
    );
    expect(swing).toBeGreaterThan(0.1);
    expect(swing).toBeLessThan(15);
  } finally {
    animator.dispose(scene);
    asset.dispose();
  }
}, 30_000);
