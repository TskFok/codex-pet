import * as THREE from 'three';
import type { WorkFrame, WorkLookTarget } from '../work-action';
import { DEFAULT_WORK_RIG_METRICS, type WorkRigMetrics } from './vrm-loader';

const STROKE_HEX = 0x26314f;
const WORK_SEAT_HIPS_RATIO = 0.62;
const STOOL_RIM_RADIUS = 0.168;
const STOOL_RIM_SCALE_X = 1.06;
const LOW_STOOL_TOP_Y = 0.14;
const LOWER_TORSO_CLEARANCE = 0.024;
const CODE_PALETTE = ['#8df2e6', '#c1b8ff', '#ffc1e0', '#ffe09e', '#86ccff'];
const CODE_ROWS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [
    [0, 22],
    [26, 30],
    [60, 42],
  ],
  [
    [12, 24],
    [40, 56],
  ],
  [
    [18, 34],
    [56, 26],
  ],
  [
    [18, 16],
    [38, 36],
    [78, 22],
  ],
  [
    [26, 40],
    [70, 18],
  ],
  [
    [12, 22],
    [38, 48],
  ],
  [
    [0, 32],
    [36, 52],
  ],
  [
    [14, 24],
    [42, 18],
    [64, 30],
  ],
];

export interface WorkSceneCalibration {
  seatPosition: THREE.Vector3;
  seatYaw: number;
  seatedHipsY: number;
  seatedChestY: number;
  seatedShoulderY: number;
  seatedHeadY: number;
  stoolTopY: number;
  keyboardTopY: number;
  keyboardCenter: THREE.Vector3;
  screenCenter: THREE.Vector3;
  thoughtCenter: THREE.Vector3;
}

