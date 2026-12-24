import { fullFrame } from '../animation/pet-frame';
import { api } from '../api';
import { raiseMask, type AlphaMask } from '../animation/hit-mask';
import type { FrameRect, PetActivityEvent, SessionKey } from '../types';
import {
  OVERFLOW_EPSILON_PX,
  bubbleRoom,
  doesStackOverflow,
  measureBubbleHitAreas,
  placeBubblesBelow,
  selectVisibleBubbles,
  type BubbleAction,
  type BubbleInput,
  type BubbleKind,
  type InputPose,
  type Pose,
  type RenderBubble,
} from './bubble-layout';
import type { ReminderTracker } from './bubble-reminders';
import { createNavigation } from './navigation';
import { keyId } from './notifications';
import { notifySubagentsEnabled, type PetBindingContext } from './pet-binding-context';
import {
  INTERACTION_ACTION_LABELS,
  type InteractionBubble,
  type InteractionBubbleAction,
} from './pet-interactions';
import { presentation, withBubbles } from './reminder';
import { DEFAULT_BUBBLE_AUTO_CLOSE_SECONDS } from './settings';
import { EphemeralBubbleQueue } from './ephemeral-bubbles';

interface BubbleView {
  id: string;
  element: HTMLElement;
  title: HTMLElement;
  detail: HTMLElement;
  close: HTMLButtonElement;
  controls: HTMLDivElement;
  controlsKey?: string;
}

export interface BubbleActionPayload {
  stamp: number;
  bubble?: number;
  action: BubbleAction;
}

export interface BubbleStackDeps {
  sendPose: (pose: InputPose) => void;
  reminders: ReminderTracker;
  /** 互动面板中的操作按钮被点击（DOM 或原生命中转发）。 */
  onInteractionAction: (action: InteractionBubbleAction, bubbleId: string) => void;
}

const PET_LOAD_ERROR_ID = 'pet-load-error';
const MAX_VISIBLE_BUBBLES = 4;

export type BubbleStack = ReturnType<typeof createBubbleStack>;

/**
 * 气泡管理：任务提醒、互动面板、自主发言与加载错误气泡的叠放、裁剪、自动关闭，
 * 以及把气泡热区与按钮位置合并进宠物掩码发布给原生窗口。
 */
