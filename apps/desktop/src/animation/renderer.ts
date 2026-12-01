import { FrameCadence } from '../diagnostics/frame-cadence';
import type { Animation, Atlas, EdgePeekState, FrameRect, IdleActionId, PetDragMoveEvent, PetExpressionId, PetManifest, PetPointerEvent, PetSoundCue } from '../types';
import type { PetHitZone } from '../components/pet-interactions';
import { AnimationClock, type AnimationSample } from './clock';
import {
  DRAG_PINCH_PIVOT_X, DRAG_PINCH_PIVOT_Y, DragLift, dragLiftExpression, dragLiftMaskBounds, dragLiftSpriteFrame, dragLiftTransform,
  drawDragGroundShadow, drawDragHandBack, drawDragHandFront, drawDragMaskSilhouette,
} from './drag-lift';
import { EdgePeek, edgeMaskReference, edgeTransform } from './edge-peek';
import { PetEffects, type InteractionEffect } from './effects';
import {
  drawExpressionAccent, expressionTransform, PetExpressionController,
  type ExpressionOptions, type ExpressionSample,
} from './expressions';
import { PoseMasks, type AlphaMask } from './hit-mask';
import { composeTransforms, IDENTITY_TRANSFORM, IDLE_ACTIONS, IdleChoreographer, isIdentityTransform, type SpriteTransform } from './idle-actions';
import { lookDirection, MouseReaction } from './mouse-reaction';
import { WorkChoreographer } from './work-action';
import {
  canDrawWorkScene, clipWorkStage, drawWorkBackdrop, drawWorkForeground, drawWorkLight,
  WORK_HEIGHT, WORK_WIDTH, workScene, workSpriteBounds, type WorkScene,
} from './work-scene';

const CLICK_HANDOFF_MS = 1250;
const IDLE_HANDOFF_MS = 150;

interface RendererOptions {
  onPose?: (mask: AlphaMask, frame: FrameRect) => void;
  resolveAtlasUrl: (atlas: Atlas) => string;
  viewport?: (width: number, height: number) => FrameRect;
  staticFrame?: boolean;
  onDraw?: (timestamp: number, state: string, sample: AnimationSample) => void;
  onAnimationEnd?: (state: string, timestamp: number) => void;
  onIdleActionStart?: (actionId: IdleActionId, timestamp: number) => void;
}

interface Mount {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  manifest: PetManifest;
  ready: Promise<void>;
  masks: PoseMasks;
  edgeMasks: PoseMasks;
  dragMasks: PoseMasks;
  edgeMaskActive?: boolean;
  dragMaskActive?: boolean;
  workSceneDrawn?: boolean;
  workSpriteLayer?: CanvasRenderingContext2D;
  poseMask?: AlphaMask;
  animationStates: ReadonlySet<string>;
  fallbackIdle?: Animation;
  image?: HTMLImageElement;
}

export class PetRenderer {
  private readonly clock = new AnimationClock();
  private readonly atlases = new Map<string, Promise<HTMLImageElement>>();
  private readonly effects = new PetEffects();
  private readonly idleEffects = new PetEffects();
  private readonly idleChoreographer = new IdleChoreographer();
  private readonly mouseEffects = new PetEffects();
  private readonly mouseReaction = new MouseReaction();
  private readonly workEffects = new PetEffects(true);
  private readonly workChoreographer = new WorkChoreographer();
  private readonly edgePeek = new EdgePeek();
  private readonly dragLift = new DragLift();
  private readonly expressions = new PetExpressionController();
  private idleExpressionId?: PetExpressionId;
  private idleExpressionStartedAt = 0;
  private edgeAnchorX = 0.5;
  private edgePointer?: PetPointerEvent;
  private mouseReactionEnabled = true;
  private pendingPointerClick?: { x: number; y: number; time: number };
  private idleTransform: SpriteTransform = IDENTITY_TRANSFORM;
  private mouseHandoff?: { time: number; from: SpriteTransform };
  private idleChoreographyEnabled = true;
  private explicitIdleAction = false;
  private lastAutoIdleAction?: IdleActionId;
  private idleSpriteState?: string;
  private idleSpriteStartedAt = 0;
  private mounted?: Mount;
  private visible = false;
  private drawing = false;
  private state = 'idle';
  private animationStartedAt = 0;
  private animationEnded = false;
  private frame?: number;
  private fps: 30 | 60 = 30;
  private cadence = new FrameCadence();

  constructor(private readonly options: RendererOptions) {}

