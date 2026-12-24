import type { AlphaMask } from '../animation/hit-mask';
import type { FrameRect, SessionKey } from '../types';
import type { InteractionBubbleAction } from './pet-interactions';

export type BubbleAction =
  'session' | 'application' | 'copy' | 'close' | 'close_all' | InteractionBubbleAction;
export type BubbleBackdrop = FrameRect & { radius: number };
export type BubbleButtonHit = { bubble: number; action: BubbleAction; rect: FrameRect };
export type BubbleInput = {
  stamp: number;
  buttons: BubbleButtonHit[];
  backdrops?: BubbleBackdrop[];
};
export type Pose = { mask: AlphaMask; frame: FrameRect };
export type InputPose = Pose & { petMask?: AlphaMask; bubbleInput?: BubbleInput };

export type BubbleKind = 'reminder' | 'interaction' | 'activity' | 'error';

export interface RenderBubble {
  id: string;
  kind: BubbleKind;
  title: string;
  detail: string;
  order: number;
  rank: number;
  key?: SessionKey;
  actions?: InteractionBubbleAction[];
}

export const OVERFLOW_EPSILON_PX = 0.5;
const DEFAULT_BUBBLE_RADIUS = 14;

export function selectVisibleBubbles(
  entries: readonly RenderBubble[],
  maxVisible: number,
): RenderBubble[] {
  const limit = Math.max(0, Math.min(maxVisible, entries.length));
  if (limit === 0) return [];
  if (entries.length <= limit) {
    return [...entries].sort((a, b) => a.order - b.order);
  }
  // 超过同屏上限或可用高度时，优先保留错误与待审批/待回答提醒，其余保留最新叠加的气泡
  const pinned = entries.filter((entry) => entry.rank >= 5).sort((a, b) => b.order - a.order);
  const others = entries.filter((entry) => entry.rank < 5).sort((a, b) => b.order - a.order);
  const kept = [...pinned.slice(0, limit)];
  const remaining = limit - kept.length;
  if (remaining > 0) kept.push(...others.slice(0, remaining));
  kept.sort((a, b) => a.order - b.order);
  return kept;
}

/** 桌宠舞台占定位框高度的比例，与样式中的 --stage-height 对应。 */
const STAGE_RATIO = 180 / 440;

/**
 * 抬高后气泡放在桌宠上方还是下方。切换留有余量，避免停在分界处来回跳；
 * 分界处两侧各约 130 点，容得下一个带按钮的气泡。
 */
export function placeBubblesBelow(rest: number, below: boolean): boolean {
  return rest > (1 - STAGE_RATIO) / 2 + (below ? -0.02 : 0.02);
}

/** 气泡可用高度占定位框高度的比例。 */
export function bubbleRoom(rest: number, below: boolean): number {
  return below ? rest : 1 - STAGE_RATIO - rest;
}

export function doesStackOverflow(
  canvasBox: Pick<DOMRect, 'top' | 'width' | 'height'> | undefined,
  stackEl: HTMLElement,
  visibleElements: readonly HTMLElement[],
): boolean {
  if (visibleElements.length <= 1 || stackEl.hidden) return false;
  if (!canvasBox || canvasBox.width <= 0 || canvasBox.height <= 0) return false;

  let minTop = Number.POSITIVE_INFINITY;
  let maxBottom = Number.NEGATIVE_INFINITY;
  let maxWidth = 0;
  for (const element of visibleElements) {
    const box = element.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return false;
    minTop = Math.min(minTop, box.top);
    maxBottom = Math.max(maxBottom, box.top + box.height);
    maxWidth = Math.max(maxWidth, box.width);
  }

  // 任意气泡超出定位框上下边界，视为放不下
  if (
    minTop < canvasBox.top - OVERFLOW_EPSILON_PX ||
    maxBottom > canvasBox.top + canvasBox.height + OVERFLOW_EPSILON_PX
  ) {
    return true;
  }

  // 容器具备有效布局盒时，检查气泡是否超出 .bubble-stack 可用上下边界
  const stackBox = stackEl.getBoundingClientRect();
  if (
    stackBox &&
    stackBox.width >= maxWidth - 1 &&
    stackBox.height > 0 &&
    stackBox.top >= canvasBox.top - 1 &&
    stackBox.top + stackBox.height <= canvasBox.top + canvasBox.height + 1
  ) {
    if (minTop < stackBox.top - OVERFLOW_EPSILON_PX) {
      return true;
    }
    if (maxBottom > stackBox.top + stackBox.height + OVERFLOW_EPSILON_PX) {
      return true;
    }
  }

  return false;
}

