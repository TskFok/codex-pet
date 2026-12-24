import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  isVrmClipAvailable,
  SHARED_VRMA_CLIPS,
  VRM_CLIP_IDS,
  type VrmClipId,
} from '../assets/animations';
import type { PetHitZone } from '../components/pet-interactions';
import { FrameCadence } from '../diagnostics/frame-cadence';
import type {
  EdgePeekState,
  EdgeSide,
  FrameRect,
  IdleActionId,
  Locomotion,
  PetDragMoveEvent,
  PetExpressionId,
  PetManifest,
  PetPointerEvent,
  PetSoundCue,
  PoseCorrectiveConfig,
} from '../types';
import {
  DRAG_FACING_YAW,
  DragLift,
  dragLiftExpression,
  drawDragAccents,
  type DragLiftPose,
} from './drag-lift';
import { PetRise } from './pet-rise';
import { clipMaskColumns, frameMask, fullFrame, type FrameLocator } from './pet-frame';
import { EdgePeek, type EdgePeekPhase, type EdgePeekPose, type EdgePeekUrgency } from './edge-peek';
import { PetEffects, type InteractionEffect } from './effects';
import {
  drawExpressionAccent,
  PetExpressionController,
  type ExpressionOptions,
  type ExpressionSample,
} from './expressions';
import type { AlphaMask } from './hit-mask';
import {
  IDENTITY_TRANSFORM,
  IDLE_ACTIONS,
  IdleChoreographer,
  isIdleActionAvailable,
  type IdleChoreographyFrame,
  type SpriteTransform,
} from './idle-actions';
import { sampleLocomotion } from './locomotion';
import { MouseReaction } from './mouse-reaction';
import { FAILED_HOLD_MS, isTaskFeedbackState, TaskFeedback } from './task-feedback';
import { HitMask3D, type ProjectedSkeletonAnchors } from './vrm/hit-mask-3d';
import { HELMET_STEAM_LAYER } from './vrm/helmet-fx';
import { VrmAnimator, type VrmPoseCommand } from './vrm/vrm-animator';
import { loadVrmAsset, type LoadedVrmAsset } from './vrm/vrm-loader';
import { WorkScene3D } from './vrm/work-scene-3d';
import { WorkChoreographer, type WorkExitState, type WorkFrame } from './work-action';

export interface AnimationSample {
  clipId: VrmClipId;
  frameIndex: number;
  finished: boolean;
}

/** 自主移动起步转身、停下转回的过渡时长。 */
const LOCOMOTION_FADE_SEC = 0.28;
/** 量不到步幅时的估计值（逻辑像素）。 */
const DEFAULT_STRIDE_PX = 48;
const CLICK_HANDOFF_MS = 1250;
const BASE_CAMERA_DISTANCE = 6.1;
const BASE_CAMERA_Y = 1.38;
const ALL_AVAILABLE_STATES: ReadonlySet<string> = new Set(VRM_CLIP_IDS);

function isWorkExitState(state: string): state is WorkExitState {
  return (
    state === 'idle' ||
    state === 'failed' ||
    state === 'interrupted' ||
    state === 'waiting' ||
    state === 'review' ||
    state === 'waving'
  );
}

interface RendererOptions {
  onPose?: (mask: AlphaMask, frame: FrameRect) => void;
  resolveModelUrl?: (manifest: PetManifest) => string;
  /** 定位框在画布中的范围，缺省为整个画布。 */
  frame?: FrameLocator;
  /** 桌宠舞台在定位框中的范围，缺省为整个定位框。 */
  viewport?: (width: number, height: number) => FrameRect;
  staticFrame?: boolean;
  onDraw?: (timestamp: number, state: string, sample: AnimationSample) => void;
  onAnimationEnd?: (state: string, timestamp: number) => void;
  onIdleActionStart?: (actionId: IdleActionId, timestamp: number) => void;
  onIdleActionEnd?: (timestamp: number) => void;
  onEdgeRecoil?: (side: EdgeSide, timestamp: number) => void;
  /** 画面在窗口内的抬高量及其将要停下的值变化，均以定位框高度为单位。 */
  onRise?: (rise: number, rest: number) => void;
  loadAsset?: (
    manifest: PetManifest,
    modelUrl: string,
    overrideUrls?: Record<string, string>,
  ) => Promise<LoadedVrmAsset>;
}

interface WebGlRig {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  envTarget?: THREE.WebGLRenderTarget;
  camera: THREE.PerspectiveCamera;
  workScene: WorkScene3D;
  shadowMesh: THREE.Mesh;
  hitMask: HitMask3D;
  contextLost: boolean;
  onLost: (event: Event) => void;
  onRestored: () => void;
}

interface Mount {
  canvas: HTMLCanvasElement;
  fxCanvas?: HTMLCanvasElement;
  fxContext?: CanvasRenderingContext2D | null;
  manifest: PetManifest;
  modelUrl: string;
  overrideUrls?: Record<string, string>;
  ready: Promise<void>;
  loaded: boolean;
  rig?: WebGlRig;
  asset?: LoadedVrmAsset;
  animator?: VrmAnimator;
  anchors?: ProjectedSkeletonAnchors;
  /** 定位框坐标内的桌宠掩码 */
  poseMask?: AlphaMask;
  /** 贴边时在这一侧沿定位框裁切，身体才像藏在屏幕外 */
  clipSide?: EdgeSide;
  lastMaskSignature?: string;
}

function createGroundShadowMesh(): THREE.Mesh {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, 'rgba(54, 72, 118, 0.34)');
    grad.addColorStop(0.65, 'rgba(54, 72, 118, 0.14)');
    grad.addColorStop(1, 'rgba(54, 72, 118, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.36), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, 0.002, 0);
  mesh.name = 'pet-ground-shadow';
  return mesh;
}

