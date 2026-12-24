import { fullFrame } from '../animation/pet-frame';
import { listen } from '@tauri-apps/api/event';
import { api, observeSnapshot } from '../api';
import { builtinPets, defaultPet } from '../assets/builtin-pets';
import type { AlphaMask } from '../animation/hit-mask';
import type {
  EdgePeekState,
  EdgeSide,
  FrameRect,
  IdleActionId,
  NotificationRecord,
  PetActivityEvent,
  PetDragEndEvent,
  PetDragMoveEvent,
  PetPointerEvent,
  PetSnapshot,
  PetSoundCue,
  Settings,
} from '../types';
import { createActivityScheduler } from './activity-scheduler';
import type { InputPose } from './bubble-layout';
import { ReminderTracker } from './bubble-reminders';
import { createBubbleStack, type BubbleActionPayload } from './bubble-stack';
import { createEdgeDragController } from './edge-drag';
import { IdleMurmurController } from './idle-murmurs';
import { keyId } from './notifications';
import {
  notifySubagentsEnabled,
  type PetBindingContext,
  type PetHandle,
} from './pet-binding-context';
import { PetInteractionController, type PetClickEvent } from './pet-interactions';
import { isSubagentSession } from './reminder';

export { ambientCueForActivity } from './activity-scheduler';
export type { InputPose } from './bubble-layout';

export function alertCueForNotification(record: NotificationRecord): PetSoundCue {
  if (record.kind.type === 'attention') {
    return record.kind.reason === 'approval' ? 'alert_approval' : 'alert_answer';
  }
  if (record.kind.outcome === 'failed') return 'alert_failed';
  if (record.kind.outcome === 'interrupted') return 'alert_interrupted';
  return 'alert_complete';
}

function notificationSoundPriority(record: NotificationRecord): number {
  if (record.kind.type === 'attention') return 5;
  if (record.kind.outcome === 'failed') return 4;
  if (record.kind.outcome === 'interrupted') return 3;
  return 2;
}

/**
 * 把桌宠渲染器接到后端事件：组装气泡管理（bubble-stack）、拖拽与贴边（edge-drag）
 * 和活动调度（activity-scheduler），并负责设置、会话快照与原生事件的订阅。
 */