export interface BubbleHitAreas {
  rects: FrameRect[];
  backdrops: BubbleBackdrop[];
  buttons: BubbleButtonHit[];
}

function cssRadiusOf(element: HTMLElement): number {
  return typeof getComputedStyle === 'function'
    ? Number.parseFloat(getComputedStyle(element).borderTopLeftRadius)
    : Number.NaN;
}

/**
 * 将气泡栈的 DOM 布局换算到宠物掩码坐标系，得到原生窗口需要的热区、底板与按钮命中区域。
 */
export function measureBubbleHitAreas(
  canvasBox: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  target: { width: number; height: number },
  stackEl: HTMLElement,
  closeAllButton: HTMLElement,
): BubbleHitAreas {
  const { width: targetWidth, height: targetHeight } = target;
  const sx = canvasBox.width ? targetWidth / canvasBox.width : 0,
    sy = canvasBox.height ? targetHeight / canvasBox.height : 0;
  const bounds = (b: DOMRect): FrameRect => ({
    x: (b.left - canvasBox.left) * sx,
    y: (b.top - canvasBox.top) * sy,
    width: b.width * sx,
    height: b.height * sy,
  });
  const clampRect = (b: DOMRect): FrameRect => {
    const raw = bounds(b);
    const x1 = Math.max(0, Math.min(targetWidth, raw.x));
    const y1 = Math.max(0, Math.min(targetHeight, raw.y));
    const x2 = Math.max(0, Math.min(targetWidth, raw.x + raw.width));
    const y2 = Math.max(0, Math.min(targetHeight, raw.y + raw.height));
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  };

  const showing =
    !stackEl.hidden &&
    !!canvasBox.width &&
    !!canvasBox.height &&
    targetWidth > 0 &&
    targetHeight > 0;
  const scale = Math.min(sx, sy);
  const rects: FrameRect[] = [];
  const backdrops: BubbleBackdrop[] = [];
  const buttons: BubbleButtonHit[] = [];
  if (!showing) return { rects, backdrops, buttons };

  const bubbleElements = Array.from(
    stackEl.querySelectorAll<HTMLElement>('aside.bubble:not([hidden])'),
  );
  for (const [index, bubble] of bubbleElements.entries()) {
    const bubbleIndex = Number.parseInt(bubble.dataset.bubbleIndex ?? String(index), 10);
    const bubbleBox = bubble.getBoundingClientRect();
    if (bubbleBox.width > 0 && bubbleBox.height > 0) {
      rects.push(bounds(bubbleBox));
      const backdropRect = clampRect(bubbleBox);
      if (backdropRect.width > 0 && backdropRect.height > 0) {
        const cssRadius = cssRadiusOf(bubble);
        backdrops.push({
          ...backdropRect,
          radius: Math.min(
            Math.max(0, (Number.isFinite(cssRadius) ? cssRadius : DEFAULT_BUBBLE_RADIUS) * scale),
            Math.min(backdropRect.width, backdropRect.height) / 2,
          ),
        });
      }
    }
    for (const button of Array.from(
      bubble.querySelectorAll<HTMLButtonElement>('button[data-action]:not([hidden])'),
    )) {
      const buttonRect = clampRect(button.getBoundingClientRect());
      if (buttonRect.width > 0 && buttonRect.height > 0) {
        buttons.push({
          bubble: Number.isFinite(bubbleIndex) ? bubbleIndex : index,
          action: button.dataset.action as BubbleAction,
          rect: buttonRect,
        });
      }
    }
  }
  if (!closeAllButton.hidden && closeAllButton.parentNode === stackEl) {
    const closeAllBox = closeAllButton.getBoundingClientRect();
    if (closeAllBox.width > 0 && closeAllBox.height > 0) {
      rects.push(bounds(closeAllBox));
      const backdropRect = clampRect(closeAllBox);
      if (backdropRect.width > 0 && backdropRect.height > 0) {
        const cssRadius = cssRadiusOf(closeAllButton);
        const pillRadius = Math.min(closeAllBox.width, closeAllBox.height) / 2;
        backdrops.push({
          ...backdropRect,
          radius: Math.min(
            Math.max(0, (Number.isFinite(cssRadius) ? cssRadius : pillRadius) * scale),
            Math.min(backdropRect.width, backdropRect.height) / 2,
          ),
        });
        buttons.push({
          bubble: 0,
          action: 'close_all',
          rect: backdropRect,
        });
      }
    }
  }
  return { rects, backdrops, buttons };
}
