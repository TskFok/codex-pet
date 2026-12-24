import type { EdgeSide, FrameRect, IdleActionId } from '../types';
import { PetRenderer, type AnimationSample } from '../animation/renderer';
import { defaultPet } from '../assets/builtin-pets';
import {
  fullFrame,
  PET_FRAME_HEIGHT,
  PET_FRAME_WIDTH,
  petFrame,
  type FrameLocator,
} from '../animation/pet-frame';

import type { AlphaMask } from '../animation/hit-mask';
import type { PetClickEvent } from './pet-interactions';

export interface PlaybackSignal {
  revision: number;
  visible: boolean;
  suspended: boolean;
}

export class PetVisibility {
  private signal: PlaybackSignal = { revision: -1, visible: false, suspended: false };
  private documentVisible = true;
  private playing = false;

  constructor(
    private readonly setVisible: (visible: boolean, nowMs: number) => void,
    private readonly breakContinuity: () => void,
  ) {}

  update(signal: PlaybackSignal, nowMs: number): void {
    if (signal.revision <= this.signal.revision) return;
    const missedTransition =
      this.signal.revision >= 0 && signal.revision > this.signal.revision + 1;
    this.signal = signal;
    if (this.playing && missedTransition) this.updatePlaying(false, nowMs);
    this.sync(nowMs);
  }

  setDocumentVisible(visible: boolean, nowMs: number): void {
    this.documentVisible = visible;
    this.sync(nowMs);
  }

  private sync(nowMs: number): void {
    this.updatePlaying(
      this.documentVisible && this.signal.visible && !this.signal.suspended,
      nowMs,
    );
  }

  private updatePlaying(playing: boolean, nowMs: number): void {
    if (this.playing === playing) return;
    this.playing = playing;
    if (!playing) this.breakContinuity();
    this.setVisible(playing, nowMs);
  }
}

export const PET_STAGE_WIDTH = 160;
export const PET_STAGE_HEIGHT = 180;

/** 桌宠舞台固定位于定位框底部居中，上方保留给提示框避免遮挡。 */
export function petViewport(width: number, height: number): FrameRect {
  const stageWidth = (width * PET_STAGE_WIDTH) / PET_FRAME_WIDTH;
  const stageHeight = (height * PET_STAGE_HEIGHT) / PET_FRAME_HEIGHT;
  return {
    x: (width - stageWidth) / 2,
    y: height - stageHeight,
    width: stageWidth,
    height: stageHeight,
  };
}

export function mountPet(
  canvas: HTMLCanvasElement,
  options: {
    state?: string;
    fps: 30 | 60;
    staticFrame: boolean;
    onPose: (mask: AlphaMask, frame: FrameRect) => void;
    onDraw: (timestamp: number, state: string, sample: AnimationSample) => void;
    onAnimationEnd?: (state: string, timestamp: number) => void;
    onIdleActionStart?: (actionId: IdleActionId, timestamp: number) => void;
    onIdleActionEnd?: (timestamp: number) => void;
    onEdgeRecoil?: (side: EdgeSide, timestamp: number) => void;
    onRise?: (rise: number, rest: number) => void;
  },
): {
  renderer: PetRenderer;
  ready: Promise<void>;
  mountDefault: () => Promise<void>;
  /** 定位框在画布中的范围，缺省为整个画布 */
  frame?: FrameLocator;
} {
  const manifest = defaultPet.manifest;
  const modelUrl = defaultPet.modelUrl;
  canvas.width = Math.round(canvas.clientWidth * window.devicePixelRatio);
  canvas.height = Math.round(canvas.clientHeight * window.devicePixelRatio);
  canvas.setAttribute('aria-label', manifest.name);
  const renderer = new PetRenderer({
    ...options,
    resolveModelUrl: () => modelUrl,
    frame: petFrame,
    viewport: petViewport,
  });
  const mountDefault = () =>
    renderer.mount(
      canvas,
      manifest,
      modelUrl,
      defaultPet.animationOverrideUrls,
      defaultPet.poseCorrectives,
    );
  const ready = mountDefault();
  renderer.setFps(options.fps);
  if (options.state) renderer.setState(options.state, performance.now());
  return { renderer, ready, mountDefault, frame: petFrame };
}

const WINDOWS_DRAG_THRESHOLD_PX = 4;
/** 按住多久即视为提起，与原生端 HOLD_TO_LIFT 一致。 */
const WINDOWS_HOLD_MS = 150;
const WINDOWS_MULTI_CLICK_MS = 350;
const WINDOWS_MULTI_CLICK_PX = 12;