  mount(canvas: HTMLCanvasElement, manifest: PetManifest, atlasUrl?: string): Promise<void> {
    if (this.mounted?.canvas === canvas && this.mounted.manifest === manifest) {
      return this.mounted.ready;
    }

    const context = canvas.getContext('2d');
    if (!context) return Promise.reject(new Error('无法创建桌宠 Canvas 绘图上下文'));
    this.cancelFrame();
    this.clearWorkScene();
    this.resetWorkAction();
    this.resetIdleChoreography();
    this.resetPointer();
    this.dragLift.reset();
    this.expressions.clear();

    const animationStates = new Set(Object.keys(manifest.animations));
    const firstState = animationStates.values().next().value!;
    const firstAnimation = manifest.animations[firstState];
    // 导入清单可以没有 idle。沿用首个可用动作，并让单次动作保持末帧作为待机姿势。
    const fallbackIdle = !this.options.staticFrame && !animationStates.has('idle')
      ? { ...firstAnimation, loopStart: firstAnimation.loopStart ?? firstAnimation.frames.length - 1 }
      : undefined;
    if (!animationStates.has(this.state) && (this.state !== 'running' || this.options.staticFrame)) {
      this.state = animationStates.has('idle') || fallbackIdle ? 'idle' : firstState;
    }
    this.animationStartedAt = performance.now();
    this.animationEnded = false;
    this.cadence = new FrameCadence(this.fps);
    const ready = this.atlas(atlasUrl ?? this.options.resolveAtlasUrl(manifest.atlas)).then((image) => {
      if (this.mounted !== mount) return;
      mount.image = image;
      this.scheduleFrame();
    }).catch((error: unknown) => {
      if (this.mounted !== mount) return;
      this.mounted = undefined;
      throw error;
    });
    const mount: Mount = {
      canvas, context, manifest, ready,
      masks: new PoseMasks(), edgeMasks: new PoseMasks(192), dragMasks: new PoseMasks(8),
      animationStates, fallbackIdle,
    };
    this.mounted = mount;
    return ready;
  }

  resize(width: number, height: number): void {
    const mount = this.mounted;
    if (!mount) return;
    const canvas = mount.canvas;
    if (width === canvas.width && height === canvas.height) return;
    canvas.width = width;
    canvas.height = height;
    mount.poseMask = undefined;
    this.scheduleFrame();
  }

  hasAnimation(state: string): boolean {
    return this.stateAnimation(this.mounted, state) !== undefined;
  }

  setExpression(expression: PetExpressionId, nowMs = performance.now(), options?: ExpressionOptions): boolean {
    if (this.options.staticFrame || !this.mounted) return false;
    return this.expressions.trigger(expression, nowMs, options);
  }

  clearExpression(): void {
    this.expressions.clear();
  }

  getActiveExpression(): PetExpressionId | undefined {
    return this.expressions.currentId;
  }

  triggerInteractionEffect(effect: InteractionEffect, nowMs = performance.now(), duringIdleAction = false): void {
    if (this.options.staticFrame) return;
    if (!duringIdleAction) {
      this.effects.trigger(effect, nowMs);
      return;
    }
    const active = this.idleChoreographer.activeAction;
    // 自主活动携带的同类粒子按待机编排的时点发射，避免与兼容载荷重复。
    if (active && !IDLE_ACTIONS[active].pulses.some((pulse) => pulse.effect.kind === effect.kind)) {
      this.idleEffects.trigger({ ...effect, bounce: 0 }, nowMs);
    }
  }

  setIdleChoreographyEnabled(enabled: boolean, nowMs = performance.now()): void {
    this.idleChoreographyEnabled = enabled;
    if (!enabled) this.interruptIdleAction(nowMs);
  }

  setEdgePeek(state: EdgePeekState, nowMs = performance.now()): void {
    const previousSide = this.edgePeek.side;
    const wasLifting = this.dragLift.isDragging;
    const lifting = state.dragging && state.side === null;
    this.edgePeek.setState(state, nowMs);
    this.dragLift.setDragging(lifting, nowMs);
    if (previousSide !== state.side || (!wasLifting && lifting)) {
      this.edgePointer = undefined;
      this.resetWorkAction();
      this.resetPointer();
      this.interruptIdleAction(nowMs);
    }
  }

  handleDragMove(event: PetDragMoveEvent, nowMs = performance.now()): void {
    if (this.options.staticFrame || !this.visible || this.edgePeek.side !== null) return;
    this.dragLift.pushMotion(event.dx, event.dy, nowMs);
  }

  setEdgePeekUrgent(urgent: boolean, nowMs = performance.now()): void {
    this.edgePeek.setUrgent(urgent, nowMs);
  }

  triggerEdgePeekStartle(nowMs = performance.now()): void {
    this.edgePeek.startle(nowMs);
  }

  setMouseReactionEnabled(enabled: boolean, keepClick = false): void {
    if (!enabled) {
      if (this.mouseReactionEnabled) this.clearMouseReaction();
      if (!keepClick) this.pendingPointerClick = undefined;
    }
    this.mouseReactionEnabled = enabled;
  }