export function createBubbleStack(ctx: PetBindingContext, deps: BubbleStackDeps) {
  const { canvas } = ctx;
  const frameIn = ctx.pet.frame ?? fullFrame;
  const { reminders } = deps;
  const stackEl = document.createElement('div');
  stackEl.className = 'bubble-stack';
  stackEl.hidden = true;
  document.body.append(stackEl);
  const closeAllButton = document.createElement('button');
  closeAllButton.type = 'button';
  closeAllButton.className = 'bubble-close-all';
  closeAllButton.dataset.action = 'close_all';
  closeAllButton.setAttribute('aria-label', '关闭全部气泡');
  closeAllButton.title = '关闭全部气泡';
  closeAllButton.hidden = true;
  closeAllButton.onclick = () => dismissAllBubbles();
  const observer = new ResizeObserver(() => handleBubbleLayoutChange());
  observer.observe(canvas);
  observer.observe(stackEl);
  observer.observe(closeAllButton);

  let base: Pose | undefined,
    rects: FrameRect[] = [],
    measuredSize: { width: number; height: number } | undefined,
    merged = new WeakMap<AlphaMask, AlphaMask>(),
    raised = new WeakMap<AlphaMask, AlphaMask>();
  let input: BubbleInput | undefined;
  let stamp = 0;
  let targetChanged = false;
  let bubbleOrder = 0;
  let renderedIds: string[] = [];
  let renderedTotalCount = 0;
  let lastEntriesSignature = '';
  let lastFitHeight = 0;
  /** 画面在窗口内的上移量及其将要停下的值，气泡按后者布局。 */
  let rise = 0;
  let restRise = 0;
  let below = false;
  const views = new Map<string, BubbleView>();
  const reminderOrder = new Map<string, number>();
  const reminderAutoCloseTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; durationMs: number }
  >();
  let petLoadErrorOrder: number | undefined;
  const ephemeralBubbles = new EphemeralBubbleQueue({
    nextOrder: () => ++bubbleOrder,
    isStopped: () => ctx.stopped,
    onExpired: () => renderStack(true),
  });

  // ---- 窗口内的布局 ----

  /** 画布未随桌宠上移时在页面中的范围，即整个窗口。 */
  function windowBox() {
    const box = canvas.getBoundingClientRect();
    if (!box) return undefined;
    const { left, top, width, height } = box;
    return { left, top: top + rise * frameIn(width, height).height, width, height };
  }

  /** 定位框在页面中的范围，气泡只在其中排布。 */
  function frameBox() {
    const box = windowBox();
    if (!box) return undefined;
    const frame = frameIn(box.width, box.height);
    return { ...frame, left: box.left + frame.x, top: box.top + frame.y };
  }

  /** 气泡布局可用的高度，变大时可以多显示几个。 */
  function fitHeight(): number {
    return (frameBox()?.height ?? 0) * bubbleRoom(restRise, below);
  }

  /** 画面还在移向停下的位置，此时气泡跟着平移，不按越界处理。 */
  function inTransit(): boolean {
    return Math.abs(rise - restRise) > 0.002;
  }

  function setRise(value: number, rest: number) {
    if (value === rise && rest === restRise) return;
    const wasInTransit = inTransit();
    rise = value;
    restRise = rest;
    below = placeBubblesBelow(rest, below);
    stackEl.classList.toggle('is-below', below);
    const frameVh = 100 * frameIn(1, 1).height;
    stackEl.style.setProperty('--pet-rise', `${rest * frameVh}vh`);
    stackEl.style.setProperty('--pet-transit', `${(rest - value) * frameVh}vh`);
    merged = new WeakMap();
    raised = new WeakMap();
    if (wasInTransit && !inTransit()) renderStack(false, true);
    else handleBubbleLayoutChange(true);
  }

  // ---- 短暂气泡（互动面板与自主发言） ----

  function pushInteractionBubble(
    bubble: InteractionBubble,
    nowMs: number,
    options?: { replacePanel?: boolean; replaceRecentInteraction?: boolean },
  ) {
    ephemeralBubbles.pushInteraction(bubble, nowMs, options);
    renderStack(true);
  }

  function pushActivityBubble(event: PetActivityEvent, nowMs: number) {
    const thought = event.thought;
    if (!thought) return;
    ephemeralBubbles.pushActivity({ ...event, thought }, ctx.petName, nowMs);
    renderStack(true);
  }

  /** 关闭触发互动的气泡；未指明来源时关闭当前互动面板。 */
  function closeInteractionBubble(sourceBubbleId?: string) {
    const id = sourceBubbleId ?? ephemeralBubbles.panel()?.id;
    if (id !== undefined && ephemeralBubbles.remove(id)) renderStack(true);
  }

  // ---- 任务提醒自动关闭 ----

  function resolveReminderAutoCloseMs(): number {
    const seconds = ctx.settings?.bubbleAutoCloseSeconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds)) {
      return seconds <= 0 ? 0 : Math.round(seconds * 1000);
    }
    return DEFAULT_BUBBLE_AUTO_CLOSE_SECONDS * 1000;
  }

  function clearReminderAutoCloseTimer(id: string) {
    const entry = reminderAutoCloseTimers.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    reminderAutoCloseTimers.delete(id);
  }

  function clearAllReminderAutoCloseTimers() {
    for (const entry of reminderAutoCloseTimers.values()) {
      clearTimeout(entry.timer);
    }
    reminderAutoCloseTimers.clear();
  }

  function autoDismissReminder(id: string) {
    clearReminderAutoCloseTimer(id);
    if (ctx.stopped || reminders.isDismissed(id)) return;
    reminders.dismiss([id]);
    reminderOrder.delete(id);
    renderStack(true);
  }

  function scheduleReminderAutoClose(id: string, durationMs: number) {
    clearReminderAutoCloseTimer(id);
    if (ctx.stopped || durationMs <= 0) return;
    const timer = setTimeout(() => {
      reminderAutoCloseTimers.delete(id);
      autoDismissReminder(id);
    }, durationMs);
    reminderAutoCloseTimers.set(id, { timer, durationMs });
  }

  function refreshReminderAutoClose(id: string) {
    if (ctx.stopped) return;
    const autoCloseMs = resolveReminderAutoCloseMs();
    if (autoCloseMs <= 0) return;
    if (!renderedIds.includes(id)) return;
    if (views.get(id)?.element.dataset.bubbleKind !== 'reminder') return;
    scheduleReminderAutoClose(id, autoCloseMs);
  }

  function syncReminderAutoCloseTimers(visible: readonly RenderBubble[]) {
    const autoCloseMs = resolveReminderAutoCloseMs();
    if (ctx.stopped || autoCloseMs <= 0) {
      clearAllReminderAutoCloseTimers();
      return;
    }
    const visibleReminderIds = new Set<string>();
    for (const entry of visible) {
      if (entry.kind === 'reminder') visibleReminderIds.add(entry.id);
    }
    for (const id of Array.from(reminderAutoCloseTimers.keys())) {
      if (!visibleReminderIds.has(id)) {
        clearReminderAutoCloseTimer(id);
      }
    }
    for (const entry of visible) {
      if (entry.kind !== 'reminder') continue;
      const existing = reminderAutoCloseTimers.get(entry.id);
      if (existing && existing.durationMs === autoCloseMs) continue;
      scheduleReminderAutoClose(entry.id, autoCloseMs);
    }
  }

  // ---- 关闭 ----

  function dismissBubble(id: string, kind: BubbleKind, key?: SessionKey) {
    if (kind === 'error') {
      petLoadErrorOrder = undefined;
      renderStack(true);
      return;
    }
    if (kind === 'interaction' || kind === 'activity') {
      if (ephemeralBubbles.remove(id)) {
        renderStack(true);
      }
      return;
    }
    clearReminderAutoCloseTimer(id);
    reminders.dismiss([id]);
    reminderOrder.delete(id);
    renderStack(true);
    if (key) {
      void Promise.resolve(api.markRead(key)).catch(console.error);
    }
  }

  function dismissAllBubbles() {
    const reminderIds: string[] = [];
    const keysToMarkRead: SessionKey[] = [];
    const seenKeys = new Set<string>();
    if (ctx.snapshot) {
      const result = presentation(
        ctx.snapshot,
        ctx.settings?.mutedSources,
        notifySubagentsEnabled(ctx),
      );
      for (const item of result.reminders) {
        if (reminders.isEligible(item)) {
          reminderIds.push(item.reminderId);
          const sid = keyId(item.key);
          if (!seenKeys.has(sid)) {
            seenKeys.add(sid);
            keysToMarkRead.push(item.key);
          }
        }
        reminderOrder.delete(item.reminderId);
      }
    }
    if (reminderIds.length > 0) {
      reminders.dismiss(reminderIds);
    }
    petLoadErrorOrder = undefined;
    clearAllReminderAutoCloseTimers();
    ephemeralBubbles.clear();
    renderStack(true);
    if (keysToMarkRead.length === 1) {
      void Promise.resolve(api.markRead(keysToMarkRead[0]!)).catch(console.error);
    } else if (keysToMarkRead.length > 1) {
      void Promise.resolve(api.markReadMany(keysToMarkRead)).catch(console.error);
    }
  }

  // ---- 渲染 ----

  function collectBubbleEntries(): RenderBubble[] {
    const entries: RenderBubble[] = [];
    const activeReminderIds = new Set<string>();
    if (ctx.snapshot) {
      const result = presentation(
        ctx.snapshot,
        ctx.settings?.mutedSources,
        notifySubagentsEnabled(ctx),
      );
      const eligible = result.reminders.filter(reminders.isEligible);
      const fresh = eligible
        .filter((item) => !reminderOrder.has(item.reminderId))
        .sort((a, b) => a.lastEventAtMs - b.lastEventAtMs || a.rank - b.rank);
      for (const item of fresh) {
        reminderOrder.set(item.reminderId, ++bubbleOrder);
      }
      for (const item of eligible) {
        activeReminderIds.add(item.reminderId);
        entries.push({
          id: item.reminderId,
          kind: 'reminder',
          title: item.title,
          detail: item.detail,
          order: reminderOrder.get(item.reminderId)!,
          rank: item.rank,
          key: item.key,
        });
      }
    }
    for (const knownId of Array.from(reminderOrder.keys())) {
      if (!activeReminderIds.has(knownId)) reminderOrder.delete(knownId);
    }
    if (petLoadErrorOrder !== undefined) {
      entries.push({
        id: PET_LOAD_ERROR_ID,
        kind: 'error',
        title: '无法加载所选桌宠',
        detail: '请在设置中重新选择宠物',
        order: petLoadErrorOrder,
        rank: 6,
      });
    }
    for (const item of ephemeralBubbles.list()) {
      entries.push({
        id: item.id,
        kind: item.kind,
        title: item.title,
        detail: item.detail,
        order: item.order,
        rank: item.actions.length > 0 ? 2 : 1,
        actions: item.actions,
      });
    }
    return entries;
  }

  function createBubbleView(id: string): BubbleView {
    const element = document.createElement('aside');
    element.className = 'bubble';
    element.dataset.bubbleId = id;
    const header = document.createElement('div');
    header.className = 'bubble-header';
    const title = document.createElement('strong');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'bubble-close';
    close.dataset.action = 'close';
    close.setAttribute('aria-label', '关闭提示框');
    close.title = '关闭';
    close.textContent = '×';
    header.append(title, close);
    const detail = document.createElement('span');
    detail.className = 'bubble-detail';
    const controls = document.createElement('div');
    controls.className = 'bubble-controls';
    element.append(header, detail, controls);
    observer.observe(element);
    return { id, element, title, detail, close, controls };
  }

  function mountControls(view: BubbleView, entry: RenderBubble) {
    if (entry.kind === 'reminder' && entry.key) {
      const controlsKey = `nav:${keyId(entry.key)}`;
      view.element.classList.toggle('has-actions', true);
      if (view.controlsKey !== controlsKey) {
        view.controlsKey = controlsKey;
        view.controls.replaceChildren(
          createNavigation(
            document,
            entry.key,
            {
              open: (key, intent) => {
                refreshReminderAutoClose(entry.id);
                return api.openSession(key, intent);
              },
              copy: (key) => {
                refreshReminderAutoClose(entry.id);
                return api.copySession(key);
              },
            },
            true,
            () => {
              refreshReminderAutoClose(entry.id);
              handleBubbleLayoutChange();
            },
          ),
        );
      }
    } else if (entry.actions && entry.actions.length > 0) {
      const controlsKey = `interaction:${entry.actions.join(',')}`;
      view.element.classList.toggle('has-actions', true);
      if (view.controlsKey !== controlsKey) {
        view.controlsKey = controlsKey;
        const bar = document.createElement('div');
        bar.className = 'actions';
        for (const action of entry.actions) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.action = action;
          button.textContent = INTERACTION_ACTION_LABELS[action];
          button.onclick = () => {
            if (ctx.stopped) return;
            deps.onInteractionAction(action, entry.id);
          };
          bar.append(button);
        }
        view.controls.replaceChildren(bar);
      }
    } else {
      view.element.classList.toggle('has-actions', false);
      if (view.controlsKey !== undefined) {
        view.controlsKey = undefined;
        view.controls.replaceChildren();
      }
    }
  }

  function mountVisibleBubbles(visible: readonly RenderBubble[], totalCount: number) {
    const visibleSet = new Set(visible.map((entry) => entry.id));
    const showCloseAll = totalCount > 1;

    for (const [id, view] of Array.from(views.entries())) {
      if (!visibleSet.has(id)) {
        observer.unobserve?.(view.element);
        view.element.remove();
        views.delete(id);
      }
    }

    for (const [index, entry] of visible.entries()) {
      let view = views.get(entry.id);
      if (!view) {
        view = createBubbleView(entry.id);
        views.set(entry.id, view);
      }
      view.element.hidden = false;
      view.element.dataset.bubbleIndex = String(index);
      view.element.dataset.bubbleKind = entry.kind;
      view.title.textContent = entry.title;
      view.detail.textContent = entry.detail;
      view.close.hidden = false;
      view.close.textContent = '×';
      view.close.onclick = () => dismissBubble(entry.id, entry.kind, entry.key);
      mountControls(view, entry);
    }

    closeAllButton.hidden = !showCloseAll;
    if (showCloseAll) {
      closeAllButton.textContent = `全部关闭 (${totalCount})`;
    }
    const desiredNodes: HTMLElement[] = showCloseAll
      ? [closeAllButton, ...visible.map((entry) => views.get(entry.id)!.element)]
      : visible.map((entry) => views.get(entry.id)!.element);
    const orderMatches =
      stackEl.children.length === desiredNodes.length &&
      desiredNodes.every((node, index) => stackEl.children[index] === node);
    if (!orderMatches) {
      stackEl.replaceChildren(...desiredNodes);
    }

    stackEl.hidden = visible.length === 0;
    stackEl.classList.toggle('is-stacked', visible.length > 1);
    stackEl.classList.toggle('has-close-all', showCloseAll);
  }

  function stackOverflows(ids: readonly string[]): boolean {
    if (inTransit()) return false;
    const elements = ids
      .map((id) => views.get(id)?.element)
      .filter((el): el is HTMLElement => el !== undefined);
    return doesStackOverflow(frameBox(), stackEl, elements);
  }

  function renderStack(forceInvalidate = false, forceQueue = false) {
    const entries = collectBubbleEntries();
    const totalCount = entries.length;
    const entriesSignature = JSON.stringify(
      entries.map((entry) => [
        entry.id,
        entry.title,
        entry.detail,
        entry.rank,
        entry.actions ?? null,
      ]),
    );
    const height = fitHeight();
    const previousControlsKeys = new Map<string, string | undefined>();
    views.forEach((view, id) => {
      previousControlsKeys.set(id, view.controlsKey);
    });

    const maxAllowed = Math.min(totalCount, MAX_VISIBLE_BUBBLES);
    let limit = maxAllowed;
    if (
      totalCount > 0 &&
      !forceInvalidate &&
      entriesSignature === lastEntriesSignature &&
      height <= lastFitHeight + OVERFLOW_EPSILON_PX &&
      renderedIds.length > 0
    ) {
      limit = Math.max(1, Math.min(renderedIds.length, maxAllowed));
    }

    let visible = selectVisibleBubbles(entries, limit);
    mountVisibleBubbles(visible, totalCount);
    while (visible.length > 1 && stackOverflows(visible.map((entry) => entry.id))) {
      limit = visible.length - 1;
      visible = selectVisibleBubbles(entries, limit);
      mountVisibleBubbles(visible, totalCount);
    }

    const visibleIds = visible.map((entry) => entry.id);
    const invalidated =
      forceInvalidate ||
      totalCount !== renderedTotalCount ||
      visibleIds.length !== renderedIds.length ||
      visibleIds.some((id, index) => renderedIds[index] !== id) ||
      visible.some(
        (entry) => views.get(entry.id)?.controlsKey !== previousControlsKeys.get(entry.id),
      );

    renderedIds = visibleIds;
    renderedTotalCount = totalCount;
    lastEntriesSignature = entriesSignature;
    if (height > 0) lastFitHeight = height;
    syncReminderAutoCloseTimers(visible);
    if (invalidated) {
      ++stamp;
      targetChanged = true;
    }
    measure(forceQueue);
  }

  function handleBubbleLayoutChange(forceQueue = false) {
    if (ctx.stopped) return;
    if (!stackEl.hidden && renderedIds.length > 0) {
      const height = fitHeight();
      const canExpand =
        height > lastFitHeight + OVERFLOW_EPSILON_PX &&
        renderedIds.length < Math.min(renderedTotalCount, MAX_VISIBLE_BUBBLES);
      if (canExpand || stackOverflows(renderedIds)) {
        renderStack(false, forceQueue);
        return;
      }
      if (height > 0) lastFitHeight = height;
    }
    measure(forceQueue);
  }

  // ---- 原生热区发布 ----

  function queue() {
    if (!base) return;
    const shift = rise * frameIn(1, 1).height;
    const mask = raised.get(base.mask) ?? raiseMask(base.mask, shift);
    raised.set(base.mask, mask);
    const frame = rise
      ? { ...base.frame, y: Math.max(0, base.frame.y - Math.round(shift * mask.height)) }
      : base.frame;
    if (rects.length === 0) {
      deps.sendPose({ mask, frame });
      return;
    }
    const shape = merged.get(mask) ?? withBubbles(mask, rects);
    merged.set(mask, shape);
    // 原生窗口沿用合并热区，指针手势单独使用 Canvas 缓存的身体遮罩。
    deps.sendPose({
      mask: shape,
      frame,
      petMask: shape === mask ? undefined : mask,
      bubbleInput: input,
    });
  }

  function measure(forceQueue = false) {
    const c = windowBox();
    if (!c) {
      if (forceQueue) queue();
      return;
    }
    const targetWidth = base?.mask.width ?? canvas.width;
    const targetHeight = base?.mask.height ?? canvas.height;
    const {
      rects: nextRects,
      backdrops,
      buttons,
    } = measureBubbleHitAreas(
      c,
      { width: targetWidth, height: targetHeight },
      stackEl,
      closeAllButton,
    );

    const sizeChanged =
      base !== undefined &&
      (!measuredSize || measuredSize.width !== targetWidth || measuredSize.height !== targetHeight);
    const shapeChanged = JSON.stringify(nextRects) !== JSON.stringify(rects);
    const backdropsChanged = JSON.stringify(backdrops) !== JSON.stringify(input?.backdrops ?? []);
    const buttonsChanged = JSON.stringify(buttons) !== JSON.stringify(input?.buttons ?? []);
    if (base) measuredSize = { width: targetWidth, height: targetHeight };
    if (!shapeChanged && !backdropsChanged && !buttonsChanged && !targetChanged && !sizeChanged) {
      if (forceQueue) queue();
      return;
    }
    targetChanged = false;
    rects = nextRects;
    if (shapeChanged || sizeChanged) merged = new WeakMap();
    input =
      buttons.length || backdrops.length
        ? { stamp: ++stamp, buttons, ...(backdrops.length ? { backdrops } : {}) }
        : undefined;
    queue();
  }

  return {
    render: renderStack,
    setRise,
    pushInteraction: pushInteractionBubble,
    pushActivity: pushActivityBubble,
    closeInteractionBubble,
    hasEphemeral(): boolean {
      return ephemeralBubbles.size > 0;
    },
    showPetLoadError() {
      petLoadErrorOrder = ++bubbleOrder;
      renderStack(true);
    },
    /** 只清除标记，由随后的状态同步负责重新渲染。 */
    clearPetLoadError() {
      petLoadErrorOrder = undefined;
    },
    pose(mask: AlphaMask, frame: FrameRect) {
      const sizeChanged =
        !measuredSize || measuredSize.width !== mask.width || measuredSize.height !== mask.height;
      base = { mask, frame };
      if (!stackEl.hidden && sizeChanged) handleBubbleLayoutChange(true);
      else queue();
    },
    /** Windows 的气泡底板会让 DOM 点击落到 Canvas，使用同一份原生底板区域过滤（x/y 为归一化定位框坐标）。 */
    hitsBackdrop(x: number, y: number): boolean {
      if (!base || !input?.backdrops?.length) return false;
      const frame = frameIn(base.mask.width, base.mask.height);
      const px = frame.x + x * frame.width;
      const py = frame.y + y * frame.height;
      return input.backdrops.some(
        (rect) =>
          px >= rect.x && px < rect.x + rect.width && py >= rect.y && py < rect.y + rect.height,
      );
    },
    /** 原生窗口命中气泡按钮后转发的点击，忽略过期热区的晚到事件。 */
    handleNativeAction(payload: BubbleActionPayload) {
      if (
        ctx.stopped ||
        stackEl.hidden ||
        input?.stamp !== payload.stamp ||
        stamp !== payload.stamp
      )
        return;
      if (payload.action === 'close_all') {
        if (!closeAllButton.hidden && closeAllButton.parentNode === stackEl) closeAllButton.click();
        return;
      }
      const bubbleIndex = payload.bubble ?? 0;
      const targetBubble = stackEl.querySelector<HTMLElement>(
        `aside.bubble[data-bubble-index="${bubbleIndex}"]`,
      );
      if (!targetBubble || targetBubble.hidden) return;
      const button = Array.from(
        targetBubble.querySelectorAll<HTMLButtonElement>('button[data-action]'),
      ).find((element) => element.dataset.action === payload.action);
      if (button && !button.hidden) button.click();
    },
    stop() {
      clearAllReminderAutoCloseTimers();
      ephemeralBubbles.clear();
      observer.disconnect();
      views.clear();
      stackEl.remove();
    },
  };
}
