import { api } from '../api';
import { isPetExpressionId } from '../animation/expressions';
import { isIdleActionAvailable } from '../animation/idle-actions';
import { isTaskFeedbackState } from '../animation/task-feedback';
import type {
  EdgePeekState,
  EdgeSide,
  IdleActionId,
  Locomotion,
  PetActivityEvent,
  PetPointerEvent,
  PetSoundCue,
} from '../types';
import type { BubbleStack } from './bubble-stack';
import type { IdleMurmurController } from './idle-murmurs';
import {
  hasUrgentAttention,
  interactionContext,
  isAutonomyActive,
  notifySubagentsEnabled,
  playPetSound,
  type PetBindingContext,
} from './pet-binding-context';
import {
  classifyHitZone,
  idleActionSoundCue,
  type InteractionBubble,
  type InteractionBubbleAction,
  type InteractionOutcome,
  type InteractionStep,
  type PetClickEvent,
  type PetInteractionController,
} from './pet-interactions';
import { presentation } from './reminder';

const MAX_COMPLETED_ANIMATIONS = 2_000;

export function ambientCueForActivity(event: PetActivityEvent): PetSoundCue | undefined {
  if (event.phase === 'end') return undefined;
  const actionCue = event.idleAction && idleActionSoundCue(event.idleAction);
  if (actionCue) return actionCue;
  if (event.state === 'jumping') return 'ambient_hop';
  if (event.state === 'waving') return 'ambient_wave';
  if (event.thought || event.effect) return 'ambient_murmur';
  return undefined;
}

export interface ApplyInteractionOptions {
  fromAction?: boolean;
  fromClick?: boolean;
  sourceBubbleId?: string;
}

export interface ActivitySchedulerDeps {
  bubbles: Pick<
    BubbleStack,
    'render' | 'pushInteraction' | 'pushActivity' | 'closeInteractionBubble' | 'hasEphemeral'
  >;
  /** 贴边状态由贴边拖拽模块持有，活动调度只读取。 */
  edgeState: () => EdgePeekState;
  interactions: PetInteractionController;
  idleMurmurs: IdleMurmurController;
}

export type ActivityScheduler = ReturnType<typeof createActivityScheduler>;

/**
 * 活动调度：在任务状态动画、点击互动动作序列、专属待机动作、DeepSeek 自主活动、
 * 自动待机编排与鼠标反应之间按优先级决定当前播放什么。
 */