  handlePointer(event: PetPointerEvent, zone: PetHitZone | undefined, nowMs = performance.now()): PetSoundCue | undefined {
    if (this.edgePeek.side && this.visible && !this.options.staticFrame) {
      const adjusted = this.edgePointerPosition(event);
      const curious = !event.hoveringBubble && !event.pressed &&
        (event.hoveringPet || Math.hypot(adjusted.dx, adjusted.dy) <= 30);
      this.edgePeek.setHovered(curious, nowMs);
      this.edgePointer = curious ? event : undefined;
      this.mouseReaction.handlePointer(adjusted, undefined, nowMs);
      return undefined;
    }
    if (this.edgePeek.isActive(nowMs) || this.dragLift.isActive(nowMs)) return undefined;
    if (!this.canReactToMouse()) return undefined;
    const feedback = this.mouseReaction.handlePointer(event, zone, nowMs, this.mounted?.poseMask);
    if (feedback?.effect) this.mouseEffects.trigger(feedback.effect, nowMs);
    if (feedback?.expression) {
      this.expressions.trigger(feedback.expression, nowMs, {
        durationMs: feedback.expressionDurationMs,
        priority: 2,
      });
    }
    return feedback?.sound;
  }

  handlePointerClick(point: Pick<PetPointerEvent, 'x' | 'y'>, nowMs = performance.now()): void {
    if (this.options.staticFrame || !this.visible || !this.mounted) return;
    this.pendingPointerClick = { ...point, time: nowMs };
  }

  playIdleAction(actionId: IdleActionId, nowMs = performance.now(), durationMs?: number): boolean {
    if (
      this.options.staticFrame || !this.visible || !this.mounted ||
      this.edgePeek.isActive(nowMs) || this.dragLift.isActive(nowMs)
    ) return false;
    this.resetPointer();
    this.idleEffects.clear();
    this.idleSpriteState = undefined;
    this.explicitIdleAction = true;
    this.idleChoreographer.triggerAction(actionId, nowMs, { durationMs });
    return true;
  }

  interruptIdleAction(nowMs = performance.now()): void {
    const canRest = this.visible && !this.options.staticFrame && this.idleChoreographyEnabled && this.state === 'idle';
    this.idleChoreographer.interrupt(canRest ? nowMs : undefined);
    this.clearIdlePlayback();
  }

  getActiveIdleAction(): IdleActionId | undefined {
    return this.idleChoreographer.activeAction;
  }

  setState(state: string, nowMs: number, restart = false): boolean {
    if (!this.hasAnimation(state)) {
      if (state !== 'idle') this.interruptIdleAction(nowMs);
      return false;
    }
    const changed = state !== this.state;
    this.state = state;
    if (changed && state !== 'idle') this.clearMouseReaction();
    if (state !== 'idle' || (changed && !this.explicitIdleAction)) this.interruptIdleAction(nowMs);
    if (!changed && !restart) return true;
    this.resetWorkAction();
    this.startWorkAction(nowMs);
    this.animationStartedAt = nowMs;
    this.animationEnded = false;
    if (state !== 'running' && this.mounted?.workSceneDrawn && !this.drawing) {
      this.tick(nowMs, true);
    } else if (this.options.staticFrame) {
      this.scheduleFrame();
    }
    return true;
  }

