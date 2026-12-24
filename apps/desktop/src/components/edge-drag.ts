import { api } from '../api';
import type {
  EdgePeekState,
  EdgeSide,
  PetDragEndEvent,
  PetDragMoveEvent,
  PetPointerEvent,
} from '../types';
import type { ActivityScheduler } from './activity-scheduler';
import { petIdentity, playPetSound, type PetBindingContext } from './pet-binding-context';
import type { PetClickEvent, PetInteractionController } from './pet-interactions';

export interface EdgeDragDeps {
  activity: Pick<
    ActivityScheduler,
    | 'isBusy'
    | 'interruptForEdge'
    | 'syncIdleChoreography'
    | 'applyInteraction'
    | 'hasTaskPeek'
    | 'hasUrgentEdgeReminder'
    | 'afterDragEnd'
  >;
  interactions: PetInteractionController;
}

export type EdgeDragController = ReturnType<typeof createEdgeDragController>;

/**
 * 拖拽与贴边：同步原生窗口的贴边/拖拽状态，处理贴边时的单击惊跳、双击脱离、
 * 捉迷藏换位与回缩互动，并在松手时把落点交给活动调度。
 */
export function createEdgeDragController(ctx: PetBindingContext, deps: EdgeDragDeps) {
  const { pet, validationState } = ctx;
  const { interactions } = deps;
  let edgeState: EdgePeekState = { side: null, dragging: false };
  let edgeRevision = 0;
  let undocking = false;
  let pointer: Pick<PetPointerEvent, 'x' | 'y'> | undefined;
  let edgeRepositionTimer: ReturnType<typeof setTimeout> | undefined;
  let edgeRepositionDirection = 1;

  function clearEdgeRepositionTimer() {
    if (edgeRepositionTimer !== undefined) {
      clearTimeout(edgeRepositionTimer);
      edgeRepositionTimer = undefined;
    }
  }

  function applyEdgeState(next: EdgePeekState) {
    if (ctx.stopped || validationState) return;
    const entered = next.side !== null && edgeState.side === null;
    const dragChanged = next.dragging !== edgeState.dragging;
    const startedDrag = next.dragging && !edgeState.dragging;
    if (!next.side || next.dragging) {
      clearEdgeRepositionTimer();
    }
    edgeState = next;
    const now = performance.now();
    if (startedDrag) pet.renderer.setDragGrip?.(pointer);
    pet.renderer.setEdgePeek?.(next, now);
    if (startedDrag) {
      const lift = pet.renderer.getDragLift?.();
      if (lift) void Promise.resolve(api.reportDragLift(lift)).catch(console.error);
    }
    if ((entered || startedDrag) && deps.activity.isBusy()) {
      deps.activity.interruptForEdge(now);
    } else if (dragChanged) {
      deps.activity.syncIdleChoreography(now);
    }
  }

  function undock() {
    clearEdgeRepositionTimer();
    undocking = true;
    void api
      .undockPetEdge()
      .then((moved) => {
        if (!moved || ctx.stopped || edgeState.dragging) return;
        const time = performance.now();
        deps.activity.applyInteraction(
          interactions.handleEdgeUndock(time, petIdentity(ctx)),
          time,
          { fromClick: true },
        );
      })
      .catch(console.error)
      .finally(() => {
        undocking = false;
      });
  }

  function catchPeek(event: PetClickEvent, now: number) {
    const stage = pet.renderer.triggerEdgePeekCaught
      ? pet.renderer.triggerEdgePeekCaught(now)
      : (pet.renderer.triggerEdgePeekStartle?.(now), 'startle' as const);
    deps.activity.applyInteraction(
      interactions.handleEdgeClick(event, now, petIdentity(ctx), stage),
      now,
      { fromClick: true },
    );
    clearEdgeRepositionTimer();
    if (stage === 'startle' && !validationState && !deps.activity.hasUrgentEdgeReminder()) {
      // 捉迷藏彩蛋：被点中惊跳缩回后，偷偷沿着当前屏幕侧边换个高度继续藏
      const dockedSide = edgeState.side;
      const deltaY = edgeRepositionDirection * (120 + Math.round(Math.random() * 50));
      edgeRepositionDirection *= -1;
      edgeRepositionTimer = setTimeout(() => {
        edgeRepositionTimer = undefined;
        if (
          ctx.stopped ||
          undocking ||
          edgeState.dragging ||
          edgeState.side !== dockedSide ||
          deps.activity.hasUrgentEdgeReminder()
        ) {
          return;
        }
        void Promise.resolve(api.repositionPetEdge(deltaY)).catch(() => {});
      }, 380);
    }
  }

  return {
    get state(): EdgePeekState {
      return edgeState;
    },
    /** 原生窗口推送的贴边状态。 */
    receive(next: EdgePeekState) {
      edgeRevision++;
      applyEdgeState(next);
    },
    /** 订阅建立后补读一次当前状态；期间若已收到推送则以推送为准。 */
    restore() {
      const revision = edgeRevision;
      if (ctx.stopped) return;
      void api
        .getEdgeState()
        .then((state) => {
          if (revision === edgeRevision) applyEdgeState(state);
        })
        .catch(console.error);
    },
    /** 贴边时的点击：双击脱离边缘，单击触发惊跳或被捉住的反应。 */
    handleDockedClick(event: PetClickEvent, now: number) {
      if (edgeState.dragging || undocking) return;
      if ((event.clickCount ?? 1) >= 2) {
        undock();
      } else if (!deps.activity.hasTaskPeek()) {
        catchPeek(event, now);
      }
    },
    /** 窗口随鼠标移动，按下前后的指针位置（画布坐标）就是整个拖拽过程中的抓取点。 */
    trackPointer({ x, y }: PetPointerEvent) {
      pointer = { x, y };
    },
    handleDragMove(event: PetDragMoveEvent) {
      if (ctx.stopped || validationState) return;
      const dizzied = pet.renderer.handleDragMove?.(event, performance.now());
      if (dizzied && (ctx.settings?.interactionSound ?? true)) playPetSound('dizzy');
    },
    handleDragEnd(event: PetDragEndEvent | undefined) {
      if (ctx.stopped) return;
      const nextEdge = event?.edge !== undefined ? event.edge : edgeState.side;
      if (edgeState.side !== nextEdge || edgeState.dragging) {
        edgeRevision++;
        applyEdgeState({ ...edgeState, side: nextEdge, dragging: false });
      }
      const now = performance.now();
      const dizzy = pet.renderer.takeDragDizzy?.(now) ?? false;
      deps.activity.afterDragEnd(event?.edge, now, event?.moved, dizzy);
    },
    handleRecoil(side: EdgeSide, timestamp: number) {
      if (
        ctx.stopped ||
        validationState ||
        edgeState.dragging ||
        edgeState.side !== side ||
        deps.activity.hasUrgentEdgeReminder()
      ) {
        return;
      }
      const outcome = interactions.handleEdgeRecoil(side, timestamp, petIdentity(ctx));
      if (outcome) {
        deps.activity.applyInteraction(outcome, timestamp);
      }
    },
    stop() {
      clearEdgeRepositionTimer();
    },
  };
}