export function bindReminder(
  canvas: HTMLCanvasElement,
  pet: PetHandle,
  sendPose: (pose: InputPose) => void,
  setFps: (fps: 30 | 60) => void,
  validationState?: string,
  validationFps?: number,
) {
  const ctx: PetBindingContext = {
    canvas,
    pet,
    validationState,
    stopped: false,
    selectedPet: defaultPet.manifest.id,
    petName: defaultPet.manifest.name,
  };
  let change = 0;
  /** 画布在窗口内的上移量。原生端按未上移的定位框坐标上报指针，桌宠按上移后的理解。 */
  let rise = 0;
  const frameHeight = () =>
    (pet.frame ?? fullFrame)(canvas.clientWidth, canvas.clientHeight).height;
  const stops: (() => void)[] = [];
  const interactions = new PetInteractionController();
  const idleMurmurs = new IdleMurmurController();
  const reminders = new ReminderTracker();
  const bubbles = createBubbleStack(ctx, {
    sendPose,
    reminders,
    onInteractionAction: (action, bubbleId) => activity.handleBubbleAction(action, bubbleId),
  });
  const activity = createActivityScheduler(ctx, {
    bubbles,
    edgeState: () => edge.state,
    interactions,
    idleMurmurs,
  });
  const edge = createEdgeDragController(ctx, { activity, interactions });

  function handlePetClick(event: PetClickEvent) {
    if (ctx.stopped) return;
    if (bubbles.hitsBackdrop(event.x, event.y - rise)) return;
    const now = performance.now();
    const wasInteractiveIdle = activity.cancelInteractiveIdle(now);
    if (edge.state.side) {
      edge.handleDockedClick(event, now);
      return;
    }
    activity.handleBodyClick(event, now, wasInteractiveIdle);
  }

  async function preferences(value: Settings) {
    ctx.settings = value;
    const fps = validationFps === 30 || validationFps === 60 ? validationFps : value.fps;
    setFps(fps);
    pet.renderer.setFps(fps);
    activity.sync();
    const petId = value.petId;
    if (ctx.selectedPet === petId) return;
    activity.forgetInteractiveIdle();
    ctx.selectedPet = petId;
    const token = ++change;
    try {
      const asset = builtinPets.get(petId) ?? (await api.asset(petId));
      if (token !== change || ctx.stopped) return;
      await pet.renderer.mount(
        canvas,
        asset.manifest,
        asset.modelUrl,
        asset.animationOverrideUrls,
        asset.poseCorrectives,
      );
      if (token !== change || ctx.stopped) return;
      ctx.petName = asset.manifest.name;
      canvas.setAttribute('aria-label', ctx.petName);
      bubbles.clearPetLoadError();
      activity.sync();
    } catch (e) {
      if (token !== change || ctx.stopped) return;
      await pet.mountDefault();
      if (token !== change || ctx.stopped) return;
      ctx.selectedPet = defaultPet.manifest.id;
      ctx.petName = defaultPet.manifest.name;
      canvas.setAttribute('aria-label', ctx.petName);
      console.error(e);
      bubbles.showPetLoadError();
    }
  }

  function observe(value: PetSnapshot) {
    const previous = ctx.snapshot;
    ctx.snapshot = value;
    reminders.observe(value);
    activity.sync();
    const settings = ctx.settings;
    if (!previous || !settings?.sound) return;
    const known = new Set(previous.notifications.map((n) => n.id));
    const subagentSessions = notifySubagentsEnabled(ctx)
      ? undefined
      : new Set(value.sessions.filter(isSubagentSession).map((s) => keyId(s.key)));
    const freshList = value.notifications.filter(
      (n) =>
        !known.has(n.id) &&
        !n.read &&
        !settings.mutedSources.includes(n.key.source) &&
        (!subagentSessions || !subagentSessions.has(keyId(n.key))) &&
        (n.kind.type === 'turn_ended' || !n.kind.resolved),
    );
    if (freshList.length > 0) {
      freshList.sort(
        (a, b) =>
          notificationSoundPriority(b) - notificationSoundPriority(a) ||
          b.occurredAtMs - a.occurredAtMs,
      );
      const chosen = freshList[0]!;
      void Promise.resolve(api.playAlert(chosen.key.source, alertCueForNotification(chosen))).catch(
        console.error,
      );
    }
  }

  function subscribe(work: Promise<() => void>) {
    void work
      .then((stop) => {
        if (ctx.stopped) stop();
        else stops.push(stop);
      })
      .catch(console.error);
  }

  if (validationState) activity.syncIdleChoreography(performance.now());
  subscribe(
    observeSnapshot(
      api.settingsEvents,
      api.settings,
      (v) => {
        if (!ctx.stopped) void preferences(v).catch(console.error);
      },
      console.error,
    ),
  );
  subscribe(
    observeSnapshot(
      api.snapshots,
      api.snapshot,
      (v) => {
        if (!ctx.stopped) observe(v);
      },
      console.error,
    ),
  );
  subscribe(
    listen<PetClickEvent>('pet:click', (event) =>
      handlePetClick(rise ? { ...event.payload, y: event.payload.y + rise } : event.payload),
    ),
  );
  if (!validationState) {
    subscribe(
      listen<PetPointerEvent>('pet:pointer', (event) => {
        const pointer = event.payload;
        const point = rise
          ? { ...pointer, y: pointer.y + rise, dy: pointer.dy + rise * frameHeight() }
          : pointer;
        edge.trackPointer(point);
        activity.handlePointer(point);
      }),
    );
    subscribe(
      listen<PetDragMoveEvent>('pet:drag-move', (event) => edge.handleDragMove(event.payload)),
    );
    subscribe(
      listen<EdgePeekState>('pet:edge-state', (event) => edge.receive(event.payload)).then(
        (stop) => {
          edge.restore();
          return stop;
        },
      ),
    );
  }
  subscribe(listen<PetDragEndEvent>('pet:drag-end', (event) => edge.handleDragEnd(event.payload)));
  subscribe(
    listen<PetActivityEvent>('pet:activity', (event) =>
      activity.handleActivityEvent(event.payload),
    ),
  );
  subscribe(
    listen<BubbleActionPayload>('pet:bubble-action', (event) =>
      bubbles.handleNativeAction(event.payload),
    ),
  );

  return {
    pose(mask: AlphaMask, frame: FrameRect) {
      bubbles.pose(mask, frame);
    },
    rise(value: number, rest: number) {
      rise = value;
      bubbles.setRise(value, rest);
    },
    /** x/y 为随画面上移的定位框坐标。 */
    click(event: PetClickEvent) {
      handlePetClick(event);
    },
    idleActionStarted(actionId: IdleActionId, timestamp: number) {
      activity.idleActionStarted(actionId, timestamp);
    },
    idleActionEnded(timestamp: number) {
      activity.idleActionEnded(timestamp);
    },
    edgeRecoiled(side: EdgeSide, timestamp: number) {
      edge.handleRecoil(side, timestamp);
    },
    animationEnded(state: string, timestamp: number) {
      activity.animationEnded(state, timestamp);
    },
    stop() {
      ctx.stopped = true;
      edge.stop();
      bubbles.stop();
      activity.stop(performance.now());
      stops.forEach((stop) => stop());
    },
  };
}