  setVisible(visible: boolean, nowMs: number): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (!visible) {
      this.cancelFrame();
      this.effects.clear();
      this.clearWorkScene();
      this.resetWorkAction();
      this.resetIdleChoreography();
      this.resetPointer();
      this.edgePointer = undefined;
      this.edgePeek.setHovered(false, nowMs);
      this.dragLift.reset();
      this.expressions.clear();
      return;
    }
    this.animationStartedAt = nowMs;
    this.animationEnded = false;
    this.cadence = new FrameCadence(this.fps);
    this.startWorkAction(nowMs);
    this.scheduleFrame();
  }

  setFps(fps: 30 | 60): void {
    if (fps === this.fps) return;
    this.fps = fps;
    this.cadence = new FrameCadence(fps);
  }

  dispose(): void {
    this.cancelFrame();
    this.effects.clear();
    this.clearWorkScene();
    this.resetWorkAction();
    this.resetIdleChoreography();
    this.resetPointer();
    this.mouseReaction.reset();
    this.dragLift.reset();
    this.expressions.clear();
    this.mounted = undefined;
    this.visible = false;
    this.state = 'idle';
    this.animationEnded = false;
    this.atlases.clear();
  }

  private clearIdlePlayback(): void {
    this.explicitIdleAction = false;
    this.lastAutoIdleAction = undefined;
    this.idleSpriteState = undefined;
    this.idleExpressionId = undefined;
    this.idleEffects.clear();
  }

  private resetIdleChoreography(): void {
    this.idleChoreographer.reset();
    this.clearIdlePlayback();
  }

  private startWorkAction(nowMs: number): void {
    if (this.state === 'running' && this.visible && this.mounted?.image &&
      !this.options.staticFrame && !this.edgePeek.isActive(nowMs) && !this.dragLift.isActive(nowMs)) {
      this.workChoreographer.start(nowMs);
    }
  }

  private resetWorkAction(): void {
    this.workChoreographer.reset();
    this.workEffects.clear();
  }

  private clearWorkScene(): void {
    const mount = this.mounted;
    if (!mount?.workSceneDrawn) return;
    mount.context.clearRect(0, 0, mount.canvas.width, mount.canvas.height);
    mount.workSceneDrawn = false;
    mount.poseMask = undefined;
    mount.masks.resetDelivery();
  }

  private canReactToMouse(): boolean {
    return !this.options.staticFrame && this.visible && this.mounted?.image !== undefined &&
      this.state === 'idle' && this.mouseReactionEnabled && !this.explicitIdleAction && !this.dragLift.isDragging;
  }

  private clearMouseReaction(): void {
    this.mouseReaction.clear();
    this.mouseEffects.clear();
    this.mouseHandoff = undefined;
    this.idleTransform = IDENTITY_TRANSFORM;
  }

  private resetPointer(): void {
    this.clearMouseReaction();
    this.pendingPointerClick = undefined;
  }

  private edgePointerPosition(event: PetPointerEvent): PetPointerEvent {
    const width = this.mounted?.canvas.clientWidth || this.mounted?.canvas.width || 0;
    return { ...event, dx: event.dx - (this.edgeAnchorX - 0.5) * width };
  }

  private applyPendingClick(canvas: HTMLCanvasElement, timestamp: number): void {
    const click = this.pendingPointerClick;
    if (!click) return;
    this.pendingPointerClick = undefined;
    if (timestamp - click.time > CLICK_HANDOFF_MS) return;
    const width = canvas.clientWidth || canvas.width;
    const height = canvas.clientHeight || canvas.height;
    const stage = this.options.viewport?.(width, height) ?? { x: 0, y: 0, width, height };
    this.mouseReaction.petClick(
      click.x * width - (stage.x + stage.width / 2),
      click.y * height - (stage.y + stage.height * 0.28),
      timestamp,
    );
  }

  private blendMousePose(transform: SpriteTransform, timestamp: number): SpriteTransform {
    if (!this.mouseHandoff) {
      this.mouseHandoff = { time: timestamp, from: this.idleTransform };
      this.idleChoreographer.interrupt();
      this.clearIdlePlayback();
      this.idleTransform = IDENTITY_TRANSFORM;
    }
    const remaining = Math.max(0, 1 - (timestamp - this.mouseHandoff.time) / IDLE_HANDOFF_MS) ** 2;
    if (remaining === 0) return transform;
    const from = this.mouseHandoff.from;
    return composeTransforms(transform, {
      offsetX: from.offsetX * remaining,
      offsetY: from.offsetY * remaining,
      rotation: from.rotation * remaining,
      scaleX: 1 + (from.scaleX - 1) * remaining,
      scaleY: 1 + (from.scaleY - 1) * remaining,
    });
  }

  private sampleIdleSprite(mount: Mount, sample: AnimationSample, timestamp: number, spriteState?: string, lookIndex?: number): AnimationSample {
    const look = lookIndex === undefined ? undefined : mount.manifest.lookDirections?.[lookIndex];
    if (look && lookIndex !== undefined) {
      this.idleSpriteState = undefined;
      return { rect: look, frameIndex: lookIndex, finished: false };
    }
    if (spriteState !== this.idleSpriteState) {
      this.idleSpriteState = spriteState;
      this.idleSpriteStartedAt = timestamp;
    }
    const animation = spriteState && this.animation(mount.manifest, spriteState);
    return animation ? this.clock.sample(animation, timestamp - this.idleSpriteStartedAt) : sample;
  }

  private expressionRect(manifest: PetManifest | undefined, expression: PetExpressionId | undefined): FrameRect | undefined {
    if (!manifest?.expressions || !expression) return undefined;
    return Object.prototype.hasOwnProperty.call(manifest.expressions, expression)
      ? manifest.expressions[expression]
      : undefined;
  }

  private animation(manifest: PetManifest | undefined, state: string): Animation | undefined {
    return manifest && Object.prototype.hasOwnProperty.call(manifest.animations, state) ? manifest.animations[state] : undefined;
  }

  private stateAnimation(mount: Mount | undefined, state: string): Animation | undefined {
    const animation = this.animation(mount?.manifest, state);
    if (animation || !mount) return animation;
    if (state === 'idle') return mount.fallbackIdle;
    // 导入包没有 running 素材时，仍可用普通精灵播放程序化工作动作。
    if (state === 'running' && !this.options.staticFrame) {
      return this.animation(mount.manifest, 'idle') ?? mount.fallbackIdle;
    }
    return undefined;
  }

  private atlas(url: string): Promise<HTMLImageElement> {
    const cached = this.atlases.get(url);
    if (cached) return cached;
    const image = new Image();
    image.src = url;
    const decoded = image.decode().then(() => image).catch((error: unknown) => {
      if (this.atlases.get(url) === decoded) this.atlases.delete(url);
      throw error;
    });
    // 私有图集的 data URL 可能较大。缓存仅保留当前和上一个图集。
    if (this.atlases.size >= 2) this.atlases.delete(this.atlases.keys().next().value!);
    this.atlases.set(url, decoded);
    return decoded;
  }

  private cancelFrame(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private scheduleFrame(): void {
    if (!this.visible || !this.mounted?.image || this.frame !== undefined) return;
    const frame = requestAnimationFrame((timestamp) => {
      if (this.frame !== frame) return;
      this.frame = undefined;
      this.tick(timestamp);
    });
    this.frame = frame;
  }

  private tick(timestamp: number, force = false): void {
    const mount = this.mounted;
    if (!this.visible || !mount?.image) return;

    const staticFrame = this.options.staticFrame;
    if (force || staticFrame || this.cadence.shouldDraw(timestamp)) {
      this.drawing = true;
      try {
        this.drawFrame(mount, timestamp, staticFrame);
      } finally {
        this.drawing = false;
      }
    }
    if (!staticFrame) this.scheduleFrame();
  }

  private drawFrame(mount: Mount, timestamp: number, staticFrame?: boolean): void {
    let state = this.state;
    let sample = this.clock.sample(
      this.stateAnimation(mount, state)!,
      staticFrame ? 0 : timestamp - this.animationStartedAt,
    );
    if (!staticFrame && sample.finished && !this.animationEnded && (state !== 'running' || mount.animationStates.has(state))) {
      this.animationEnded = true;
      this.options.onAnimationEnd?.(state, timestamp);
      if (!this.visible || this.mounted !== mount || !mount.image) return;
      if (this.state !== state) {
        state = this.state;
        sample = this.clock.sample(
          this.stateAnimation(mount, state)!,
          timestamp - this.animationStartedAt,
        );
      }
    }
    let transform = IDENTITY_TRANSFORM;
    const edge = staticFrame ? undefined : this.edgePeek.sample(timestamp);
    const drag = staticFrame || edge ? undefined : this.dragLift.sample(timestamp);
    const hasLookDirections = mount.manifest.lookDirections?.length === 16;
    const explicitExpression = staticFrame ? undefined : this.expressions.sample(timestamp);
    const work = !staticFrame && !edge && !drag && state === 'running'
      ? this.workChoreographer.update(timestamp, { hasLookDirections, availableStates: mount.animationStates })
      : undefined;
    let activeExpression: ExpressionSample | undefined;
    let usedExpressionSprite = false;
    let mouse;
    if (edge) {
      if (hasLookDirections && state === 'idle') {
        const aim = this.edgePointer && this.edgePointerPosition(this.edgePointer);
        const pointerLook = aim && edge.phase !== 'preview'
          ? lookDirection(aim.dx, aim.dy, this.mouseReaction.sample(timestamp, true).lookDirectionIndex)
          : undefined;
        sample = this.sampleIdleSprite(mount, sample, timestamp, undefined, pointerLook ?? edge.lookDirectionIndex);
      }
      if (edge.lift > 0.08) {
        activeExpression = {
          id: 'surprised',
          elapsedMs: Math.max(0, (1 - edge.lift) * 420),
          durationMs: 420,
          progress: 1 - edge.lift,
          alpha: Math.min(1, edge.lift * 1.4),
          priority: 4,
        };
        const edgeExprRect = this.expressionRect(mount.manifest, 'surprised');
        if (edgeExprRect && state === 'idle') {
          sample = { rect: edgeExprRect, frameIndex: sample.frameIndex, finished: false };
          usedExpressionSprite = true;
        }
      } else if (explicitExpression) {
        activeExpression = explicitExpression;
        const edgeExprRect = this.expressionRect(mount.manifest, explicitExpression.id);
        if (edgeExprRect && state === 'idle' && explicitExpression.priority >= 3) {
          sample = { rect: edgeExprRect, frameIndex: sample.frameIndex, finished: false };
          usedExpressionSprite = true;
        }
      }
    } else if (!drag && this.canReactToMouse()) {
      this.applyPendingClick(mount.canvas, timestamp);
      mouse = this.mouseReaction.sample(timestamp, hasLookDirections);
    }
    if (mouse?.active) {
      transform = this.blendMousePose(mouse.transform, timestamp);
      sample = this.sampleIdleSprite(mount, sample, timestamp, undefined, mouse.lookDirectionIndex);
    } else {
      this.mouseHandoff = undefined;
    }
    if (drag) {
      transform = dragLiftTransform(drag);
      const dragExprId = dragLiftExpression(drag);
      const dragExprRect = this.expressionRect(mount.manifest, dragExprId);
      if (dragExprId) {
        activeExpression = {
          id: dragExprId,
          elapsedMs: dragExprId === 'angry' ? Math.max(0, drag.heldMs - 2200) : drag.heldMs,
          durationMs: 2400,
          progress: 0.5,
          alpha: drag.accentAlpha,
          priority: 4,
        };
      }
      if (dragExprRect) {
        sample = { rect: dragExprRect, frameIndex: sample.frameIndex, finished: false };
        usedExpressionSprite = true;
      } else {
        const dragRect = dragLiftSpriteFrame(drag, mount.manifest);
        if (dragRect) sample = { rect: dragRect, frameIndex: sample.frameIndex, finished: false };
      }
    } else if (work) {
      transform = work.transform;
      const look = work.lookDirectionIndex === undefined ? undefined : mount.manifest.lookDirections?.[work.lookDirectionIndex];
      const animation = work.spriteState && this.animation(mount.manifest, work.spriteState);
      const workExprRect = work.expression ? this.expressionRect(mount.manifest, work.expression) : undefined;
      if (work.expression) {
        activeExpression = {
          id: work.expression,
          elapsedMs: work.phaseMs,
          durationMs: work.phase === 'confirm' ? 900 : 1200,
          progress: 0.5,
          alpha: work.entrance,
          priority: 2,
        };
      }
      if (workExprRect && (work.phase === 'confirm' || (work.phase === 'thinking' && look === undefined))) {
        sample = { rect: workExprRect, frameIndex: sample.frameIndex, finished: false };
        usedExpressionSprite = true;
      } else if (look && work.lookDirectionIndex !== undefined) {
        sample = { rect: look, frameIndex: work.lookDirectionIndex, finished: false };
      } else if (animation) {
        sample = this.clock.sample(animation, work.spriteMs);
      }
    } else if (!staticFrame && !edge && !mouse?.active && (this.explicitIdleAction || (state === 'idle' && this.idleChoreographyEnabled))) {
      const choreography = this.idleChoreographer.update(timestamp, {
        enabled: true,
        hasLookDirections,
        availableStates: mount.animationStates,
      });
      const wasExplicit = this.explicitIdleAction;
      this.explicitIdleAction &&= choreography.activeAction !== undefined;
      const autoAction = !wasExplicit && !this.explicitIdleAction ? choreography.activeAction : undefined;
      if (autoAction && autoAction !== this.lastAutoIdleAction) {
        this.lastAutoIdleAction = autoAction;
        this.options.onIdleActionStart?.(autoAction, timestamp);
      } else if (!autoAction) {
        this.lastAutoIdleAction = undefined;
      }
      transform = choreography.transform;
      this.idleTransform = transform;
      sample = this.sampleIdleSprite(mount, sample, timestamp, choreography.spriteState, choreography.lookDirectionIndex);
      if (choreography.effect) this.idleEffects.trigger(choreography.effect, timestamp);
      if (choreography.expression && !explicitExpression) {
        if (choreography.expression !== this.idleExpressionId) {
          this.idleExpressionId = choreography.expression;
          this.idleExpressionStartedAt = timestamp;
        }
        const idleExprElapsed = Math.max(0, timestamp - this.idleExpressionStartedAt);
        activeExpression = {
          id: choreography.expression,
          elapsedMs: idleExprElapsed,
          durationMs: 2400,
          progress: Math.min(1, idleExprElapsed / 2400),
          alpha: Math.min(1, idleExprElapsed / 140),
          priority: 1,
        };
        const idleExprRect = this.expressionRect(mount.manifest, choreography.expression);
        if (idleExprRect) {
          sample = { rect: idleExprRect, frameIndex: sample.frameIndex, finished: false };
          usedExpressionSprite = true;
        }
      } else {
        this.idleExpressionId = undefined;
      }
    } else {
      this.idleExpressionId = undefined;
    }

    if (!staticFrame && !edge && !drag && !work && explicitExpression) {
      activeExpression = explicitExpression;
      const exprRect = this.expressionRect(mount.manifest, explicitExpression.id);
      if (state === 'idle' && exprRect && (!mouse?.active || explicitExpression.priority >= 2)) {
        sample = { rect: exprRect, frameIndex: sample.frameIndex, finished: false };
        usedExpressionSprite = true;
      }
      if (state === 'idle' && !this.idleChoreographer.activeAction) {
        transform = composeTransforms(transform, expressionTransform(explicitExpression));
      }
    }
    const bounce = staticFrame || edge || work || drag?.active ? undefined : this.effects.bounceAt(timestamp);
    if (bounce) transform = composeTransforms(transform, { ...bounce, offsetX: 0, rotation: 0 });
    const canvas = mount.canvas;
    const context = mount.context;
    const rect = sample.rect;
    const viewport = this.options.viewport?.(canvas.width, canvas.height) ?? {
      x: 0,
      y: 0,
      width: canvas.width,
      height: canvas.height,
    };
    const scale = Math.min(viewport.width / rect.width, viewport.height / rect.height);
    const drawWidth = rect.width * scale;
    const drawHeight = rect.height * scale;
    const drawX = viewport.x + (viewport.width - drawWidth) / 2;
    const drawY = viewport.y + (viewport.height - drawHeight) / 2;
    const normalBounds = { x: drawX, y: drawY, width: drawWidth, height: drawHeight };
    const scene = work && canDrawWorkScene(context) ? workScene(viewport, canvas.width, canvas.height) : undefined;
    const showWork = scene && work && work.entrance > 0;
    if (edge && drawWidth > 0) {
      transform = edgeTransform(edge, canvas.width, drawWidth);
      const headX = drawX + drawWidth * (0.5 + transform.offsetX)
        + drawHeight * 0.72 * transform.scaleY * Math.sin(transform.rotation);
      this.edgeAnchorX = Math.max(0.015, Math.min(0.985, headX / canvas.width));
    } else {
      this.edgeAnchorX = 0.5;
    }
    const drawSprite = (pose: SpriteTransform, bounds = normalBounds, target = context, pivotX = 0.5, pivotY = 1) => {
      this.drawSprite(mount.image!, rect, bounds, pose, target, pivotX, pivotY);
    };
    const clear = () => context.clearRect(0, 0, canvas.width, canvas.height);
    const onPose = typeof context.getImageData === 'function' ? this.options.onPose : undefined;
    let drewReference = false;
    if (onPose && edge && drawWidth > 0) {
      if (!mount.edgeMaskActive) mount.edgeMasks.resetDelivery();
      mount.edgeMaskActive = true;
      mount.dragMaskActive = false;
      const top = Math.max(0, Math.floor(viewport.y - viewport.height * 0.2 - viewport.width * 0.07));
      const region = { x: 0, y: top, width: canvas.width, height: canvas.height - top };
      const reference = edgeMaskReference(edge);
      const mask = mount.edgeMasks.sample(rect, canvas.width, canvas.height, () => {
        clear();
        drawSprite(edgeTransform(reference.geometry, canvas.width, drawWidth));
        return context.getImageData(0, top, region.width, region.height).data;
      }, region, reference.key);
      if (mask) {
        mount.poseMask = mask;
        onPose(mask, rect);
      }
    } else if (onPose && drag && drawWidth > 0) {
      if (!mount.dragMaskActive) mount.dragMasks.resetDelivery();
      mount.dragMaskActive = true;
      mount.edgeMaskActive = false;
      const region = dragLiftMaskBounds(normalBounds, canvas.width, canvas.height);
      const mask = mount.dragMasks.sample(region, canvas.width, canvas.height, () => {
        clear();
        drawDragMaskSilhouette(context, normalBounds);
        drawSprite(IDENTITY_TRANSFORM);
        return context.getImageData(region.x, region.y, region.width, region.height).data;
      }, region, 'drag-lift');
      if (mask) {
        mount.poseMask = mask;
        onPose(mask, rect);
      }
    } else if (onPose) {
      if (mount.edgeMaskActive || mount.dragMaskActive) mount.masks.resetDelivery();
      mount.edgeMaskActive = false;
      mount.dragMaskActive = false;
      // 全宽工作裁剪包含普通精灵和右侧入座范围，读回时再与精灵边界取并集。
      const stage = showWork ? scene.clip : undefined;
      const left = Math.max(0, Math.floor(Math.min(drawX, stage?.x ?? drawX)));
      const top = Math.max(0, Math.floor(Math.min(drawY, stage?.y ?? drawY)));
      const right = Math.min(canvas.width, Math.ceil(Math.max(drawX + drawWidth, stage ? stage.x + stage.width : 0)));
      const bottom = Math.min(canvas.height, Math.ceil(Math.max(drawY + drawHeight, stage ? stage.y + stage.height : 0)));
      const region = { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
      const entering = showWork && work.entrance < 1;
      const mask = mount.masks.sample(rect, canvas.width, canvas.height, () => {
        clear();
        drewReference = true;
        if (showWork) {
          drawWorkBackdrop(context, scene);
          context.save();
          clipWorkStage(context, scene.clip);
          // 缓存姿态的轮廓留出敲击和点头的活动距离，避免摆动中的发梢短暂失去命中。
          context.shadowColor = '#000';
          context.shadowBlur = 12 * scene.scale;
          drawSprite(IDENTITY_TRANSFORM, workSpriteBounds(scene, normalBounds, 1));
          if (entering) {
            for (const entry of [0, 0.25, 0.5, 0.75]) drawSprite(IDENTITY_TRANSFORM, workSpriteBounds(scene, normalBounds, entry));
          }
          context.restore();
          drawWorkForeground(context, scene);
        } else {
          drawSprite(IDENTITY_TRANSFORM);
        }
        return context.getImageData(region.x, region.y, region.width, region.height).data;
      }, region, showWork ? (entering ? 'work:entrance' : 'work') : '');
      if (mask) {
        mount.poseMask = mask;
        onPose(mask, rect);
      }
    }

    if (drag) {
      clear();
      drawDragGroundShadow(context, normalBounds, drag);
      drawDragHandBack(context, normalBounds, drag, { petId: mount.manifest.id });
      drawSprite(transform, normalBounds, context, DRAG_PINCH_PIVOT_X, DRAG_PINCH_PIVOT_Y);
      if (activeExpression) {
        drawExpressionAccent(
          context, normalBounds, transform, activeExpression, usedExpressionSprite,
          DRAG_PINCH_PIVOT_X, DRAG_PINCH_PIVOT_Y,
        );
      }
      drawDragHandFront(context, normalBounds, drag);
    } else if (scene && work) {
      clear();
      drawWorkBackdrop(context, scene, work);
      context.save();
      clipWorkStage(context, scene.clip);
      const bounds = workSpriteBounds(scene, normalBounds, work.entrance);
      const layer = work.entrance > 0 ? this.workLightLayer(mount, scene) : undefined;
      if (layer) {
        const top = Math.ceil(scene.clip.y);
        layer.save();
        layer.translate(0, -top);
        drawSprite(transform, bounds, layer);
        drawWorkLight(layer, scene, work);
        layer.restore();
        context.drawImage(layer.canvas, 0, top);
      } else {
        drawSprite(transform, bounds);
      }
      if (activeExpression) {
        drawExpressionAccent(context, bounds, transform, activeExpression, usedExpressionSprite);
      }
      context.restore();
      drawWorkForeground(context, scene, work);
      for (const effect of work.effects) this.workEffects.trigger(effect, timestamp);
      if (this.workEffects.isActive(timestamp)) {
        context.save();
        clipWorkStage(context, scene.clip);
        context.translate(scene.x, scene.y);
        this.workEffects.drawParticles(context, WORK_WIDTH * scene.scale, WORK_HEIGHT * scene.scale, timestamp);
        context.restore();
      }
    } else if (!drewReference || !isIdentityTransform(transform)) {
      clear();
      drawSprite(transform);
      if (activeExpression) {
        drawExpressionAccent(context, normalBounds, transform, activeExpression, usedExpressionSprite);
      }
    } else if (activeExpression) {
      drawExpressionAccent(context, normalBounds, transform, activeExpression, usedExpressionSprite);
    }
    mount.workSceneDrawn = Boolean(showWork);
    if (!staticFrame) {
      if (scene) {
        context.save();
        clipWorkStage(context, scene.clip);
      }
      this.effects.drawParticles(context, canvas.width, canvas.height, timestamp);
      this.idleEffects.drawParticles(context, canvas.width, canvas.height, timestamp);
      this.mouseEffects.drawParticles(context, canvas.width, canvas.height, timestamp);
      if (scene) context.restore();
    }
    this.options.onDraw?.(performance.now(), state, sample);
  }

  private drawSprite(
    image: HTMLImageElement, rect: FrameRect, bounds: FrameRect, pose: SpriteTransform,
    context: CanvasRenderingContext2D, pivotX = 0.5, pivotY = 1,
  ): void {
    const x = bounds.x;
    const y = bounds.y;
    const width = bounds.width;
    const height = bounds.height;
    if (isIdentityTransform(pose)) {
      context.drawImage(image, rect.x, rect.y, rect.width, rect.height, x, y, width, height);
      return;
    }
    const anchorX = x + width * (pivotX + pose.offsetX);
    const anchorY = y + height * (pivotY + pose.offsetY);
    const bw = width * pose.scaleX;
    const bh = height * pose.scaleY;
    if ((pose.rotation !== 0 || pose.offsetX !== 0 || pivotX !== 0.5 || pivotY !== 1) &&
      typeof context.save === 'function' && typeof context.restore === 'function' &&
      typeof context.translate === 'function' && typeof context.rotate === 'function') {
      context.save();
      context.translate(anchorX, anchorY);
      context.rotate(pose.rotation);
      if (typeof context.scale === 'function') {
        context.scale(pose.scaleX, pose.scaleY);
        context.drawImage(image, rect.x, rect.y, rect.width, rect.height, -width * pivotX, -height * pivotY, width, height);
      } else {
        context.drawImage(image, rect.x, rect.y, rect.width, rect.height, -bw * pivotX, -bh * pivotY, bw, bh);
      }
      context.restore();
      return;
    }
    context.drawImage(image, rect.x, rect.y, rect.width, rect.height, anchorX - bw * pivotX, anchorY - bh * pivotY, bw, bh);
  }

  private workLightLayer(mount: Mount, scene: WorkScene): CanvasRenderingContext2D | undefined {
    const layer = mount.workSpriteLayer ?? mount.canvas.ownerDocument?.createElement('canvas').getContext('2d');
    if (!layer || !canDrawWorkScene(layer)) return undefined;
    mount.workSpriteLayer = layer;
    const width = mount.canvas.width;
    const height = mount.canvas.height - Math.ceil(scene.clip.y);
    if (layer.canvas.width !== width) layer.canvas.width = width;
    if (layer.canvas.height !== height) layer.canvas.height = height;
    layer.clearRect(0, 0, width, height);
    return layer;
  }
}