export function bindPetInput(
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  canvas: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  os: string,
  invokeCommand: (command: string) => Promise<unknown>,
  onPetClick?: (event: PetClickEvent) => void,
  frameIn: FrameLocator = fullFrame,
): () => void {
  let active:
    | {
        pointerId: number;
        startX: number;
        startY: number;
        altKey: boolean;
        shiftKey: boolean;
        dragged: boolean;
        holdTimer: ReturnType<typeof setTimeout>;
        /** 按住后是否已提起；尚未到时长则为空。 */
        held?: Promise<boolean>;
      }
    | undefined;
  let lastClick: { atMs: number; x: number; y: number; count: number } | undefined;

  const pointerDown = (event: Event) => {
    if (os !== 'windows') return;
    const pointer = event as PointerEvent;
    if (pointer.button !== 0) return;
    clearTimeout(active?.holdTimer);
    const pressed: NonNullable<typeof active> = {
      pointerId: pointer.pointerId ?? 0,
      startX: pointer.clientX ?? 0,
      startY: pointer.clientY ?? 0,
      altKey: Boolean(pointer.altKey),
      shiftKey: Boolean(pointer.shiftKey),
      dragged: false,
      holdTimer: setTimeout(() => {
        pressed.held = invokeCommand('pointer_hold').then(Boolean, (error: unknown) => {
          console.error(error);
          return false;
        });
      }, WINDOWS_HOLD_MS),
    };
    active = pressed;
  };
  /** 按住未动便松手：提起过则由原生端放下，否则交给单击处理。 */
  const releaseHold = (pressed: NonNullable<typeof active>, onNotLifted?: () => void) => {
    clearTimeout(pressed.holdTimer);
    if (pressed.dragged) return;
    if (!pressed.held) {
      onNotLifted?.();
      return;
    }
    void pressed.held
      .then((lifted) => {
        if (!lifted) onNotLifted?.();
      })
      .catch(console.error);
  };
  const pointerMove = (event: Event) => {
    if (os !== 'windows' || !active || active.dragged) return;
    const pointer = event as PointerEvent;
    if ((pointer.pointerId ?? 0) !== active.pointerId) return;
    const distance = Math.hypot(
      (pointer.clientX ?? 0) - active.startX,
      (pointer.clientY ?? 0) - active.startY,
    );
    if (distance >= WINDOWS_DRAG_THRESHOLD_PX) {
      active.dragged = true;
      clearTimeout(active.holdTimer);
      void invokeCommand('pointer_input').catch(console.error);
    }
  };
  const pointerUp = (event: Event) => {
    if (os !== 'windows' || !active) return;
    const pointer = event as PointerEvent;
    if ((pointer.pointerId ?? 0) !== active.pointerId) return;
    const current = active;
    active = undefined;
    releaseHold(current, () => reportClick(pointer, event, current));
  };
  const reportClick = (
    pointer: PointerEvent,
    event: Event,
    current: NonNullable<typeof active>,
  ) => {
    if (!onPetClick) return;
    const clientX = pointer.clientX ?? current.startX;
    const clientY = pointer.clientY ?? current.startY;
    const now =
      typeof event.timeStamp === 'number' && event.timeStamp > 0
        ? event.timeStamp
        : performance.now();
    const isMulti =
      lastClick !== undefined &&
      now - lastClick.atMs <= WINDOWS_MULTI_CLICK_MS &&
      Math.hypot(clientX - lastClick.x, clientY - lastClick.y) <= WINDOWS_MULTI_CLICK_PX;
    const clickCount = isMulti ? lastClick!.count + 1 : 1;
    lastClick = { atMs: now, x: clientX, y: clientY, count: clickCount };
    const rect =
      typeof (canvas as Partial<HTMLElement>).getBoundingClientRect === 'function'
        ? (canvas as HTMLElement).getBoundingClientRect()
        : undefined;
    let x = 0.5;
    let y = 0.72;
    if (rect && rect.width > 0 && rect.height > 0) {
      const frame = frameIn(rect.width, rect.height);
      const left = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const top = Math.max(0, Math.min(rect.height, clientY - rect.top));
      x = (left - frame.x) / frame.width;
      y = (top - frame.y) / frame.height;
    }
    onPetClick({
      x,
      y,
      clickCount,
      altKey: current.altKey,
      shiftKey: current.shiftKey,
    });
  };
  const pointerCancel = () => {
    const current = active;
    active = undefined;
    if (current) releaseHold(current);
  };
  const contextMenu = (event: Event) => {
    event.preventDefault();
    if (os === 'windows') {
      void invokeCommand('show_pet_menu').catch(console.error);
    }
  };
  canvas.addEventListener('pointerdown', pointerDown);
  target.addEventListener('pointermove', pointerMove);
  target.addEventListener('pointerup', pointerUp);
  target.addEventListener('pointercancel', pointerCancel);
  target.addEventListener('contextmenu', contextMenu);
  return () => {
    pointerCancel();
    canvas.removeEventListener('pointerdown', pointerDown);
    target.removeEventListener('pointermove', pointerMove);
    target.removeEventListener('pointerup', pointerUp);
    target.removeEventListener('pointercancel', pointerCancel);
    target.removeEventListener('contextmenu', contextMenu);
  };
}