export interface ProjectedWorkAnchors {
  screen: { x: number; y: number };
  thought: { x: number; y: number };
  keyboard: { x: number; y: number };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createToonGradient(): THREE.DataTexture {
  // 3 阶清脆二次元卡通明暗阶梯
  const data = new Uint8Array([155, 155, 165, 255, 218, 218, 226, 255, 255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function toonMat(
  color: number,
  gradientMap: THREE.DataTexture,
  emissive?: number,
  emissiveIntensity = 0,
): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({
    color,
    gradientMap,
    emissive: emissive ?? 0x000000,
    emissiveIntensity,
  });
}

function addOutline(mesh: THREE.Mesh, lineMat: THREE.LineBasicMaterial): void {
  const edges = new THREE.EdgesGeometry(mesh.geometry, 28);
  const line = new THREE.LineSegments(edges, lineMat);
  line.raycast = () => {};
  mesh.add(line);
}

interface AmbientBubble {
  mesh: THREE.Mesh;
  baseX: number;
  baseY: number;
  baseZ: number;
  speed: number;
  phase: number;
  drift: number;
}

/**
 * 方案 A：深海全息开放工位（零遮挡 + 动态骨骼自适应标定）。
 *
 * 空间构图原则：
 * 1. 主角居中偏右入座于无靠背深海软垫高脚凳，双脚自然悬空轻晃，身后长卷发与蓝白大鲸尾完全无椅背阻挡；
 * 2. 主全息代码屏与 R1 思维链副卡悬浮于画面左侧空域，与角色本体横向严格错位、零重叠；
 * 3. 手前仅放置极薄半透明悬浮全息键盘带，高度按角色真实肩/臂骨骼动态标定并强制低于胸口，
 *    确保女仆领结、围裙小鲸鱼、蓬蓬裙与双手全程 100% 清晰可见。
 */
export class WorkScene3D {
  readonly group = new THREE.Group();
  readonly seatPosition = new THREE.Vector3(0.14, 0.08, 0.06);
  readonly seatYaw = -0.34;
  calibration!: WorkSceneCalibration;

  private readonly gradientMap: THREE.DataTexture;
  private readonly outlineMat: THREE.LineBasicMaterial;
  private readonly holoFrameMat: THREE.LineBasicMaterial;

  // 主全息代码屏纹理
  private readonly screenCanvas: HTMLCanvasElement;
  private readonly screenCtx: CanvasRenderingContext2D | null;
  private readonly screenTexture: THREE.CanvasTexture;
  private readonly screenMat: THREE.MeshBasicMaterial;

  // R1 思维链副卡纹理
  private readonly thoughtCanvas: HTMLCanvasElement;
  private readonly thoughtCtx: CanvasRenderingContext2D | null;
  private readonly thoughtTexture: THREE.CanvasTexture;
  private readonly thoughtMat: THREE.MeshBasicMaterial;

  // 场景灯光
  private readonly screenLight: THREE.PointLight;
  private readonly kbLight: THREE.PointLight;

  // 可自适应校准的 3D 分组
  private readonly stoolGroup = new THREE.Group();
  private readonly stoolSeatGroup = new THREE.Group();
  private readonly stoolStem: THREE.Mesh;
  private readonly stoolFootRing: THREE.Mesh;
  private readonly stoolRingMat: THREE.MeshBasicMaterial;
  private stoolOnlyWhileSeated = false;

  private readonly holoScreenGroup = new THREE.Group();
  private readonly thoughtCardGroup = new THREE.Group();
  private readonly holoKbGroup = new THREE.Group();
  private readonly keyboardTopOffset: number;
  private readonly kbDeckMat: THREE.MeshBasicMaterial;
  private readonly kbRippleMesh: THREE.Mesh;
  private readonly kbRippleMat: THREE.MeshBasicMaterial;

  private readonly ambientGroup = new THREE.Group();
  private readonly bubbles: AmbientBubble[] = [];

  private readonly keyCaps: THREE.Mesh[] = [];
  private readonly keyBaseMat: THREE.MeshBasicMaterial;
  private readonly keyFnMat: THREE.MeshBasicMaterial;
  private readonly keyGlowMat: THREE.MeshBasicMaterial;

  private readonly tmpVec = new THREE.Vector3();
  private lastScreenDrawMs = -Infinity;
  private activeKeyIndex = -1;

  get keyboard(): THREE.Object3D {
    return this.holoKbGroup;
  }

  constructor(metrics: WorkRigMetrics = DEFAULT_WORK_RIG_METRICS) {
    this.group.name = 'work-scene-3d';
    this.group.visible = false;
    this.gradientMap = createToonGradient();
    this.outlineMat = new THREE.LineBasicMaterial({
      color: STROKE_HEX,
      transparent: true,
      opacity: 0.65,
    });
    this.holoFrameMat = new THREE.LineBasicMaterial({
      color: 0x8be8ff,
      transparent: true,
      opacity: 0.85,
    });

    // 主代码屏 Canvas
    this.screenCanvas = document.createElement('canvas');
    this.screenCanvas.width = 256;
    this.screenCanvas.height = 192;
    this.screenCtx = this.screenCanvas.getContext('2d');
    this.screenTexture = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTexture.colorSpace = THREE.SRGBColorSpace;
    this.screenTexture.minFilter = THREE.LinearFilter;
    this.screenMat = new THREE.MeshBasicMaterial({
      map: this.screenTexture,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
    });

    // R1 思维链副卡 Canvas
    this.thoughtCanvas = document.createElement('canvas');
    this.thoughtCanvas.width = 160;
    this.thoughtCanvas.height = 96;
    this.thoughtCtx = this.thoughtCanvas.getContext('2d');
    this.thoughtTexture = new THREE.CanvasTexture(this.thoughtCanvas);
    this.thoughtTexture.colorSpace = THREE.SRGBColorSpace;
    this.thoughtTexture.minFilter = THREE.LinearFilter;
    this.thoughtMat = new THREE.MeshBasicMaterial({
      map: this.thoughtTexture,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
    });

    // 全息键帽半透明材质（绝不挡住角色围裙与裙摆）
    this.keyBaseMat = new THREE.MeshBasicMaterial({
      color: 0xa6e8ff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.keyFnMat = new THREE.MeshBasicMaterial({
      color: 0x6ea8ff,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    });
    this.keyGlowMat = new THREE.MeshBasicMaterial({
      color: 0xb6fff2,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.kbDeckMat = new THREE.MeshBasicMaterial({
      color: 0x2f6ec4,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    this.kbRippleMat = new THREE.MeshBasicMaterial({
      color: 0x99ffe9,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.stoolRingMat = new THREE.MeshBasicMaterial({
      color: 0x74c6ff,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // 冷海蓝全息屏补光，照亮角色左颊与发梢
    this.screenLight = new THREE.PointLight(0x78ccff, 0, 2.2, 1.5);
    this.group.add(this.screenLight);

    // 键带青蓝微光，随敲击点亮双手与围裙下缘
    this.kbLight = new THREE.PointLight(0x88f5ff, 0, 1.4, 1.7);
    this.group.add(this.kbLight);

    [this.stoolStem, this.stoolFootRing] = this.buildBacklessStool();
    this.buildHoloMainScreen();
    this.buildThoughtSubCard();
    this.kbRippleMesh = this.buildHoloKeyboard();
    // 先测量已倾斜的键盘网格，计入键帽和键带两侧的高度差。
    this.holoKbGroup.rotation.set(0.22, this.seatYaw - 0.12, 0);
    this.keyboardTopOffset = new THREE.Box3().setFromObject(this.holoKbGroup).max.y;
    this.buildAmbientBubbles();

    this.calibrate(metrics);
  }

  private mesh(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    outline = true,
  ): THREE.Mesh {
    const m = new THREE.Mesh(geometry, material);
    if (outline) addOutline(m, this.outlineMat);
    return m;
  }

  /** 无靠背深海云朵软垫高脚凳：彻底释放身后的蓝白大鲸尾与波浪长发，绝无椅背穿模。 */
  private buildBacklessStool(): [stem: THREE.Mesh, footRing: THREE.Mesh] {
    this.stoolGroup.name = 'work-stool';

    const baseMat = toonMat(0xdce9ff, this.gradientMap);
    const stemMat = toonMat(0x88a5d8, this.gradientMap);
    const ringTrimMat = toonMat(0xf5f9ff, this.gradientMap);
    const cushionMat = toonMat(0x4b74c6, this.gradientMap);
    const cushionTopMat = toonMat(0x6e9ee8, this.gradientMap);

    // 柔和深海涟漪投影光环
    const floorRing = new THREE.Mesh(new THREE.RingGeometry(0.145, 0.215, 28), this.stoolRingMat);
    floorRing.rotation.x = -Math.PI / 2;
    floorRing.position.y = 0.003;
    this.stoolGroup.add(floorRing);

    // 小巧稳固圆底座（无笨重五星轮架）
    const baseDisc = this.mesh(new THREE.CylinderGeometry(0.125, 0.145, 0.018, 20), baseMat);
    baseDisc.position.y = 0.009;
    this.stoolGroup.add(baseDisc);

    // 纤细中心星辉金属支柱（高度随标定自动伸缩）
    const stem = this.mesh(new THREE.CylinderGeometry(0.02, 0.026, 1.0, 12), stemMat);
    this.stoolGroup.add(stem);

    // 小巧脚踏环（点缀高脚凳质感，位于小腿后侧绝不挡脚）
    const footRing = this.mesh(new THREE.TorusGeometry(0.078, 0.007, 8, 20), baseMat, false);
    footRing.rotation.x = Math.PI / 2;
    this.stoolGroup.add(footRing);

    // 蓝白双层圆润软垫以 seatGroup 的 y = 0 为标定基准。
    const rimShell = this.mesh(
      new THREE.CylinderGeometry(STOOL_RIM_RADIUS, 0.15, 0.036, 22),
      ringTrimMat,
    );
    rimShell.scale.set(STOOL_RIM_SCALE_X, 1, 0.95);
    rimShell.position.y = -0.032;
    this.stoolSeatGroup.add(rimShell);

    const pad = this.mesh(new THREE.CylinderGeometry(0.156, 0.164, 0.028, 22), cushionMat, false);
    pad.scale.set(1.04, 1, 0.94);
    pad.position.y = -0.012;
    this.stoolSeatGroup.add(pad);

    const topHighlight = this.mesh(
      new THREE.CylinderGeometry(0.124, 0.138, 0.008, 20),
      cushionTopMat,
      false,
    );
    topHighlight.scale.set(1.04, 1, 0.94);
    topHighlight.position.y = -0.002;
    this.stoolSeatGroup.add(topHighlight);

    this.stoolGroup.add(this.stoolSeatGroup);
    this.group.add(this.stoolGroup);
    return [stem, footRing];
  }

  /** 左侧浮空弧形全息代码主屏（横向位于 u ∈ [0.13, 0.39]，与主角零重叠）。 */
  private buildHoloMainScreen(): void {
    this.holoScreenGroup.name = 'work-holo-screen';

    const w = 0.42;
    const h = 0.28;

    // 淡蓝微透玻璃背板
    const backMat = new THREE.MeshBasicMaterial({
      color: 0x1a3f78,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const backPlane = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.024, h + 0.024), backMat);
    backPlane.position.z = -0.005;
    this.holoScreenGroup.add(backPlane);

    // 全息动态代码界面
    const screenPlane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.screenMat);
    screenPlane.position.z = 0.002;
    this.holoScreenGroup.add(screenPlane);

    // 极细发光青蓝边框
    const borderGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(w + 0.018, h + 0.018));
    const border = new THREE.LineSegments(borderGeo, this.holoFrameMat);
    border.raycast = () => {};
    border.position.z = 0.004;
    this.holoScreenGroup.add(border);

    // 底部纤细全息投影光条（暗示浮空能量来源）
    const emitterMat = new THREE.MeshBasicMaterial({
      color: 0x7ee6ff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const emitter = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.008, 0.012), emitterMat);
    emitter.position.set(0, -h * 0.5 - 0.022, 0);
    this.holoScreenGroup.add(emitter);

    this.group.add(this.holoScreenGroup);
  }

  /** 悬浮 R1 深度思考拓扑副卡（位于主屏上方微错层，thinking 阶段放大脉动）。 */
  private buildThoughtSubCard(): void {
    this.thoughtCardGroup.name = 'work-thought-card';

    const w = 0.22;
    const h = 0.125;

    const backMat = new THREE.MeshBasicMaterial({
      color: 0x1e498a,
      transparent: true,
      opacity: 0.26,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const backPlane = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.016, h + 0.016), backMat);
    backPlane.position.z = -0.004;
    this.thoughtCardGroup.add(backPlane);

    const facePlane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.thoughtMat);
    facePlane.position.z = 0.002;
    this.thoughtCardGroup.add(facePlane);

    const borderGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(w + 0.014, h + 0.014));
    const border = new THREE.LineSegments(borderGeo, this.holoFrameMat);
    border.raycast = () => {};
    border.position.z = 0.004;
    this.thoughtCardGroup.add(border);

    this.group.add(this.thoughtCardGroup);
  }

  /** 极薄半透明悬浮全息键盘带：厚度仅 0.008、低不透明度，绝不遮挡围裙小鲸鱼与裙摆。 */
  private buildHoloKeyboard(): THREE.Mesh {
    this.holoKbGroup.name = 'work-holo-keyboard';

    const deckW = 0.29;
    const deckH = 0.008;
    const deckD = 0.092;

    const deck = new THREE.Mesh(new THREE.BoxGeometry(deckW, deckH, deckD), this.kbDeckMat);
    deck.position.y = -deckH * 0.5;
    this.holoKbGroup.add(deck);

    const borderGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(deckW, deckH, deckD));
    const border = new THREE.LineSegments(borderGeo, this.holoFrameMat);
    border.raycast = () => {};
    border.position.y = -deckH * 0.5;
    this.holoKbGroup.add(border);

    // 3 行 × 8 列共 24 枚半透明浮空光键
    const keyGeo = new THREE.BoxGeometry(0.026, 0.005, 0.02);
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 8; col++) {
        const isFn = col === 7 || (row === 2 && col === 0);
        const cap = new THREE.Mesh(keyGeo, isFn ? this.keyFnMat : this.keyBaseMat);
        cap.position.set(-0.112 + col * 0.032, 0.003, -0.025 + row * 0.025);
        cap.userData.baseY = 0.003;
        cap.userData.defaultMat = cap.material;
        this.holoKbGroup.add(cap);
        this.keyCaps.push(cap);
      }
    }

    // 回车确认时从全息键带向外扩散的青绿涟漪光环
    const ripple = new THREE.Mesh(new THREE.RingGeometry(0.032, 0.044, 24), this.kbRippleMat);
    ripple.rotation.x = -Math.PI / 2;
    ripple.position.set(0.08, 0.006, 0.01);
    this.holoKbGroup.add(ripple);

    this.group.add(this.holoKbGroup);
    return ripple;
  }

  /** 深海微光气泡与数据菱形：仅点缀于左侧光屏周围，绝不侵入角色面部区域。 */
  private buildAmbientBubbles(): void {
    this.ambientGroup.name = 'work-ambient-bubbles';

    const bubbleMat = new THREE.MeshBasicMaterial({
      color: 0xa2eeff,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const diamondMat = new THREE.MeshBasicMaterial({
      color: 0xb6fff0,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });

    const specs = [
      {
        x: -0.52,
        y: 0.44,
        z: 0.06,
        r: 0.013,
        speed: 0.45,
        phase: 0.2,
        drift: 0.014,
        diamond: false,
      },
      {
        x: -0.21,
        y: 0.42,
        z: -0.05,
        r: 0.011,
        speed: 0.52,
        phase: 2.1,
        drift: 0.012,
        diamond: true,
      },
      {
        x: -0.49,
        y: 0.72,
        z: -0.02,
        r: 0.01,
        speed: 0.38,
        phase: 4.0,
        drift: 0.015,
        diamond: true,
      },
      {
        x: -0.18,
        y: 0.8,
        z: -0.06,
        r: 0.012,
        speed: 0.42,
        phase: 5.3,
        drift: 0.011,
        diamond: false,
      },
    ];
    for (const s of specs) {
      const geo = s.diamond
        ? new THREE.OctahedronGeometry(s.r, 0)
        : new THREE.SphereGeometry(s.r, 10, 8);
      const mesh = new THREE.Mesh(geo, s.diamond ? diamondMat : bubbleMat);
      mesh.position.set(s.x, s.y, s.z);
      this.ambientGroup.add(mesh);
      this.bubbles.push({
        mesh,
        baseX: s.x,
        baseY: s.y,
        baseZ: s.z,
        speed: s.speed,
        phase: s.phase,
        drift: s.drift,
      });
    }
    this.group.add(this.ambientGroup);
  }

  /**
   * 基于归一化 VRM 真实骨架动态校准高脚凳、全息键盘与双屏坐标。
   * 强制执行零遮挡几何不变式：keyboardTopY <= seatedChestY - 0.04。
   */
  calibrate(
    metrics: WorkRigMetrics = DEFAULT_WORK_RIG_METRICS,
    options?: { hasPoseCorrectives?: boolean; petId?: string },
  ): WorkSceneCalibration {
    const seatedLocalHipsY = metrics.hipsY * WORK_SEAT_HIPS_RATIO;
    // 估算坐姿脚底本地高度并自动抬升高脚凳，使双脚优雅悬空于 y ≈ 0.08~0.09
    const thighDrop = metrics.hipsY * 0.18;
    const localSoleY = seatedLocalHipsY - thighDrop - metrics.shinLen;
    const baseSeatOffsetY = clamp(0.088 - localSoleY, 0.05, 0.14);
    const lowerGarmentDrop = metrics.lowerGarmentDrop ?? 0;
    const localSkirtBottomY = seatedLocalHipsY - lowerGarmentDrop;
    const seatRadius = STOOL_RIM_RADIUS * STOOL_RIM_SCALE_X;
    const localTorsoBottomY = seatedLocalHipsY - (metrics.lowerTorso?.drop ?? 0);
    const supportUnderTorso =
      !options?.hasPoseCorrectives &&
      (metrics.lowerTorso?.radius ?? 0) >= seatRadius &&
      localTorsoBottomY <= localSoleY;
    const supportUnderSkirt =
      lowerGarmentDrop >= 0.12 &&
      !options?.hasPoseCorrectives &&
      localSkirtBottomY <= localSoleY + 0.025;
    this.stoolOnlyWhileSeated = options?.petId === 'deep-3d';
    // deepseek 的短腿会扫到坐垫，坐姿抬高 0.04 并沿用低凳标定。
    const seatedLift = this.stoolOnlyWhileSeated ? 0.04 : 0;
    // 宽躯干已垂到估算脚底以下，抬高坐姿，让整套凳体留在下方，并为俯身和摆尾留间隙。
    const seatOffsetY = supportUnderTorso
      ? Math.max(baseSeatOffsetY, LOW_STOOL_TOP_Y + LOWER_TORSO_CLEARANCE - localTorsoBottomY)
      : supportUnderSkirt
        ? clamp(0.188 + seatedLift - localSkirtBottomY, baseSeatOffsetY, 0.205 + seatedLift)
        : baseSeatOffsetY;

    const seatX = 0.14;
    const seatZ = 0.06;
    this.seatPosition.set(seatX, seatOffsetY, seatZ);

    const deltaY = seatedLocalHipsY - metrics.hipsY + seatOffsetY;
    const seatedHipsY = metrics.hipsY + deltaY;
    const seatedChestY = metrics.chestY + deltaY;
    const seatedShoulderY = metrics.shoulderY + deltaY;
    const seatedHeadY = metrics.headY + deltaY;

    // 长裙的坐垫沿裙底标定，并为弹簧骨和工作动作的下沉留出间隙。
    const stoolTopY =
      supportUnderTorso || this.stoolOnlyWhileSeated
        ? LOW_STOOL_TOP_Y
        : supportUnderSkirt
          ? clamp(localSkirtBottomY + seatOffsetY - 0.018, 0.14, 0.46)
          : clamp(seatedHipsY - 0.016, 0.22, 0.46);
    const avoidTail = supportUnderSkirt && metrics.hasTail;
    // 给向右后垂落的尾巴让出坐垫边缘的摆动空间。
    this.stoolGroup.position.set(
      seatX + (avoidTail ? -0.034 : 0.01),
      0,
      seatZ + (avoidTail ? 0.031 : -0.03),
    );
    const maxRadiusScale = avoidTail ? 0.81 : 0.88;
    const garmentRadius = metrics.lowerGarmentRadius || seatRadius;
    const radiusScale = supportUnderSkirt
      ? clamp(garmentRadius / seatRadius, maxRadiusScale - 0.08, maxRadiusScale)
      : 1;
    this.stoolSeatGroup.scale.set(radiusScale, 1, radiusScale);
    this.stoolSeatGroup.position.y = stoolTopY;
    const stemHeight = Math.max(0.04, stoolTopY - 0.042);
    this.stoolStem.scale.set(1, stemHeight, 1);
    this.stoolStem.position.y = 0.016 + stemHeight * 0.5;
    this.stoolFootRing.position.y = clamp(stoolTopY * 0.38, 0.052, 0.11);

    // 2. 全息键带动态锚定在手掌前下方，且严格低于胸部（确保女仆围裙与领结 100% 露出）
    const kbMaxY = seatedChestY - 0.04 - this.keyboardTopOffset;
    const kbDesiredY = seatedShoulderY - metrics.upperArmLen * 0.8;
    const kbY = Math.min(kbMaxY, Math.max(kbDesiredY, seatedHipsY + 0.008));
    // 尼禄的双手对准正前方的键位，键盘后沿给斗篷留出间隙。
    const compactReach = options?.petId === 'nero-padoru-3d';
    const kbYaw = this.seatYaw - (compactReach ? 0 : 0.12);
    const kbReach = compactReach
      ? 0.265
      : clamp(metrics.upperArmLen * 0.65 + metrics.forearmLen * 1.45, 0.21, 0.34);
    const kbX = seatX + Math.sin(kbYaw) * kbReach + (compactReach ? 0.015 : -0.012);
    const kbZ = seatZ + Math.cos(kbYaw) * kbReach + (compactReach ? 0 : 0.018);
    this.holoKbGroup.rotation.y = kbYaw;
    this.holoKbGroup.position.set(kbX, kbY, kbZ);

    // 3. 左侧弧形全息代码主屏与角色眼神齐平，横向严格位于角色左侧空域
    const seatLift = seatOffsetY - baseSeatOffsetY;
    const screenY = clamp(seatedHeadY + 0.08, 0.56 + seatLift, 0.72 + seatLift);
    const screenX = -0.36;
    const screenZ = 0.04;
    this.holoScreenGroup.position.set(screenX, screenY, screenZ);
    this.holoScreenGroup.rotation.set(0.03, 0.42, 0);

    // 4. R1 思维链副卡悬浮于主屏上方偏内，方便右手在 thinking 阶段伸手轻点
    const thoughtX = -0.33;
    const thoughtY = screenY + 0.205;
    const thoughtZ = -0.02;
    this.thoughtCardGroup.position.set(thoughtX, thoughtY, thoughtZ);
    this.thoughtCardGroup.rotation.set(0.05, 0.36, 0);

    // 5. 补光随屏幕与键带同步对齐
    this.screenLight.position.set(screenX + 0.22, screenY, screenZ + 0.15);
    this.kbLight.position.set(kbX, kbY + 0.06, kbZ + 0.04);

    this.calibration = {
      seatPosition: this.seatPosition.clone(),
      seatYaw: this.seatYaw,
      seatedHipsY,
      seatedChestY,
      seatedShoulderY,
      seatedHeadY,
      stoolTopY,
      keyboardTopY: kbY + this.keyboardTopOffset,
      keyboardCenter: new THREE.Vector3(kbX, kbY, kbZ),
      screenCenter: new THREE.Vector3(screenX, screenY, screenZ),
      thoughtCenter: new THREE.Vector3(thoughtX, thoughtY, thoughtZ),
    };
    return this.calibration;
  }

  /** 将 3D 全息主屏、R1 思维链副卡与悬浮键带投影至归一化窗口坐标 [0, 1]，供粒子系统精准锚定。 */
  getProjectedAnchors(camera: THREE.Camera): ProjectedWorkAnchors {
    const project = (worldPos: THREE.Vector3): { x: number; y: number } => {
      this.tmpVec.copy(worldPos);
      this.tmpVec.project(camera);
      return {
        x: clamp((this.tmpVec.x + 1) * 0.5, 0.04, 0.96),
        y: clamp((1 - this.tmpVec.y) * 0.5, 0.04, 0.96),
      };
    };
    return {
      screen: project(this.calibration.screenCenter),
      thought: project(this.calibration.thoughtCenter),
      keyboard: project(this.calibration.keyboardCenter),
    };
  }

  /** 根据语义视线目标返回连续归一化 lookX / lookY，让瞳孔与头骨真实看向全息屏/副卡/键带/用户。 */
  getLookDirection(target: WorkLookTarget, phaseMs: number): { lookX: number; lookY: number } {
    const microScan = 0.06 * Math.sin(phaseMs / 320);
    switch (target) {
      case 'thought':
        return { lookX: -0.62 + microScan * 0.5, lookY: -0.26 };
      case 'keyboard':
        return { lookX: -0.22 + microScan, lookY: 0.42 };
      case 'user':
        return { lookX: 0.04, lookY: -0.04 };
      default:
        return { lookX: -0.56 + microScan, lookY: 0.06 };
    }
  }

  private drawMainDashboard(frame: WorkFrame): void {
    const ctx = this.screenCtx;
    if (!ctx) return;
    const w = this.screenCanvas.width;
    const h = this.screenCanvas.height;

    ctx.clearRect(0, 0, w, h);

    // 深海玻璃态渐变底板
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, 'rgba(14, 34, 74, 0.92)');
    grad.addColorStop(0.55, 'rgba(24, 62, 118, 0.88)');
    grad.addColorStop(1, 'rgba(32, 92, 152, 0.86)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 顶栏状态条
    ctx.fillStyle = 'rgba(62, 118, 196, 0.65)';
    ctx.fillRect(0, 0, w, 20);
    ctx.fillStyle = '#9ee8ff';
    ctx.fillRect(10, 7, 74, 6);
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i === 0 ? '#ff93a8' : i === 1 ? '#ffe082' : '#8affd4';
      ctx.beginPath();
      ctx.arc(w - 36 + i * 11, 10, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // 左侧导航细栏
    ctx.fillStyle = 'rgba(34, 78, 146, 0.72)';
    ctx.fillRect(0, 20, 26, h - 20);
    const activeNavY = frame.phase === 'thinking' ? 76 : frame.phase === 'confirm' ? 104 : 44;
    ctx.fillStyle = '#74e8ff';
    ctx.fillRect(5, activeNavY, 16, 16);

    // 代码滚屏主视窗
    ctx.fillStyle = 'rgba(12, 28, 60, 0.82)';
    ctx.fillRect(34, 28, 144, 104);
    ctx.strokeStyle = frame.phase === 'sprint' ? '#92fff0' : '#64a8eb';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(34, 28, 144, 104);

    const rowHeight = 13;
    const scrollPx = (frame.scroll * 3.1) % (CODE_ROWS.length * rowHeight);
    const firstRow = Math.floor(scrollPx / rowHeight);
    ctx.save();
    ctx.beginPath();
    ctx.rect(36, 30, 140, 100);
    ctx.clip();
    for (let r = 0; r < 9; r++) {
      const idx = (firstRow + r) % CODE_ROWS.length;
      const y = 34 + r * rowHeight - (scrollPx % rowHeight);
      ctx.fillStyle = '#6f9ad8';
      ctx.fillRect(40, y, 6, 4.5);
      CODE_ROWS[idx]!.forEach(([offset, width], token) => {
        ctx.fillStyle = CODE_PALETTE[(idx + token) % CODE_PALETTE.length]!;
        ctx.fillRect(52 + offset, y, width, 4.8);
      });
    }
    ctx.restore();

    // 底部深海 Token 速率频谱柱
    ctx.fillStyle = 'rgba(20, 52, 102, 0.78)';
    ctx.fillRect(34, 139, 144, 44);
    const amp = frame.phase === 'sprint' ? 1.25 : frame.phase === 'thinking' ? 0.55 : 0.9;
    for (let i = 0; i < 11; i++) {
      const barH = clamp(
        8 +
          24 *
            amp *
            (0.5 + 0.5 * Math.sin(i * 1.35 + frame.scroll * 0.16 + frame.elapsedMs * 0.004)),
        6,
        34,
      );
      ctx.fillStyle = i % 2 === 0 ? '#78d8ff' : '#8df7e4';
      ctx.fillRect(41 + i * 12, 177 - barH, 7.2, barH);
    }

    // 右侧状态栏与阶段完成脉冲环
    ctx.fillStyle = 'rgba(26, 62, 120, 0.75)';
    ctx.fillRect(186, 28, 62, 155);
    const cx = 217;
    const cy = 74;
    ctx.strokeStyle = 'rgba(130, 214, 255, 0.35)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.stroke();

    const progressAngle =
      frame.completion > 0.02 ? Math.PI * 2 : ((frame.elapsedMs % 4000) / 4000) * Math.PI * 2;
    ctx.strokeStyle = frame.completion > 0.02 ? '#98ffe2' : '#7ae3ff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, 20, -Math.PI / 2, -Math.PI / 2 + progressAngle);
    ctx.stroke();

    if (frame.completion > 0.02) {
      ctx.save();
      ctx.globalAlpha = frame.completion;
      ctx.fillStyle = '#9dffdf';
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#154e68';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(cx - 5, cy);
      ctx.lineTo(cx - 1, cy + 4);
      ctx.lineTo(cx + 6, cy - 4);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.fillStyle = '#bfefff';
      ctx.fillRect(206, 72, 22, 4);
    }

    // 右下迷你指标条
    for (let i = 0; i < 3; i++) {
      const ratio = 0.45 + 0.45 * Math.abs(Math.sin(frame.elapsedMs * 0.002 + i * 1.4));
      ctx.fillStyle = 'rgba(104, 160, 232, 0.45)';
      ctx.fillRect(194, 118 + i * 19, 46, 8);
      ctx.fillStyle = i === 0 ? '#8ef5e2' : '#85cbff';
      ctx.fillRect(194, 118 + i * 19, 46 * ratio, 8);
    }

    if (frame.exitState === 'failed') {
      // 折叠前短闪警示色，保留错误标记直到屏幕收起。
      const flash = Math.max(0, 1 - frame.phaseMs / 180);
      ctx.fillStyle = `rgba(255, 70, 40, ${0.22 + 0.34 * flash})`;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#ffb071';
      ctx.fillRect(cx - 3, cy - 12, 6, 15);
      ctx.fillRect(cx - 3, cy + 7, 6, 6);
    }

    this.screenTexture.needsUpdate = true;
  }

  private drawThoughtCard(frame: WorkFrame): void {
    const ctx = this.thoughtCtx;
    if (!ctx) return;
    const w = this.thoughtCanvas.width;
    const h = this.thoughtCanvas.height;

    ctx.clearRect(0, 0, w, h);

    const thinking = frame.phase === 'thinking';
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, thinking ? 'rgba(20, 62, 126, 0.94)' : 'rgba(18, 46, 94, 0.84)');
    grad.addColorStop(1, thinking ? 'rgba(34, 110, 170, 0.90)' : 'rgba(26, 68, 124, 0.80)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 顶部 R1 标识栏
    ctx.fillStyle = thinking ? '#88fff0' : '#82c8ff';
    ctx.fillRect(10, 9, 44, 5);
    ctx.fillStyle = 'rgba(170, 236, 255, 0.55)';
    ctx.fillRect(60, 9, 28, 5);

    // 思维拓扑节点网络
    const pulse = thinking ? 0.65 + 0.35 * Math.sin(frame.phaseMs / 130) : 0.38;
    const nodes: ReadonlyArray<readonly [number, number]> = [
      [28, 52],
      [60, 34],
      [100, 36],
      [132, 54],
      [104, 76],
      [56, 76],
      [80, 54],
    ];
    ctx.strokeStyle = `rgba(148, 238, 255, ${0.28 + pulse * 0.62})`;
    ctx.lineWidth = thinking ? 1.8 : 1.3;
    const [hubX, hubY] = nodes[6]!;
    for (let i = 0; i < 6; i++) {
      const [x, y] = nodes[i]!;
      const [nextX, nextY] = nodes[(i + 1) % 6]!;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nextX, nextY);
      ctx.moveTo(x, y);
      ctx.lineTo(hubX, hubY);
      ctx.stroke();
    }

    const activeIdx = Math.floor(frame.elapsedMs / (thinking ? 180 : 420)) % nodes.length;
    nodes.forEach(([nx, ny], idx) => {
      const lit = thinking && (idx === activeIdx || idx === 6);
      ctx.fillStyle = lit ? '#b8fff0' : '#d8f6ff';
      ctx.beginPath();
      ctx.arc(nx, ny, lit ? 5.0 : 3.2, 0, Math.PI * 2);
      ctx.fill();
    });

    this.thoughtTexture.needsUpdate = true;
  }

  update(frame: WorkFrame | undefined, nowMs: number): void {
    const visible = Boolean(frame && frame.entrance > 0.005);
    this.group.visible = visible;
    if (!visible || !frame) {
      this.screenLight.intensity = 0;
      this.kbLight.intensity = 0;
      return;
    }

    const e = frame.entrance;
    // 起身和落座时双脚经过凳体所在区域，等进入完整坐姿再展开高脚凳。
    this.stoolGroup.visible = !this.stoolOnlyWhileSeated || e >= 1;
    // 软垫高脚凳随入场平稳显现，全息光屏与键带横向展开，退场时同步折叠收起
    this.stoolGroup.scale.set(0.84 + 0.16 * e, 0.84 + 0.16 * e, 0.84 + 0.16 * e);
    this.stoolRingMat.opacity = 0.28 * e + 0.08 * Math.sin(frame.elapsedMs / 380) * e;

    const screenHover = Math.sin(frame.elapsedMs / 620) * 0.006;
    this.holoScreenGroup.position.set(
      this.calibration.screenCenter.x,
      this.calibration.screenCenter.y + screenHover,
      this.calibration.screenCenter.z,
    );
    this.holoScreenGroup.scale.set(Math.max(0.05, e), 0.72 + 0.28 * e, 1);
    this.screenMat.opacity = 0.9 * e;

    // R1 思维链副卡：在 thinking 阶段温柔放大突出
    const thinkBoost = frame.phase === 'thinking' ? 1.1 : 1.0;
    const thoughtHover = Math.sin(frame.elapsedMs / 520 + 1.4) * 0.007;
    this.thoughtCardGroup.position.set(
      this.calibration.thoughtCenter.x,
      this.calibration.thoughtCenter.y + thoughtHover,
      this.calibration.thoughtCenter.z,
    );
    this.thoughtCardGroup.scale.set(
      Math.max(0.05, e) * thinkBoost,
      (0.7 + 0.3 * e) * thinkBoost,
      1,
    );
    this.thoughtMat.opacity = (frame.phase === 'thinking' ? 0.95 : 0.78) * e;

    // 极薄半透明悬浮键带
    this.holoKbGroup.scale.set(Math.max(0.05, e), 1, Math.max(0.05, e));
    this.kbDeckMat.opacity = 0.3 * e;
    this.holoFrameMat.opacity = 0.82 * e;
    this.holoFrameMat.color.setHex(frame.exitState === 'failed' ? 0xff8d61 : 0x8be8ff);

    // 确认回车涟漪扩散
    if (frame.completion > 0.02) {
      const rippleScale = 1 + (1 - frame.completion) * 2.4;
      this.kbRippleMesh.scale.set(rippleScale, rippleScale, 1);
      this.kbRippleMat.opacity = frame.completion * 0.75 * e;
    } else {
      this.kbRippleMat.opacity = 0;
    }

    // 漂浮深海气泡微动
    const tSec = frame.elapsedMs / 1000;
    for (const b of this.bubbles) {
      const cycleY = (tSec * b.speed * 0.14 + b.phase) % 0.22;
      b.mesh.position.set(
        b.baseX + Math.sin(tSec * 1.4 + b.phase) * b.drift,
        b.baseY + cycleY,
        b.baseZ,
      );
      b.mesh.rotation.y = tSec * 1.2 + b.phase;
      b.mesh.scale.setScalar(e);
    }

    // 动态冷海蓝补光与键带微光
    const pulse = 0.12 * Math.sin(frame.elapsedMs / 240);
    const thinkGlow = frame.phase === 'thinking' ? 0.25 : 0;
    this.screenLight.intensity = (1.1 + pulse + thinkGlow + frame.completion * 0.75) * e;
    this.kbLight.intensity = (0.28 + frame.keyGlow * 0.55 + frame.completion * 0.6) * e;

    // 同步高亮浮空按下的键帽
    if (this.activeKeyIndex >= 0 && this.activeKeyIndex < this.keyCaps.length) {
      const prev = this.keyCaps[this.activeKeyIndex]!;
      prev.material = prev.userData.defaultMat as THREE.Material;
      prev.position.y = prev.userData.baseY as number;
    }
    if (frame.keyGlow > 0.15 && frame.keyIndex >= 0 && this.keyCaps.length > 0) {
      const idx =
        frame.phase === 'confirm'
          ? this.keyCaps.length - 1
          : (frame.keyIndex * 5 + 3) % this.keyCaps.length;
      const cap = this.keyCaps[idx]!;
      cap.material = this.keyGlowMat;
      cap.position.y = (cap.userData.baseY as number) - 0.003 * frame.keyGlow;
      this.activeKeyIndex = idx;
    } else {
      this.activeKeyIndex = -1;
    }

    // 25 FPS 节流重绘 2D 屏幕与 R1 副卡纹理
    if (nowMs - this.lastScreenDrawMs >= 40) {
      this.lastScreenDrawMs = nowMs;
      this.drawMainDashboard(frame);
      this.drawThoughtCard(frame);
    }
  }

  dispose(): void {
    this.screenTexture.dispose();
    this.thoughtTexture.dispose();
    this.gradientMap.dispose();
    this.outlineMat.dispose();
    this.holoFrameMat.dispose();
    this.screenMat.dispose();
    this.thoughtMat.dispose();
    this.keyBaseMat.dispose();
    this.keyFnMat.dispose();
    this.keyGlowMat.dispose();
    this.kbDeckMat.dispose();
    this.kbRippleMat.dispose();
    this.stoolRingMat.dispose();
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : mesh.material
          ? [mesh.material]
          : [];
      for (const mat of mats) mat.dispose();
    });
  }
}