function canUseWebGl(canvas: HTMLCanvasElement): boolean {
  if (
    typeof WebGL2RenderingContext === 'undefined' &&
    typeof WebGLRenderingContext === 'undefined'
  ) {
    return false;
  }
  try {
    // 使用临时离屏画布探测 WebGL 能力，避免提前锁定主画布的上下文属性（alpha/powerPreference 等）
    const probe = canvas.ownerDocument?.createElement('canvas');
    if (!probe || typeof probe.getContext !== 'function') {
      return false;
    }
    const gl = probe.getContext('webgl2') ?? probe.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export class PetRenderer {
  private readonly effects = new PetEffects();
  private readonly idleEffects = new PetEffects();
  private readonly idleChoreographer = new IdleChoreographer();
  private readonly mouseEffects = new PetEffects();
  private readonly mouseReaction = new MouseReaction();
  private readonly workEffects = new PetEffects(true);
  private readonly workChoreographer = new WorkChoreographer();
  private readonly taskFeedback = new TaskFeedback();
  private readonly taskEffects = new PetEffects();
  private taskFeedbackEnabled = true;
  private readonly edgePeek = new EdgePeek();
  private readonly dragLift = new DragLift();
  private readonly rise = new PetRise();
  private readonly expressions = new PetExpressionController();

  private idleExpressionId?: PetExpressionId;
  private idleExpressionStartedAt = 0;
  private edgePointer?: PetPointerEvent;
  private mouseReactionEnabled = true;
  private pendingPointerClick?: { x: number; y: number; time: number };
  private idleChoreographyEnabled = true;
  private explicitIdleAction = false;
  private lastAutoIdleAction?: IdleActionId;
  private lastPointer?: PetPointerEvent;
  private lastPointerMovedAt = -Infinity;
  private dragGrip?: Pick<PetPointerEvent, 'x' | 'y'>;
  private dragInertiaX = 0;
  private dragInertiaY = 0;
  private edgeInertiaX = 0;
  private locomotion?: Locomotion;
  /** 平滑后的移动转向（弧度），停下后逐渐归零 */
  private strideYaw = 0;
  private lastEdgePosX?: number;
  private lastEdgePhase?: EdgePeekPhase;

  private mounted?: Mount;
  private visible = false;
  private state = 'idle';
  private animationStartedAt = 0;
  private animationEnded = false;
  private taskCovered = false;
  private failedPose = false;
  private failureRecoveryAt?: number;
  private lastTickAt?: number;
  private forceClipRestart = false;
  private forceMaskRefresh = true;
  private frame?: number;
  private fps: 30 | 60 = 30;
  private cadence = new FrameCadence();

  constructor(private readonly options: RendererOptions = {}) {}

  mount(
    canvas: HTMLCanvasElement,
    manifest: PetManifest,
    modelUrl?: string,
    overrideUrls?: Record<string, string>,
    poseCorrectives?: PoseCorrectiveConfig,
  ): Promise<void> {
    const resolvedUrl = modelUrl ?? this.options.resolveModelUrl?.(manifest) ?? manifest.model.path;
    if (
      this.mounted?.canvas === canvas &&
      this.mounted.manifest.id === manifest.id &&
      this.mounted.modelUrl === resolvedUrl
    ) {
      return this.mounted.ready;
    }

    this.cancelFrame();
    this.teardownAsset(this.mounted);
    this.resetWorkAction();
    this.resetIdleChoreography();
    this.resetPointer();
    this.dragLift.reset();
    this.expressions.clear();

    const existingRig = this.mounted?.canvas === canvas ? this.mounted.rig : undefined;
    const clipSide = this.mounted?.canvas === canvas ? this.mounted.clipSide : undefined;
    if (this.mounted && this.mounted.canvas !== canvas) {
      this.disposeRig(this.mounted.rig);
    }

    const fxEl = canvas.ownerDocument?.getElementById('pet-fx');
    const fxCanvas = fxEl && 'getContext' in fxEl ? (fxEl as HTMLCanvasElement) : undefined;
    const fxContext = fxCanvas?.getContext('2d') ?? undefined;

    if (!isVrmClipAvailable(this.state, manifest.id)) {
      this.state = 'idle';
    }
    this.animationStartedAt = performance.now();
    this.animationEnded = false;
    this.resetTaskFeedback();
    this.lastTickAt = undefined;
    this.forceClipRestart = true;
    this.forceMaskRefresh = true;
    this.cadence = new FrameCadence(this.fps);

    const mount: Mount = {
      canvas,
      fxCanvas,
      fxContext,
      manifest,
      modelUrl: resolvedUrl,
      overrideUrls,
      ready: Promise.resolve(),
      loaded: false,
      rig: existingRig,
      clipSide,
    };

    this.mounted = mount;
    this.syncCanvasDimensions(mount, canvas.width || 240, canvas.height || 440);

    const loadFn = this.options.loadAsset ?? loadVrmAsset;
    const use3D = Boolean(existingRig) || canUseWebGl(canvas);
    mount.ready = (async () => {
      if (use3D) {
        if (!mount.rig) {
          mount.rig = this.createWebGlRig(canvas, manifest);
        } else {
          this.syncCamera(mount.rig, manifest, canvas.width, canvas.height);
        }
        const asset = await loadFn(manifest, resolvedUrl, overrideUrls);
        if (this.mounted !== mount) {
          asset.dispose();
          return;
        }
        mount.asset = asset;
        mount.rig.workScene.calibrate(asset.metrics, {
          hasPoseCorrectives: Boolean(poseCorrectives?.correctives.length),
          petId: manifest.id,
        });
        mount.rig.scene.add(asset.root);
        if (manifest.helmetFx?.angrySteam) mount.rig.camera.layers.enable(HELMET_STEAM_LAYER);
        else mount.rig.camera.layers.disable(HELMET_STEAM_LAYER);
        mount.animator = new VrmAnimator(
          asset,
          manifest,
          mount.rig.scene,
          poseCorrectives,
          mount.rig.workScene,
        );
        mount.animator.playClip(this.resolveStateClip(this.state), true);
      } else if (this.options.loadAsset) {
        const asset = await loadFn(manifest, resolvedUrl, overrideUrls);
        if (this.mounted !== mount) {
          asset.dispose();
          return;
        }
        mount.asset = asset;
      }
      if (this.mounted !== mount) return;
      this.rise.setPetTop(this.projectPetTop(mount));
      this.applyRise(mount);
      mount.loaded = true;
      this.taskCovered = this.taskFeedbackEnabled && isTaskFeedbackState(this.state);
      this.startWorkAction(performance.now());
      this.forceMaskRefresh = true;
      this.scheduleFrame();
    })().catch((error: unknown) => {
      if (this.mounted === mount) this.mounted = undefined;
      throw error;
    });

    return mount.ready;
  }

  private createWebGlRig(canvas: HTMLCanvasElement, manifest: PetManifest): WebGlRig {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false,
    });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.setPixelRatio(1);

    const scene = new THREE.Scene();

    // 柔和棚拍 IBL 环境贴图，让 PBR/ORM 材质在保持二次元柔和观感的同时呈现自然高光与织物细节
    let envTarget: THREE.WebGLRenderTarget | undefined;
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      envTarget = pmrem.fromScene(room, 0.04);
      scene.environment = envTarget.texture;
      scene.environmentIntensity = 0.72;
      room.dispose();
      pmrem.dispose();
    } catch {
      // 极简 WebGL 环境降级为纯三点光照明
    }

    // 二次元柔和均衡光：高亮度半球漫射 + 正面暖白主光 + 侧后淡蓝轮廓光
    const hemi = new THREE.HemisphereLight(0xf8fbff, 0xa8b8dc, 1.35);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 1.25);
    key.position.set(1.5, 2.3, 2.6);
    scene.add(key);

    const rim = new THREE.DirectionalLight(0xc2dcff, 0.75);
    rim.position.set(-1.7, 1.6, -1.9);
    scene.add(rim);

    const workScene = new WorkScene3D();
    scene.add(workScene.group);

    const shadowMesh = createGroundShadowMesh();
    scene.add(shadowMesh);

    const camera = new THREE.PerspectiveCamera(manifest.model.cameraFov || 26, 240 / 440, 0.1, 30);
    const hitMask = new HitMask3D();

    const rig: WebGlRig = {
      renderer,
      scene,
      envTarget,
      camera,
      workScene,
      shadowMesh,
      hitMask,
      contextLost: false,
      onLost: (event: Event) => {
        event.preventDefault();
        rig.contextLost = true;
      },
      onRestored: () => {
        rig.contextLost = false;
        this.forceMaskRefresh = true;
        this.scheduleFrame();
      },
    };
    canvas.addEventListener('webglcontextlost', rig.onLost);
    canvas.addEventListener('webglcontextrestored', rig.onRestored);
    this.syncCamera(rig, manifest, canvas.width || 240, canvas.height || 440);
    return rig;
  }

  private syncCamera(rig: WebGlRig, manifest: PetManifest, width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    rig.renderer.setSize(w, h, false);
    const fov = manifest.model.cameraFov || 26;
    const distScale = (manifest.model.cameraDistance || 2.45) / 2.45;
    const distance = BASE_CAMERA_DISTANCE * distScale;
    const targetY = BASE_CAMERA_Y + ((manifest.model.cameraTargetY || 0.52) - 0.52) * 0.6;
    rig.camera.fov = fov;
    // 相机按定位框取景，再把视野扩展到四周的透明边，桌宠的大小与位置不受透明边影响。
    const frame = this.frameIn(w, h);
    rig.camera.aspect = frame.width / frame.height;
    if (frame.width === w && frame.height === h) rig.camera.clearViewOffset();
    else rig.camera.setViewOffset(frame.width, frame.height, -frame.x, -frame.y, w, h);
    rig.camera.position.set(0, targetY, distance);
    rig.camera.lookAt(0, targetY - 0.12, 0);
    rig.camera.updateProjectionMatrix();
  }

  /** 移动动作循环一圈的步幅，换算为屏幕上的逻辑像素。 */
  private stridePx(mount: Mount, clipId: VrmClipId): number {
    const stride = mount.asset?.strides?.[clipId];
    const camera = mount.rig?.camera;
    if (!stride || !camera) return DEFAULT_STRIDE_PX;
    camera.updateMatrixWorld();
    const x = (value: number) => new THREE.Vector3(value, 0, 0).project(camera).x;
    return ((x(stride) - x(0)) / 2) * (mount.canvas.clientWidth || mount.canvas.width);
  }

  private frameIn(width: number, height: number): FrameRect {
    return (this.options.frame ?? fullFrame)(width, height);
  }

  /** 相机投影得到的画布归一化坐标，换算为定位框归一化坐标。 */
  private toFrame({ x, y }: { x: number; y: number }): { x: number; y: number } {
    if (!this.options.frame) return { x, y };
    const frame = this.options.frame(1, 1);
    return { x: (x - frame.x) / frame.width, y: (y - frame.y) / frame.height };
  }

  private anchorsInFrame(
    anchors: ProjectedSkeletonAnchors | undefined,
  ): ProjectedSkeletonAnchors | undefined {
    if (!anchors || !this.options.frame) return anchors;
    const x = (value: number) => this.toFrame({ x: value, y: 0 }).x;
    const y = (value: number) => this.toFrame({ x: 0, y: value }).y;
    const point = (value?: { x: number; y: number }) => value && this.toFrame(value);
    return {
      headX: x(anchors.headX),
      headY: y(anchors.headY),
      chestY: y(anchors.chestY),
      feetY: y(anchors.feetY),
      leftX: x(anchors.leftX),
      rightX: x(anchors.rightX),
      rightHand: point(anchors.rightHand),
      waist: point(anchors.waist),
      hands: point(anchors.hands),
      feet: point(anchors.feet),
    };
  }

  /** 贴边时只裁掉朝向屏幕外的一侧，避免身体露到相邻屏幕或程序坞上。 */
  private applyClip(mount: Mount, side: EdgeSide | undefined): void {
    if (mount.clipSide === side) return;
    mount.clipSide = side;
    const frame = this.frameIn(1, 1);
    const left = side === 'left' ? frame.x : 0;
    const right = side === 'right' ? 1 - frame.x - frame.width : 0;
    const clip =
      left > 0 || right > 0
        ? `inset(0 ${(right * 100).toFixed(3)}% 0 ${(left * 100).toFixed(3)}%)`
        : '';
    for (const layer of [mount.canvas, mount.fxCanvas]) {
      if (layer?.style) layer.style.clipPath = clip;
    }
    this.forceMaskRefresh = true;
  }

  private publishPose(mount: Mount, mask: AlphaMask, frame: FrameRect, stage: FrameRect): void {
    const visible = clipMaskColumns(
      mask,
      mount.clipSide === 'left' ? frame.x : 0,
      mount.clipSide === 'right' ? frame.x + frame.width : mask.width,
    );
    mount.poseMask = frameMask(visible, frame);
    this.options.onPose?.(visible, {
      x: Math.round(frame.x + stage.x),
      y: Math.round(frame.y + stage.y),
      width: Math.round(stage.width),
      height: Math.round(stage.height),
    });
  }

  private syncCanvasDimensions(mount: Mount, width: number, height: number): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (mount.canvas.width !== w) mount.canvas.width = w;
    if (mount.canvas.height !== h) mount.canvas.height = h;
    if (mount.fxCanvas) {
      if (mount.fxCanvas.width !== w) mount.fxCanvas.width = w;
      if (mount.fxCanvas.height !== h) mount.fxCanvas.height = h;
    }
    if (mount.rig) {
      this.syncCamera(mount.rig, mount.manifest, w, h);
    }
  }

  resize(width: number, height: number): void {
    const mount = this.mounted;
    if (!mount) return;
    if (width === mount.canvas.width && height === mount.canvas.height) return;
    this.syncCanvasDimensions(mount, width, height);
    this.applyRise(mount);
    mount.poseMask = undefined;
    mount.rig?.hitMask.reset();
    this.forceMaskRefresh = true;
    this.scheduleFrame();
  }

  hasAnimation(state: string): boolean {
    return isVrmClipAvailable(state, this.mounted?.manifest.id);
  }

  hitZoneAt(x: number, y: number): PetHitZone | undefined {
    const mount = this.mounted;
    if (!mount?.rig || !mount.anchors) return undefined;
    return mount.rig.hitMask.classifyZone(x, y, mount.anchors);
  }

  setExpression(
    expression: PetExpressionId,
    nowMs = performance.now(),
    options?: ExpressionOptions,
  ): boolean {
    if (this.options.staticFrame || !this.mounted) return false;
    return this.expressions.trigger(expression, nowMs, options);
  }

  clearExpression(): void {
    this.expressions.clear();
  }

  getActiveExpression(): PetExpressionId | undefined {
    return this.expressions.currentId;
  }

  triggerInteractionEffect(
    effect: InteractionEffect,
    nowMs = performance.now(),
    duringIdleAction = false,
  ): void {
    if (this.options.staticFrame) return;
    if (!duringIdleAction) {
      this.effects.trigger(effect, nowMs);
      return;
    }
    const active = this.idleChoreographer.activeAction;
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
    if (lifting && !wasLifting) this.dragLift.setGrip(this.resolveDragGrip());
    this.dragLift.setDragging(lifting, nowMs);
    this.rise.setState(state, lifting, nowMs);
    // 提起与放下的瞬间要和角色姿态同一帧切换，其余时候立即跟上窗口。
    if (this.rise.isSteady && this.mounted) this.applyRise(this.mounted);
    if (previousSide !== state.side || (!wasLifting && lifting)) {
      this.edgePointer = undefined;
      this.lastEdgePosX = undefined;
      this.lastEdgePhase = undefined;
      this.edgeInertiaX = 0;
      this.resetWorkAction();
      const taskCovered = this.taskCovered || lifting || state.side !== null;
      this.resetTaskFeedback();
      this.taskCovered = taskCovered;
      this.resetPointer();
      this.interruptIdleAction(nowMs);
      this.forceMaskRefresh = true;
    }
  }

  /** 记录鼠标按住桌宠的位置（以定位框左上角为原点归一化），提起时让腰部对准这里。 */
  setDragGrip(point: Pick<PetPointerEvent, 'x' | 'y'> | undefined): void {
    this.dragGrip = point;
  }

  /** 把抓取点投影到腰部所在的竖直平面，换算成腰部需要移动的距离。 */
  private resolveDragGrip(): { x: number; y: number } | undefined {
    const camera = this.mounted?.rig?.camera;
    const waist = this.mounted?.animator?.waistPivot;
    const grip = this.dragGrip;
    if (!camera || !waist || !grip) return undefined;
    camera.updateMatrixWorld();
    const frame = this.frameIn(1, 1);
    const canvasX = frame.x + grip.x * frame.width;
    const canvasY = frame.y + grip.y * frame.height;
    const ray = new THREE.Vector3(canvasX * 2 - 1, 1 - canvasY * 2, 0.5)
      .unproject(camera)
      .sub(camera.position);
    const target = ray.multiplyScalar((waist.z - camera.position.z) / ray.z).add(camera.position);
    return { x: target.x - waist.x, y: target.y - waist.y };
  }

  /** 提起动作把腰部抬高了多少（以定位框高度为单位）。原生端据此让落点与看到的高度一致。 */
  getDragLift(): number | undefined {
    return this.dragLift.isDragging ? this.projectLift(this.dragLift.liftHeight) : undefined;
  }

  /** 腰部上移 offsetY（模型世界单位）在画面上对应的高度，以定位框高度为单位。 */
  private projectLift(offsetY: number): number {
    const camera = this.mounted?.rig?.camera;
    const waist = this.mounted?.animator?.waistPivot;
    if (!camera || !waist || offsetY === 0) return 0;
    camera.updateMatrixWorld();
    const rest = waist.clone().project(camera).y;
    const lifted = waist.clone().setY(waist.y + offsetY);
    return (lifted.project(camera).y - rest) / 2 / this.frameIn(1, 1).height;
  }

  /** 站立时头顶离窗口上缘的距离，以定位框高度为单位。 */
  private projectPetTop(mount: Mount): number | undefined {
    const camera = mount.rig?.camera;
    const height = mount.asset?.normalizedHeight;
    if (!camera || !height) return undefined;
    camera.updateMatrixWorld();
    const y = (1 - new THREE.Vector3(0, height, 0).project(camera).y) / 2;
    return this.toFrame({ x: 0, y }).y;
  }

  /** 整体上移画布来抬高桌宠：三维画面、特效与掩码都不必重算，大小与透视也不变。 */
  private applyRise(mount: Mount): void {
    const { canvas, fxCanvas } = mount;
    const { height } = this.frameIn(1, canvas.clientHeight || canvas.height);
    const density = canvas.clientHeight > 0 ? canvas.height / canvas.clientHeight : 1;
    // 对齐到物理像素，避免画面发虚。
    const offset = Math.round(this.rise.offset * height * density) / density;
    const transform = offset ? `translate3d(0, ${-offset}px, 0)` : '';
    for (const layer of [canvas, fxCanvas]) {
      if (layer?.style && layer.style.transform !== transform) layer.style.transform = transform;
    }
    this.options.onRise?.(offset / height, this.rise.rest);
  }

  /** 跟随拖拽位移摆动身体，返回桌宠是否恰好在这一刻被晃晕。 */
  handleDragMove(event: PetDragMoveEvent, nowMs = performance.now()): boolean {
    if (this.options.staticFrame || !this.visible || this.edgePeek.side !== null) return false;
    const dizzied = this.dragLift.pushMotion(event.dx, event.dy, nowMs);
    this.dragInertiaX = Math.max(-2.5, Math.min(2.5, this.dragInertiaX + event.dx * 0.04));
    this.dragInertiaY = Math.max(-2.5, Math.min(2.5, this.dragInertiaY + event.dy * 0.04));
    return dizzied;
  }

  /** 松手时桌宠是否还晕着。读取后即清除，避免重复结算。 */
  takeDragDizzy(nowMs = performance.now()): boolean {
    return this.dragLift.takeDizzy(nowMs);
  }

  setEdgePeekUrgent(urgent: EdgePeekUrgency, nowMs = performance.now()): void {
    this.edgePeek.setUrgent(urgent, nowMs);
  }

  triggerEdgePeekCaught(nowMs = performance.now()): 'startle' | 'surrender' {
    const stage = this.edgePeek.triggerCaught(nowMs);
    this.forceMaskRefresh = true;
    return stage;
  }

  triggerEdgePeekStartle(nowMs = performance.now()): void {
    this.triggerEdgePeekCaught(nowMs);
  }

  setMouseReactionEnabled(enabled: boolean, keepClick = false): void {
    if (!enabled) {
      if (this.mouseReactionEnabled) this.clearMouseReaction();
      if (!keepClick) this.pendingPointerClick = undefined;
    }
    this.mouseReactionEnabled = enabled;
  }

  handlePointer(
    event: PetPointerEvent,
    zone: PetHitZone | undefined,
    nowMs = performance.now(),
  ): PetSoundCue | undefined {
    const previous = this.lastPointer;
    const moved = !previous || event.dx !== previous.dx || event.dy !== previous.dy;
    this.lastPointer = event;
    if (moved && !event.pressed) this.lastPointerMovedAt = nowMs;

    if (this.edgePeek.side && this.visible && !this.options.staticFrame) {
      // 原地点击透明区域时，继续沿用已有的悬停状态。
      if (
        !event.hoveringPet &&
        !event.hoveringBubble &&
        (!previous || (!moved && !previous.hoveringPet && !previous.hoveringBubble)) &&
        event.pressed !== (previous?.pressed ?? false)
      )
        return undefined;
      const side = this.edgePeek.side;
      const reaction = this.edgePeek.handlePointer(event, nowMs);
      // 吸附到侧边后，记录鼠标位置以维持探头时的视线跟随。
      this.edgePointer = event;
      this.mouseReaction.handlePointer(event, undefined, nowMs);
      if (reaction.recoiled) {
        this.forceMaskRefresh = true;
        this.effects.trigger(
          {
            x: side === 'left' ? 0.16 : 0.84,
            y: 0.66,
            kind: 'sweat',
            bounce: 0,
            count: 1,
          },
          nowMs,
        );
        this.options.onEdgeRecoil?.(side, nowMs);
        return 'dodge';
      }
      return undefined;
    }
    if (this.edgePeek.isActive(nowMs) || this.dragLift.isActive(nowMs)) return undefined;
    if (!this.canReactToMouse()) return undefined;
    const resolvedZone = zone ?? (event.hoveringPet ? this.hitZoneAt(event.x, event.y) : undefined);
    const feedback = this.mouseReaction.handlePointer(
      event,
      resolvedZone,
      nowMs,
      this.mounted?.poseMask,
    );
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
      this.options.staticFrame ||
      !this.visible ||
      !this.mounted ||
      !isIdleActionAvailable(actionId, this.mounted.manifest.id) ||
      this.edgePeek.isActive(nowMs) ||
      this.dragLift.isActive(nowMs)
    )
      return false;
    this.resetPointer();
    this.idleEffects.clear();
    this.explicitIdleAction = true;
    this.idleChoreographer.triggerAction(actionId, nowMs, { durationMs });
    if (IDLE_ACTIONS[actionId].onlyPets) {
      this.expressions.clear();
      this.resetWorkAction();
      this.resetTaskFeedback();
      this.forceClipRestart = true;
    }
    this.forceMaskRefresh = true;
    return true;
  }

  interruptIdleAction(nowMs = performance.now()): void {
    const canRest =
      this.visible &&
      !this.options.staticFrame &&
      this.idleChoreographyEnabled &&
      this.state === 'idle';
    this.idleChoreographer.interrupt(canRest ? nowMs : undefined);
    this.clearIdlePlayback();
  }

  getActiveIdleAction(): IdleActionId | undefined {
    return this.idleChoreographer.activeAction;
  }

  setState(
    state: string,
    nowMs: number,
    restart = false,
    options?: { taskFeedback?: boolean; locomotion?: Locomotion },
  ): boolean {
    if (!this.hasAnimation(state)) {
      if (state !== 'idle') this.interruptIdleAction(nowMs);
      return false;
    }
    const prevState = this.state;
    const feedbackEnabled = options?.taskFeedback !== false;
    const changed = state !== prevState || feedbackEnabled !== this.taskFeedbackEnabled;
    this.state = state;
    this.taskFeedbackEnabled = feedbackEnabled;
    if (changed && state !== 'idle') this.clearMouseReaction();
    if (state !== 'idle' || (changed && !this.explicitIdleAction)) this.interruptIdleAction(nowMs);
    if (!changed && !restart) return true;
    // 走完后已在淡回站姿，不必再从头播放待机动作。
    const settling = this.locomotion !== undefined && state === 'idle';
    this.locomotion = options?.locomotion;

    const covered = this.edgePeek.isActive(nowMs) || this.dragLift.isActive(nowMs);
    const canTransition = this.visible && !this.options.staticFrame && !covered;
    const recoveryAt =
      canTransition && (state === 'idle' || state === 'running')
        ? (this.failureRecoveryAt ??
          (prevState === 'failed' && this.failedPose ? nowMs : undefined))
        : undefined;
    this.resetTaskFeedback();
    this.failureRecoveryAt = recoveryAt;
    this.taskCovered = feedbackEnabled && isTaskFeedbackState(state) && covered;

    const gracefulExit =
      canTransition &&
      isWorkExitState(state) &&
      (prevState === 'running' || this.workChoreographer.isExiting) &&
      this.workChoreographer.beginExit(nowMs, state);
    if (gracefulExit) {
      this.workEffects.clear();
    } else {
      this.resetWorkAction();
      this.startWorkAction(nowMs);
    }

    this.animationStartedAt = nowMs;
    this.animationEnded = false;
    this.forceClipRestart =
      (changed || restart) &&
      !gracefulExit &&
      !settling &&
      !this.locomotion &&
      (recoveryAt === undefined || recoveryAt === nowMs);
    this.forceMaskRefresh = true;
    if (this.options.staticFrame) {
      this.scheduleFrame();
    }
    return true;
  }

  setVisible(visible: boolean, nowMs: number): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (!visible) {
      const wasExplicit = this.explicitIdleAction;
      this.cancelFrame();
      this.effects.clear();
      this.resetWorkAction();
      this.resetTaskFeedback();
      this.mounted?.animator?.resetWorkPose();
      this.mounted?.animator?.resetHelmetFx();
      this.resetIdleChoreography();
      this.resetPointer();
      this.edgePointer = undefined;
      this.edgePeek.setHovered(false, nowMs);
      this.dragLift.reset();
      this.rise.finish();
      if (this.mounted) this.applyRise(this.mounted);
      this.expressions.clear();
      this.clearFxLayer();
      if (wasExplicit) this.options.onIdleActionEnd?.(nowMs);
      return;
    }
    this.animationStartedAt = nowMs;
    this.animationEnded = false;
    this.lastTickAt = nowMs;
    this.forceMaskRefresh = true;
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
    this.resetWorkAction();
    this.resetTaskFeedback();
    this.resetIdleChoreography();
    this.resetPointer();
    this.mouseReaction.reset();
    this.dragLift.reset();
    this.expressions.clear();
    this.clearFxLayer();
    this.teardownAsset(this.mounted);
    this.disposeRig(this.mounted?.rig);
    this.mounted = undefined;
    this.visible = false;
    this.state = 'idle';
    this.taskFeedbackEnabled = true;
    this.animationEnded = false;
  }

  private teardownAsset(mount: Mount | undefined): void {
    if (!mount) return;
    if (mount.animator && mount.rig) {
      mount.animator.dispose(mount.rig.scene);
    }
    if (mount.asset) {
      mount.rig?.scene.remove(mount.asset.root);
      mount.asset.dispose();
    }
    mount.animator = undefined;
    mount.asset = undefined;
    mount.loaded = false;
  }

  private disposeRig(rig: WebGlRig | undefined): void {
    if (!rig) return;
    const canvas = rig.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', rig.onLost);
    canvas.removeEventListener('webglcontextrestored', rig.onRestored);
    rig.workScene.dispose();
    rig.hitMask.dispose();
    rig.envTarget?.dispose();
    rig.shadowMesh.geometry.dispose();
    const shadowMat = rig.shadowMesh.material as THREE.MeshBasicMaterial;
    shadowMat.map?.dispose();
    shadowMat.dispose();
    rig.renderer.dispose();
  }

  private clearFxLayer(): void {
    const mount = this.mounted;
    if (mount?.fxContext && mount.fxCanvas) {
      mount.fxContext.clearRect(0, 0, mount.fxCanvas.width, mount.fxCanvas.height);
    }
  }

  private clearIdlePlayback(): void {
    this.explicitIdleAction = false;
    this.lastAutoIdleAction = undefined;
    this.idleExpressionId = undefined;
    this.idleEffects.clear();
  }

  private resetIdleChoreography(): void {
    this.idleChoreographer.reset();
    this.clearIdlePlayback();
  }

  private startWorkAction(nowMs: number): void {
    if (
      this.state === 'running' &&
      this.failureRecoveryAt === undefined &&
      this.visible &&
      this.mounted?.loaded &&
      !this.options.staticFrame &&
      !this.edgePeek.isActive(nowMs) &&
      !this.dragLift.isActive(nowMs)
    ) {
      this.workChoreographer.start(nowMs);
    }
  }

  private resetWorkAction(): void {
    this.workChoreographer.reset();
    this.workEffects.clear();
  }

  private resetTaskFeedback(): void {
    this.taskFeedback.reset();
    this.taskEffects.clear();
    this.taskCovered = false;
    this.failedPose = false;
    this.failureRecoveryAt = undefined;
  }

  private canReactToMouse(): boolean {
    return (
      !this.options.staticFrame &&
      this.visible &&
      Boolean(this.mounted?.loaded) &&
      this.state === 'idle' &&
      this.failureRecoveryAt === undefined &&
      !this.workChoreographer.isExiting &&
      this.mouseReactionEnabled &&
      !this.explicitIdleAction &&
      !this.dragLift.isDragging
    );
  }

  private clearMouseReaction(): void {
    this.mouseReaction.clear();
    this.mouseEffects.clear();
  }

  private resetPointer(): void {
    this.clearMouseReaction();
    this.pendingPointerClick = undefined;
    this.lastPointer = undefined;
    this.lastPointerMovedAt = -Infinity;
  }

  private applyPendingClick(canvas: HTMLCanvasElement, timestamp: number): void {
    const click = this.pendingPointerClick;
    if (!click) return;
    this.pendingPointerClick = undefined;
    if (timestamp - click.time > CLICK_HANDOFF_MS) return;
    const { width, height } = this.frameIn(
      canvas.clientWidth || canvas.width,
      canvas.clientHeight || canvas.height,
    );
    const stage = this.options.viewport?.(width, height) ?? { x: 0, y: 0, width, height };
    this.mouseReaction.petClick(
      click.x * width - (stage.x + stage.width / 2),
      click.y * height - (stage.y + stage.height * 0.28),
      timestamp,
    );
  }

  private resolveStateClip(state: string): VrmClipId {
    return isVrmClipAvailable(state, this.mounted?.manifest.id) ? state : 'idle';
  }

  private resolveWorkClip(work: WorkFrame): VrmClipId {
    switch (work.phase) {
      case 'enter':
        return 'work-enter';
      case 'sprint':
        return 'work-sprint';
      case 'thinking':
        return 'work-think';
      case 'confirm':
        return 'work-confirm';
      case 'exit':
        return 'work-exit';
      default:
        return 'work-typing';
    }
  }

  private resolveEdgeClip(pose: EdgePeekPose): VrmClipId {
    const side = pose.dock < 0 ? 'left' : 'right';
    switch (pose.clipKind) {
      case 'hide':
        return side === 'left' ? 'edge-hide-left' : 'edge-hide-right';
      case 'recoil':
        return side === 'left' ? 'edge-recoil-left' : 'edge-recoil-right';
      case 'caught':
        return side === 'left' ? 'edge-caught-left' : 'edge-caught-right';
      default:
        return side === 'left' ? 'edge-peek-left' : 'edge-peek-right';
    }
  }

  private cancelFrame(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  private scheduleFrame(): void {
    if (!this.visible || !this.mounted?.loaded || this.frame !== undefined) return;
    const frame = requestAnimationFrame((timestamp) => {
      if (this.frame !== frame) return;
      this.frame = undefined;
      this.tick(timestamp);
    });
    this.frame = frame;
  }

  private tick(timestamp: number, force = false): void {
    const mount = this.mounted;
    if (!this.visible || !mount?.loaded) return;

    const staticFrame = this.options.staticFrame;
    if (force || staticFrame || this.cadence.shouldDraw(timestamp)) {
      this.drawFrame(mount, timestamp, staticFrame);
    }
    if (!staticFrame) this.scheduleFrame();
  }

  private drawFrame(mount: Mount, timestamp: number, staticFrame?: boolean): void {
    const dtSec =
      this.lastTickAt === undefined
        ? 1 / 30
        : Math.max(0, Math.min(0.05, (timestamp - this.lastTickAt) / 1000));
    this.lastTickAt = timestamp;

    // 衰减拖拽惯性
    const decay = Math.exp(-8 * dtSec);
    this.dragInertiaX *= decay;
    this.dragInertiaY *= decay;

    const state = this.state;
    const edge = staticFrame ? undefined : this.edgePeek.sample(timestamp);
    const drag = staticFrame || edge ? undefined : this.dragLift.sample(timestamp);
    if (this.rise.update(timestamp, drag ? this.projectLift(drag.offsetY) : 0)) {
      this.applyRise(mount);
    }
    const explicitExpression = staticFrame ? undefined : this.expressions.sample(timestamp);
    const recovering =
      this.failureRecoveryAt !== undefined &&
      timestamp - this.failureRecoveryAt < SHARED_VRMA_CLIPS['failed-recover'].durationMs;
    if (this.failureRecoveryAt !== undefined && !recovering) {
      this.failureRecoveryAt = undefined;
      this.animationStartedAt = timestamp;
      this.startWorkAction(timestamp);
    }

    const wasExiting = this.workChoreographer.isExiting;
    const work =
      !staticFrame && !edge && !drag && !recovering
        ? state === 'running'
          ? this.workChoreographer.update(timestamp, {
              hasLookDirections: true,
              availableStates: ALL_AVAILABLE_STATES,
            })
          : this.workChoreographer.sampleExit(timestamp)
        : undefined;
    if (wasExiting && !work) this.animationStartedAt = timestamp;

    const hasTask = this.taskFeedbackEnabled && !staticFrame && isTaskFeedbackState(state);
    const taskCovered = hasTask && Boolean(drag || (edge && edge.phase !== 'urgent'));
    if (hasTask && !this.animationEnded && (taskCovered || this.taskCovered)) {
      // 放手或探出后从头播放，让提醒有完整的可见时长。
      this.animationStartedAt = timestamp;
      if (taskCovered !== this.taskCovered) this.taskFeedback.reset();
    }
    this.taskCovered = taskCovered;

    const startedAt = this.animationStartedAt;
    const elapsedMs = staticFrame ? 0 : Math.max(0, timestamp - startedAt);
    const baseClip = this.resolveStateClip(state);
    const clipSpec = SHARED_VRMA_CLIPS[baseClip];
    const durationMs =
      clipSpec.durationMs + (state === 'failed' && this.taskFeedbackEnabled ? FAILED_HOLD_MS : 0);
    const finishedOnce =
      !staticFrame &&
      !work &&
      !recovering &&
      !taskCovered &&
      !clipSpec.loop &&
      elapsedMs >= durationMs;
    const task =
      hasTask && !work && !recovering && !taskCovered
        ? this.taskFeedback.sample(state, elapsedMs)
        : undefined;
    this.failedPose = !edge && state === 'failed' && task !== undefined && elapsedMs >= 1000;

    if (task?.particle) {
      const inward = edge && edge.dock > 0 ? -1 : 1;
      const x = mount.anchors ? mount.anchors.headX + inward * 0.09 : 0.5 + inward * 0.14;
      const y = mount.anchors ? mount.anchors.headY - 0.035 : 0.28;
      this.taskEffects.trigger(
        {
          kind: task.particle,
          x: Math.max(0.08, Math.min(0.92, x)),
          y: Math.max(0.12, y),
          count: 1,
          bounce: 0,
        },
        timestamp,
      );
    }

    let activeExpression: ExpressionSample | undefined;
    let mouse;
    let targetClip: VrmClipId = baseClip;
    const position = { x: 0, y: 0, z: 0 };
    const rotation = { x: 0, y: 0, z: 0 };
    let waistPivotAngle: number | undefined;
    let lookX = 0;
    let lookY = 0;
    let lookActive = false;
    let scaleX = 1;
    let scaleY = 1;
    let choreography: IdleChoreographyFrame | undefined;
    let explicitIdleActionEnded = false;
    const stride =
      this.locomotion && !staticFrame && !edge && !drag && !work && !recovering
        ? sampleLocomotion(this.locomotion, state, elapsedMs, this.stridePx(mount, baseClip))
        : undefined;

    if (edge) {
      targetClip = this.resolveEdgeClip(edge);
      // 探头时控制横移幅度，让双手仍贴近边框；受惊后保留缩回屏外的幅度。
      const travel = edge.exposure < 0 ? 0.3 : 0.23;
      position.x = edge.dock * (0.92 - travel * edge.exposure);
      position.y = Math.abs(edge.dock) * (0.01 * edge.breath + 0.055 * edge.lift);
      rotation.z = edge.dock * (0.26 - 0.12 * Math.max(0, edge.exposure));

      // 将边缘快缩/探头瞬时横向速度注入 SpringBone，让呆毛与侧发在边框后产生滞后甩尾
      if (this.lastEdgePosX !== undefined && dtSec > 0) {
        const edgeVx = (position.x - this.lastEdgePosX) / dtSec;
        this.edgeInertiaX = Math.max(
          -2.2,
          Math.min(2.2, this.edgeInertiaX * Math.exp(-7 * dtSec) + edgeVx * 0.55),
        );
      } else {
        this.edgeInertiaX *= Math.exp(-7 * dtSec);
      }
      this.lastEdgePosX = position.x;

      if (edge.phase !== this.lastEdgePhase) {
        this.lastEdgePhase = edge.phase;
        this.forceMaskRefresh = true;
        if (edge.phase === 'urgent') this.forceClipRestart = true;
      }

      // 深藏潜伏期偶发一颗小鲸鱼换气泡泡作为捉迷藏线索
      if (this.edgePeek.consumeHideBubble(timestamp)) {
        const side = edge.dock < 0 ? 'left' : 'right';
        this.effects.trigger(
          {
            x: side === 'left' ? 0.11 : 0.89,
            y: 0.72,
            kind: 'bubble',
            bounce: 0,
            count: 1,
          },
          timestamp,
        );
      }

      if (this.edgePointer && edge.phase !== 'recoil') {
        lookActive = true;
        lookX = Math.max(-1, Math.min(1, this.edgePointer.dx / 360));
        lookY = Math.max(-1, Math.min(1, this.edgePointer.dy / 280));
      } else {
        lookActive = true;
        lookX = edge.lookX;
        lookY = edge.lookY;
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
      } else if (
        explicitExpression &&
        explicitExpression.priority >= (edge.phase === 'urgent' ? 4 : 3)
      ) {
        activeExpression = explicitExpression;
      } else if (
        edge.phase === 'urgent' &&
        (state === 'interrupted' || task?.clipId === 'ask-nudge')
      ) {
        activeExpression = task?.expression;
      } else if (edge.expression) {
        activeExpression = {
          id: edge.expression,
          elapsedMs: 260,
          durationMs: 1800,
          progress: 0.35,
          alpha: edge.expressionWeight,
          priority: 2,
        };
      } else if (explicitExpression) {
        activeExpression = explicitExpression;
      }
    } else {
      this.lastEdgePosX = undefined;
      this.lastEdgePhase = undefined;
      this.edgeInertiaX *= decay;
      if (!drag && this.canReactToMouse()) {
        this.applyPendingClick(mount.canvas, timestamp);
        mouse = this.mouseReaction.sample(timestamp, true);
        if (mouse.active || timestamp - this.lastPointerMovedAt < 2100) {
          lookActive = true;
          lookX = Math.max(-1, Math.min(1, (this.lastPointer?.dx ?? 0) / 280));
          lookY = Math.max(-1, Math.min(1, (this.lastPointer?.dy ?? 0) / 260));
        }
      }
    }

    if (mouse?.active) {
      position.x += mouse.transform.offsetX * 0.45;
      position.y -= mouse.transform.offsetY * 0.35;
      rotation.z -= mouse.transform.rotation * 0.35;
      scaleX *= mouse.transform.scaleX;
      scaleY *= mouse.transform.scaleY;
    }

    if (drag) {
      // 松手后立即舒展身体，落地时已接近站姿。
      targetClip = drag.active ? 'drag-dangle' : 'idle';
      position.x = drag.offsetX;
      position.y = drag.offsetY;
      // 角色在提起与落地的短暂过渡中位移较大，点击区域与 Windows 窗口裁剪需要逐帧跟上。
      if (drag.entrance < 1) this.forceMaskRefresh = true;
      waistPivotAngle = -drag.swingAngle;
      rotation.y = DRAG_FACING_YAW * drag.entrance;
      scaleX *= drag.scaleX;
      scaleY *= drag.scaleY;
      const dragExprId = dragLiftExpression(drag);
      if (dragExprId) {
        activeExpression = {
          id: dragExprId,
          elapsedMs:
            drag.dizzyMs ??
            (dragExprId === 'angry' ? Math.max(0, drag.heldMs - 2200) : drag.heldMs),
          durationMs: 2400,
          progress: 0.5,
          alpha: drag.accentAlpha,
          priority: 4,
        };
      }
    } else if (work) {
      targetClip = this.resolveWorkClip(work);
      const seat = mount.rig?.workScene.seatPosition;
      const seatX = seat?.x ?? 0.14;
      const seatY = seat?.y ?? 0.08;
      const seatZ = seat?.z ?? 0.06;
      const seatYaw = mount.rig?.workScene.seatYaw ?? -0.34;
      position.x = seatX * work.entrance;
      position.y = seatY * work.entrance;
      position.z = seatZ * work.entrance;
      rotation.y = seatYaw * work.entrance;
      lookActive = true;
      const look = mount.rig
        ? mount.rig.workScene.getLookDirection(work.lookTarget, work.phaseMs)
        : {
            lookX:
              work.lookTarget === 'user' ? 0.04 : work.lookTarget === 'keyboard' ? -0.22 : -0.56,
            lookY:
              work.lookTarget === 'thought' ? -0.26 : work.lookTarget === 'keyboard' ? 0.42 : 0.06,
          };
      lookX = look.lookX;
      lookY = look.lookY;
      if (work.expression) {
        activeExpression = {
          id: work.expression,
          elapsedMs: work.phaseMs,
          durationMs: work.phase === 'confirm' ? 1100 : 1400,
          progress: 0.5,
          alpha: (work.expressionWeight ?? 1) * Math.max(0.25, work.entrance),
          priority: 2,
        };
      }
      if (work.effects.length > 0) {
        const anchors = mount.rig?.workScene.getProjectedAnchors(mount.rig.camera);
        const projected = anchors && {
          screen: this.toFrame(anchors.screen),
          thought: this.toFrame(anchors.thought),
          keyboard: this.toFrame(anchors.keyboard),
        };
        for (const effect of work.effects) {
          let x = effect.x;
          let y = effect.y;
          if (effect.anchor === 'head' && mount.anchors) {
            x = Math.min(0.92, mount.anchors.headX + 0.09);
            y = Math.max(0.12, mount.anchors.headY - 0.02);
          } else if (projected && effect.anchor !== 'head') {
            x = projected[effect.anchor].x;
            y = projected[effect.anchor].y;
          }
          this.workEffects.trigger({ ...effect, x, y }, timestamp);
        }
      }
    } else if (!edge && recovering) {
      targetClip = 'failed-recover';
    } else if (!edge && this.locomotion) {
      if (stride?.clipProgress === undefined) targetClip = 'idle';
      if (stride) {
        lookActive = true;
        lookX = stride.lookX;
        lookY = stride.lookY;
        rotation.z += stride.lean;
      }
    } else if (!edge && task) {
      targetClip = task.clipId;
      activeExpression = task.expression;
      if (task.lookY !== undefined) {
        lookActive = true;
        lookY = task.lookY;
      }
    } else if (
      !staticFrame &&
      !edge &&
      !mouse?.active &&
      (this.explicitIdleAction || (state === 'idle' && this.idleChoreographyEnabled))
    ) {
      choreography = this.idleChoreographer.update(timestamp, {
        enabled: true,
        hasLookDirections: true,
        availableStates: ALL_AVAILABLE_STATES,
        petId: mount.manifest.id,
      });
      const wasExplicit = this.explicitIdleAction;
      this.explicitIdleAction &&= choreography.activeAction !== undefined;
      explicitIdleActionEnded = wasExplicit && !this.explicitIdleAction;
      const autoAction =
        !wasExplicit && !this.explicitIdleAction ? choreography.activeAction : undefined;
      if (autoAction && autoAction !== this.lastAutoIdleAction) {
        this.lastAutoIdleAction = autoAction;
        this.options.onIdleActionStart?.(autoAction, timestamp);
      } else if (!autoAction) {
        this.lastAutoIdleAction = undefined;
      }
      if (choreography.clipId) {
        targetClip = choreography.clipId;
      }
      if (choreography.yawRad !== undefined) {
        rotation.y += choreography.yawRad;
      }
      if (choreography.lookX !== undefined || choreography.lookY !== undefined) {
        lookActive = true;
        lookX = choreography.lookX ?? 0;
        lookY = choreography.lookY ?? 0;
      }
      if (choreography.activeAction === 'pacing') {
        position.x += choreography.transform.offsetX * 1.4;
      }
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
      } else {
        this.idleExpressionId = undefined;
      }
    } else {
      this.idleExpressionId = undefined;
    }

    if (
      !staticFrame &&
      !edge &&
      !drag?.active &&
      !work &&
      explicitExpression &&
      (!activeExpression || explicitExpression.priority > activeExpression.priority)
    ) {
      activeExpression = explicitExpression;
    }

    if (edge || drag || work) this.strideYaw = 0;
    else this.strideYaw += ((stride?.yaw ?? 0) - this.strideYaw) * (1 - Math.exp(-9 * dtSec));
    rotation.y += this.strideYaw;

    const bounce =
      staticFrame || edge || work || drag?.active ? undefined : this.effects.bounceAt(timestamp);
    if (bounce) {
      scaleX *= bounce.scaleX;
      scaleY *= bounce.scaleY;
      position.y -= bounce.offsetY * 0.4;
    }

    const command: VrmPoseCommand = {
      clipId: targetClip,
      clipProgress:
        choreography?.activeAction && IDLE_ACTIONS[choreography.activeAction].onlyPets
          ? choreography.progress
          : stride?.clipProgress,
      clipFadeSec: this.locomotion ? LOCOMOTION_FADE_SEC : undefined,
      expression: activeExpression?.id,
      expressionWeight: activeExpression?.alpha ?? 1,
      lookActive,
      lookX,
      lookY,
      position,
      rotation,
      waistPivotAngle,
      dizzy: drag?.dizzyMs !== undefined,
      inertiaX: edge
        ? this.edgeInertiaX
        : this.dragInertiaX + (choreography?.inertiaX ?? stride?.inertiaX ?? 0),
      inertiaY: this.dragInertiaY + (choreography?.inertiaY ?? 0),
      scaleX,
      scaleY,
    };

    const rig = mount.rig;
    const width = mount.canvas.width || 240;
    const height = mount.canvas.height || 440;
    const frame = this.frameIn(width, height);
    const stage = (this.options.viewport ?? fullFrame)(frame.width, frame.height);
    this.applyClip(mount, edge?.dock ? (edge.dock < 0 ? 'left' : 'right') : undefined);

    if (rig && !rig.contextLost && mount.animator && mount.asset) {
      rig.workScene.update(work, timestamp);
      mount.animator.update(dtSec, command, this.forceClipRestart);
      this.forceClipRestart = false;

      rig.shadowMesh.visible = !work && !edge;
      if (rig.shadowMesh.visible) {
        const shadowScale = drag ? Math.max(0.55, 1 - drag.entrance * 0.35) : 1;
        rig.shadowMesh.position.set(position.x, 0.002, position.z);
        rig.shadowMesh.scale.set(shadowScale, shadowScale, 1);
      }

      rig.renderer.render(rig.scene, rig.camera);
      mount.anchors = this.anchorsInFrame(rig.hitMask.projectAnchors(mount.asset.vrm, rig.camera));

      if (this.options.onPose) {
        const mask = rig.hitMask.sample(
          rig.renderer,
          rig.scene,
          rig.camera,
          width,
          height,
          timestamp,
          this.forceMaskRefresh,
        );
        this.forceMaskRefresh = false;
        if (mask) this.publishPose(mount, mask, frame, stage);
      }
    } else if (this.options.onPose && this.forceMaskRefresh) {
      // 无 WebGL 测试环境的确定性占位掩码
      this.forceMaskRefresh = false;
      const stageX = frame.x + stage.x;
      const stageY = frame.y + stage.y;
      const x0 = Math.max(0, Math.floor(stageX));
      const x1 = Math.min(width, Math.ceil(stageX + stage.width));
      const y0 = Math.max(0, Math.floor(stageY));
      const y1 = Math.min(height, Math.ceil(stageY + stage.height));
      const runs: [number, number, number][] = [];
      for (let y = y0; y < y1; y++) runs.push([y, x0, x1]);
      this.publishPose(mount, { width, height, runs }, frame, stage);
    }

    if (choreography?.effect) {
      for (const effect of [choreography.effect, ...(choreography.additionalEffects ?? [])]) {
        const anchors = mount.anchors;
        const origin =
          effect.anchor === 'face' && anchors
            ? { x: anchors.headX, y: anchors.headY - 0.025 }
            : effect.anchor === 'rightHand'
              ? anchors?.rightHand
              : undefined;
        this.idleEffects.trigger(
          origin ? { ...effect, ...origin } : effect,
          timestamp,
          command.clipProgress !== undefined,
        );
      }
    }
    this.drawFxOverlay(mount, timestamp, frame, stage, activeExpression, drag, edge, staticFrame);

    const sample: AnimationSample = {
      clipId: targetClip,
      frameIndex: Math.floor(elapsedMs / 33),
      finished: finishedOnce,
    };
    this.options.onDraw?.(performance.now(), state, sample);
    if (explicitIdleActionEnded && this.mounted === mount)
      this.options.onIdleActionEnd?.(timestamp);
    if (
      finishedOnce &&
      !this.animationEnded &&
      this.state === state &&
      this.animationStartedAt === startedAt &&
      this.visible &&
      this.mounted === mount
    ) {
      this.animationEnded = true;
      this.options.onAnimationEnd?.(state, timestamp);
    }
  }

  private drawFxOverlay(
    mount: Mount,
    timestamp: number,
    frame: FrameRect,
    stage: FrameRect,
    activeExpression: ExpressionSample | undefined,
    drag: DragLiftPose | undefined,
    edge: EdgePeekPose | undefined,
    staticFrame?: boolean,
  ): void {
    const ctx = mount.fxContext;
    const fxCanvas = mount.fxCanvas;
    if (!ctx || !fxCanvas) return;
    ctx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
    // 以下都在定位框坐标内绘制，粒子与符号可以飘到框外的透明边里。
    const { width, height } = frame;
    const inset = frame.x !== 0 || frame.y !== 0;
    if (inset) {
      ctx.save();
      ctx.translate(frame.x, frame.y);
    }

    // 将头顶表情符号锚定在 3D 头骨实时投影点上方
    const accentBounds: FrameRect = mount.anchors
      ? {
          x: mount.anchors.headX * width - stage.width * 0.5,
          y: mount.anchors.headY * height - stage.height * 0.24,
          width: stage.width,
          height: stage.height,
        }
      : stage;

    const identity: SpriteTransform = IDENTITY_TRANSFORM;
    if (activeExpression) {
      // 靠右边缘躲藏时把头顶表情符号镜像到左侧（屏幕内侧），避免被窗口边界裁切
      // 提起时角色面向左侧，符号同样放在脸前。
      const accentSide: 'left' | 'right' = drag || (edge && edge.dock > 0) ? 'left' : 'right';
      drawExpressionAccent(ctx, accentBounds, identity, activeExpression, true, 0.5, 1, accentSide);
    }
    if (
      edge &&
      edge.recoilFlash > 0 &&
      typeof ctx.save === 'function' &&
      typeof ctx.stroke === 'function'
    ) {
      const fromLeft = edge.dock < 0;
      const baseY = mount.anchors ? mount.anchors.headY * height : stage.y + stage.height * 0.36;
      const startX = fromLeft ? width * 0.04 : width * 0.96;
      const dir = fromLeft ? 1 : -1;
      const len = width * (0.14 + 0.06 * edge.recoilFlash);
      ctx.save();
      ctx.globalAlpha = 0.72 * edge.recoilFlash;
      ctx.strokeStyle = '#93c5fd';
      ctx.lineWidth = Math.max(1.5, width * 0.01);
      ctx.lineCap = 'round';
      for (const offset of [-14, 10]) {
        ctx.beginPath();
        ctx.moveTo(startX, baseY + offset);
        ctx.lineTo(startX + dir * len, baseY + offset * 0.55);
        ctx.stroke();
      }
      ctx.restore();
    }
    const { waist, hands, feet } = mount.anchors ?? {};
    if (drag && waist && hands && feet) {
      const toPixels = ({ x, y }: { x: number; y: number }) => ({
        x: x * width,
        y: y * height,
      });
      drawDragAccents(
        ctx,
        { waist: toPixels(waist), hands: toPixels(hands), feet: toPixels(feet) },
        stage.width / 160,
        drag,
      );
    }
    if (!staticFrame) {
      this.effects.drawParticles(ctx, width, height, timestamp);
      this.idleEffects.drawParticles(ctx, width, height, timestamp);
      this.mouseEffects.drawParticles(ctx, width, height, timestamp);
      this.workEffects.drawParticles(ctx, width, height, timestamp);
      this.taskEffects.drawParticles(ctx, width, height, timestamp);
    }
    if (inset) ctx.restore();
  }
}