export function createActivityScheduler(ctx: PetBindingContext, deps: ActivitySchedulerDeps) {
  const { pet, validationState } = ctx;
  const { bubbles, interactions, idleMurmurs } = deps;
  const completedAnimations = new Set<string>();
  let activeAnimation: { state: string; key: string; fallbackState: string } | undefined;
  let interactionQueue: InteractionStep[] = [];
  let interactionStep: { state: string; timed: boolean } | undefined;
  let interactionStepTimer: ReturnType<typeof setTimeout> | undefined;
  let interactiveIdleAction = false;
  let autonomousActivity: { id: string; state?: string; idleAction?: boolean } | undefined;
  let soundedActivityId: string | undefined;
  let lastTaskKey: string | undefined;
  let lastAttentionKey: string | undefined;
  let desiredState = 'idle';
  let mouseTaskBlocked = false;
  let taskPeek: 'failed' | 'interrupted' | false = false;
  let idleChoreographyEnabled: boolean | undefined;

  function hasUrgentEdgeReminder(): boolean {
    return Boolean(taskPeek) || hasUrgentAttention(ctx);
  }

  function mouseAllowed() {
    return (
      !ctx.stopped &&
      !validationState &&
      !deps.edgeState().dragging &&
      !autonomousActivity &&
      !interactiveIdleAction &&
      !activeAnimation &&
      !mouseTaskBlocked &&
      desiredState === 'idle'
    );
  }

  function syncIdleChoreography(nowMs: number) {
    const enabled =
      !ctx.stopped &&
      !validationState &&
      !deps.edgeState().dragging &&
      !interactionStep &&
      !autonomousActivity &&
      !activeAnimation &&
      desiredState === 'idle';
    const mouseEnabled = mouseAllowed();
    pet.renderer.setMouseReactionEnabled?.(
      mouseEnabled && !interactionStep,
      mouseEnabled && Boolean(interactionStep),
    );
    // 自主活动期间可能有显式动作，只有自动编排条件变化时才通知渲染器。
    if (enabled === idleChoreographyEnabled) return;
    idleChoreographyEnabled = enabled;
    pet.renderer.setIdleChoreographyEnabled?.(enabled, nowMs);
  }

  function clearAutonomousActivity() {
    autonomousActivity = undefined;
    soundedActivityId = undefined;
  }

  function clearInteractionAnimation() {
    if (interactionStepTimer !== undefined) {
      clearTimeout(interactionStepTimer);
      interactionStepTimer = undefined;
    }
    interactionQueue = [];
    interactionStep = undefined;
  }

  /** 互动面板与点击反馈气泡同时计入“有外部发言”，用于压制本地碎碎念。 */
  function showInteractionBubble(
    bubble: InteractionBubble,
    nowMs: number,
    options?: { replacePanel?: boolean; replaceRecentInteraction?: boolean },
  ) {
    bubbles.pushInteraction(bubble, nowMs, options);
    idleMurmurs.noteExternalSpeech(nowMs, isAutonomyActive(ctx));
  }

  function showActivityThought(
    event: PetActivityEvent,
    nowMs: number,
    options?: { fromExternal?: boolean },
  ) {
    if (!event.thought) return;
    if (options?.fromExternal !== false) {
      idleMurmurs.noteExternalSpeech(nowMs, isAutonomyActive(ctx));
    }
    bubbles.pushActivity(event, nowMs);
  }

  function playActivityClip(state: string, nowMs: number, locomotion?: Locomotion): boolean {
    if (isTaskFeedbackState(state)) {
      return pet.renderer.setState(state, nowMs, true, { taskFeedback: false });
    }
    if (locomotion) return pet.renderer.setState(state, nowMs, true, { locomotion });
    return pet.renderer.setState(state, nowMs, true);
  }

  /** 自主活动或其动作片段结束后回到任务状态；没有快照时回到待机。 */
  function resumeTaskState(nowMs: number) {
    if (ctx.snapshot) sync();
    else {
      pet.renderer.setState('idle', nowMs);
      syncIdleChoreography(nowMs);
    }
  }

  function restoreAfterInteraction(timestamp: number) {
    clearInteractionAnimation();
    if (ctx.snapshot) {
      sync();
    } else if (!validationState) {
      pet.renderer.setState('idle', timestamp);
      syncIdleChoreography(timestamp);
    }
  }

  function playNextInteractionStep(nowMs: number) {
    if (ctx.stopped || validationState) {
      clearInteractionAnimation();
      return;
    }
    if (interactionStepTimer !== undefined) {
      clearTimeout(interactionStepTimer);
      interactionStepTimer = undefined;
    }
    while (interactionQueue.length > 0) {
      const next = interactionQueue.shift()!;
      const applied = playActivityClip(next.state, nowMs);
      if (applied === false) continue;
      const timed = next.durationMs !== undefined;
      interactionStep = { state: next.state, timed };
      syncIdleChoreography(nowMs);
      const timeoutMs = timed ? Math.max(100, next.durationMs!) : 4000;
      interactionStepTimer = setTimeout(() => {
        interactionStepTimer = undefined;
        if (ctx.stopped) return;
        playNextInteractionStep(performance.now());
      }, timeoutMs);
      return;
    }
    restoreAfterInteraction(nowMs);
  }

  function playInteractiveIdleAction(
    action: IdleActionId,
    nowMs: number,
    durationMs?: number,
  ): boolean {
    const edge = deps.edgeState();
    if (
      edge.side ||
      edge.dragging ||
      !isIdleActionAvailable(action, ctx.selectedPet) ||
      !pet.renderer.playIdleAction?.(action, nowMs, durationMs)
    )
      return false;
    clearInteractionAnimation();
    clearAutonomousActivity();
    activeAnimation = undefined;
    interactiveIdleAction = true;
    pet.renderer.setState('idle', nowMs);
    syncIdleChoreography(nowMs);
    return true;
  }

  function applyInteraction(
    outcome: InteractionOutcome | undefined,
    nowMs: number,
    options?: ApplyInteractionOptions,
  ) {
    if (!outcome || ctx.stopped) return false;
    const wasAutonomous = Boolean(autonomousActivity);
    const playedIdleAction =
      !validationState &&
      outcome.idleAction !== undefined &&
      playInteractiveIdleAction(outcome.idleAction, nowMs, outcome.idleActionDurationMs);
    if (playedIdleAction && (wasAutonomous || options?.fromAction)) {
      void api.interruptPetActivity().catch(() => {});
    }
    if (!validationState && outcome.sound && (ctx.settings?.interactionSound ?? true)) {
      playPetSound(outcome.sound);
    }
    if (outcome.effect) {
      pet.renderer.triggerInteractionEffect?.(outcome.effect, nowMs);
    }
    if (!validationState && outcome.expression) {
      pet.renderer.setExpression?.(outcome.expression, nowMs, {
        durationMs: outcome.expressionDurationMs,
        priority: 3,
      });
    }
    if (outcome.openNotifications) {
      void api.openNotifications().catch(console.error);
    }
    if (outcome.closeBubble) {
      bubbles.closeInteractionBubble(options?.sourceBubbleId);
    }
    if (!validationState && outcome.steps && outcome.steps.length > 0) {
      interactiveIdleAction = false;
      activeAnimation = undefined;
      interactionQueue = [...outcome.steps];
      playNextInteractionStep(nowMs);
    }
    if (outcome.bubble) {
      showInteractionBubble(outcome.bubble, nowMs, {
        replacePanel: options?.fromAction,
        replaceRecentInteraction: options?.fromClick,
      });
    }
    return playedIdleAction;
  }

  function playAmbientCueOnce(event: PetActivityEvent) {
    const ambientCue = ambientCueForActivity(event);
    if (ambientCue && soundedActivityId !== event.id && (ctx.settings?.ambientSound ?? true)) {
      soundedActivityId = event.id;
      playPetSound(ambientCue);
    }
  }

  function handleActivityEvent(event: PetActivityEvent) {
    if (ctx.stopped || validationState) return;
    const now = performance.now();
    if (event.phase === 'end') {
      // 用户触发专属动作后，旧活动的结束事件可能稍晚到达。
      if (autonomousActivity?.id === event.id) {
        pet.renderer.interruptIdleAction?.(now);
        clearAutonomousActivity();
        if (!interactionStep) resumeTaskState(now);
      }
      return;
    }
    if (event.idleAction && !isIdleActionAvailable(event.idleAction, ctx.selectedPet)) return;
    if (event.id.startsWith('menu-action:') && event.idleAction) {
      if (!playInteractiveIdleAction(event.idleAction, now, event.idleActionDurationMs)) return;
      if (event.thought) showActivityThought(event, now);
      const actionCue = idleActionSoundCue(event.idleAction);
      if (
        (ctx.settings?.ambientSound ?? true) ||
        (actionCue && (ctx.settings?.interactionSound ?? true))
      ) {
        playPetSound(actionCue ?? 'ambient_murmur');
      }
      return;
    }
    const isMenuExpression =
      event.id.startsWith('menu-expression:') && event.expression !== undefined;
    const edge = deps.edgeState();
    if (
      !isMenuExpression &&
      (edge.side ||
        edge.dragging ||
        interactionStep ||
        interactiveIdleAction ||
        hasUrgentAttention(ctx) ||
        activeAnimation ||
        (event.idleAction && desiredState !== 'idle'))
    )
      return;
    // 休息间隔中的纯碎碎念或右键触发的纯表情演示不抢占鼠标视线追踪与待机动作编排。
    if (
      event.phase === 'update' &&
      !event.state &&
      !event.idleAction &&
      (!autonomousActivity || event.expression)
    ) {
      if (event.expression && isPetExpressionId(event.expression)) {
        pet.renderer.setExpression?.(event.expression, now, {
          durationMs: event.expressionDurationMs,
          priority: isMenuExpression ? 4 : 2,
        });
      }
      if (event.effect) {
        pet.renderer.triggerInteractionEffect?.(event.effect, now);
      }
      if (event.thought) {
        showActivityThought(event, now);
      }
      playAmbientCueOnce(event);
      return;
    }
    if (autonomousActivity && autonomousActivity.id !== event.id) {
      if (autonomousActivity.idleAction) pet.renderer.interruptIdleAction?.(now);
      clearAutonomousActivity();
    }
    autonomousActivity = {
      id: event.id,
      state: event.state ?? autonomousActivity?.state,
      idleAction: autonomousActivity?.idleAction,
    };
    syncIdleChoreography(now);
    if (
      event.idleAction &&
      pet.renderer.playIdleAction?.(event.idleAction, now, event.idleActionDurationMs)
    ) {
      autonomousActivity.idleAction = true;
      autonomousActivity.state = undefined;
      pet.renderer.setState('idle', now);
    } else if (event.state) {
      if (autonomousActivity.idleAction) pet.renderer.interruptIdleAction?.(now);
      autonomousActivity.idleAction = false;
      playActivityClip(event.state, now, event.locomotion);
    }
    if (event.expression && isPetExpressionId(event.expression)) {
      pet.renderer.setExpression?.(event.expression, now, {
        durationMs: event.expressionDurationMs,
        priority: 2,
      });
    }
    if (event.effect) {
      if (autonomousActivity.idleAction) {
        pet.renderer.triggerInteractionEffect?.(event.effect, now, true);
      } else {
        pet.renderer.triggerInteractionEffect?.(event.effect, now);
      }
    }
    if (event.thought) {
      showActivityThought(event, now);
    }
    playAmbientCueOnce(event);
  }

  /** 按会话快照推导任务状态动画，并在没有更高优先级活动时切换渲染状态。 */
  function sync() {
    const snapshot = ctx.snapshot;
    if (!snapshot) return;
    const result = presentation(snapshot, ctx.settings?.mutedSources, notifySubagentsEnabled(ctx));
    const now = performance.now();
    const taskKey = JSON.stringify([
      result.state,
      result.animationKey ?? '',
      result.attentionKey ?? result.reminderId ?? '',
    ]);
    const taskChanged = taskKey !== lastTaskKey;
    lastTaskKey = taskKey;
    const restartAttention = Boolean(
      result.attentionKey && lastAttentionKey && result.attentionKey !== lastAttentionKey,
    );
    lastAttentionKey = result.attentionKey;
    const animationCompleted = Boolean(
      result.animationKey && completedAnimations.has(result.animationKey),
    );
    const pendingAnimation = Boolean(result.animationKey && !animationCompleted);
    taskPeek =
      !validationState &&
      pendingAnimation &&
      (result.state === 'failed' || result.state === 'interrupted') &&
      result.state;
    if (!validationState) {
      pet.renderer.setEdgePeekUrgent?.(hasUrgentAttention(ctx) ? 'attention' : taskPeek, now);
    }
    desiredState = animationCompleted ? result.fallbackState : result.state;
    mouseTaskBlocked =
      result.state === 'review' ||
      result.state === 'waiting' ||
      result.state === 'running' ||
      (pendingAnimation && (result.state === 'failed' || result.state === 'interrupted'));
    const urgentTask = result.state === 'review' || result.state === 'waiting' || pendingAnimation;
    if (taskChanged && desiredState !== 'idle') {
      interactiveIdleAction = false;
      pet.renderer.interruptIdleAction?.(now);
      if (urgentTask) clearInteractionAnimation();
      clearAutonomousActivity();
      // 失败、中断和待处理请求的表情与粒子随渲染阶段启动。
      if (!validationState && desiredState === 'waving') {
        pet.renderer.setExpression?.('excited', now, { durationMs: 2600, priority: 3 });
      }
    }
    if (validationState) {
      interactiveIdleAction = false;
      clearInteractionAnimation();
      clearAutonomousActivity();
      activeAnimation = undefined;
      pet.renderer.setState(validationState, now);
    } else if (
      !interactionStep &&
      !interactiveIdleAction &&
      !autonomousActivity?.state &&
      !autonomousActivity?.idleAction
    ) {
      if (animationCompleted) {
        activeAnimation = undefined;
        pet.renderer.setState(result.fallbackState, now);
      } else if (result.animationKey) {
        const restarted =
          activeAnimation !== undefined &&
          activeAnimation.key !== result.animationKey &&
          activeAnimation.state === result.state;
        const applied = restarted
          ? pet.renderer.setState(result.state, now, true)
          : pet.renderer.setState(result.state, now);
        if (applied === false) {
          activeAnimation = undefined;
          desiredState = result.fallbackState;
          pet.renderer.setState(result.fallbackState, now);
        } else {
          activeAnimation = {
            state: result.state,
            key: result.animationKey,
            fallbackState: result.fallbackState,
          };
        }
      } else {
        activeAnimation = undefined;
        if (restartAttention) pet.renderer.setState(result.state, now, true);
        else pet.renderer.setState(result.state, now);
      }
    }
    syncIdleChoreography(now);
    bubbles.render();
  }

  return {
    sync,
    syncIdleChoreography,
    applyInteraction,
    hasUrgentEdgeReminder,
    hasTaskPeek(): boolean {
      return Boolean(taskPeek);
    },
    /** 是否有互动、专属待机动作或自主活动正在占用桌宠。 */
    isBusy(): boolean {
      return Boolean(autonomousActivity || interactionStep || interactiveIdleAction);
    },
    /** 贴边或开始拖拽时立即打断当前互动与自主活动。 */
    interruptForEdge(nowMs: number) {
      interactiveIdleAction = false;
      clearAutonomousActivity();
      restoreAfterInteraction(nowMs);
    },
    /** 切换宠物时旧模型的专属待机动作不再有效。 */
    forgetInteractiveIdle() {
      interactiveIdleAction = false;
    },
    /** 任何点击都会先打断正在播放的专属待机动作，返回此前是否在播放。 */
    cancelInteractiveIdle(nowMs: number): boolean {
      const was = interactiveIdleAction;
      interactiveIdleAction = false;
      pet.renderer.interruptIdleAction?.(nowMs);
      return was;
    },
    /** 未贴边时点击桌宠本体：打断自主活动并按部位生成互动。 */
    handleBodyClick(event: PetClickEvent, nowMs: number, wasInteractiveIdle: boolean) {
      const wasAutonomous = Boolean(autonomousActivity);
      if (wasAutonomous) {
        clearAutonomousActivity();
        void api.interruptPetActivity().catch(() => {});
      }
      const playedIdleAction = applyInteraction(
        interactions.handleClick(event, nowMs, interactionContext(ctx)),
        nowMs,
        { fromClick: true },
      );
      if ((wasAutonomous || wasInteractiveIdle) && !interactionStep && !playedIdleAction) {
        restoreAfterInteraction(nowMs);
      }
      if (mouseAllowed()) pet.renderer.handlePointerClick?.({ x: event.x, y: event.y }, nowMs);
    },
    /** 松手后打断待机与自主活动，并在没有紧急提醒时播放落地互动。 */
    afterDragEnd(edge: EdgeSide | null | undefined, nowMs: number, moved = true, dizzy = false) {
      const wasInteractiveIdle = interactiveIdleAction;
      interactiveIdleAction = false;
      pet.renderer.interruptIdleAction?.(nowMs);
      const wasAutonomous = Boolean(autonomousActivity);
      clearAutonomousActivity();
      if (validationState || hasUrgentEdgeReminder()) return;
      applyInteraction(
        interactions.handleDragEnd(nowMs, interactionContext(ctx), edge, moved, dizzy),
        nowMs,
      );
      if ((wasAutonomous || wasInteractiveIdle) && !interactionStep) restoreAfterInteraction(nowMs);
    },
    handlePointer(event: PetPointerEvent) {
      const edge = deps.edgeState();
      if (ctx.stopped || edge.dragging || (!edge.side && (!mouseAllowed() || interactionStep)))
        return;
      const zone =
        !edge.side && event.hoveringPet && !event.hoveringBubble
          ? (pet.renderer.hitZoneAt?.(event.x, event.y) ?? classifyHitZone(event.x, event.y))
          : undefined;
      const sound = pet.renderer.handlePointer?.(event, zone, performance.now());
      if (sound && (ctx.settings?.interactionSound ?? true)) {
        playPetSound(sound);
      }
    },
    handleActivityEvent,
    handleBubbleAction(action: InteractionBubbleAction, bubbleId: string) {
      const now = performance.now();
      applyInteraction(interactions.handleAction(action, now, interactionContext(ctx)), now, {
        fromAction: true,
        sourceBubbleId: bubbleId,
      });
    },
    idleActionStarted(actionId: IdleActionId, timestamp: number) {
      if (
        ctx.stopped ||
        validationState ||
        interactionStep ||
        autonomousActivity ||
        activeAnimation ||
        hasUrgentAttention(ctx) ||
        desiredState !== 'idle'
      ) {
        return;
      }
      const actionCue = idleActionSoundCue(actionId);
      const murmur = idleMurmurs.trySpeak(actionId, ctx.selectedPet, timestamp, {
        autonomyActive: isAutonomyActive(ctx),
        hasVisibleEphemeral: bubbles.hasEphemeral(),
      });
      if (murmur) {
        showActivityThought(
          {
            id: 'idle-murmur',
            phase: 'update',
            thought: murmur.text,
            thoughtDurationMs: murmur.durationMs,
          },
          timestamp,
          { fromExternal: false },
        );
      }
      if ((actionCue || murmur) && (ctx.settings?.ambientSound ?? true)) {
        playPetSound(actionCue ?? 'ambient_murmur');
      }
    },
    idleActionEnded(timestamp: number) {
      if (ctx.stopped || !interactiveIdleAction) return;
      interactiveIdleAction = false;
      restoreAfterInteraction(timestamp);
    },
    animationEnded(state: string, timestamp: number) {
      if (ctx.stopped || validationState) return;
      if (interactionStep && !interactionStep.timed && interactionStep.state === state) {
        playNextInteractionStep(timestamp);
        return;
      }
      if (autonomousActivity && autonomousActivity.state === state) {
        autonomousActivity.state = undefined;
        resumeTaskState(timestamp);
        return;
      }
      if (!activeAnimation || activeAnimation.state !== state) return;
      const finished = activeAnimation;
      activeAnimation = undefined;
      completedAnimations.add(finished.key);
      if (completedAnimations.size > MAX_COMPLETED_ANIMATIONS) {
        const oldest = completedAnimations.values().next().value;
        if (oldest !== undefined) completedAnimations.delete(oldest);
      }
      desiredState = finished.fallbackState;
      mouseTaskBlocked = finished.fallbackState !== 'idle';
      if (state === taskPeek) {
        taskPeek = false;
        pet.renderer.setEdgePeekUrgent?.(false, timestamp);
      }
      pet.renderer.setState(finished.fallbackState, timestamp);
      syncIdleChoreography(timestamp);
    },
    stop(nowMs: number) {
      clearInteractionAnimation();
      clearAutonomousActivity();
      idleMurmurs.reset();
      pet.renderer.interruptIdleAction?.(nowMs);
      syncIdleChoreography(nowMs);
    },
  };
}
