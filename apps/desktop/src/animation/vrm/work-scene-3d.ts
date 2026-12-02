import * as THREE from 'three';
import type { WorkFrame } from '../work-action';

const STROKE_HEX = 0x26314f;
const CODE_PALETTE = ['#89e7db', '#bbb2ff', '#ffb7da', '#ffdb9a', '#86c8ff'];
const CODE_ROWS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[0, 18], [22, 26], [52, 34]],
  [[10, 20], [34, 48]],
  [[16, 28], [48, 22]],
  [[16, 14], [34, 30], [68, 20]],
  [[24, 34], [62, 16]],
  [[10, 18], [32, 42]],
  [[0, 28], [32, 44]],
  [[12, 20], [36, 16], [56, 26]],
];

function createToonGradient(): THREE.DataTexture {
  // 3 阶清脆二次元卡通明暗阶梯
  const data = new Uint8Array([
    155, 155, 165, 255,
    218, 218, 226, 255,
    255, 255, 255, 255,
  ]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function toonMat(color: number, gradientMap: THREE.DataTexture, emissive?: number, emissiveIntensity = 0): THREE.MeshToonMaterial {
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

/**
 * 全 3D 风格化工位场景（办公椅、书桌、动态代码显示器与真实蓝光、发光键盘、鼠标、台灯、咖啡杯、笔记本）。
 * 坐标系对齐归一化后的 3D 角色（角色脚底 y = 0、总高约 1.0）：
 * - 角色坐在右侧办公椅上（约 x = +0.16, z = -0.02），坐垫顶面高度约 y = 0.27
 * - 书桌与显示器位于左前方，自然形成桌下双腿遮挡与真实屏幕光照
 */
export class WorkScene3D {
  readonly group = new THREE.Group();
  private readonly gradientMap: THREE.DataTexture;
  private readonly outlineMat: THREE.LineBasicMaterial;
  private readonly screenCanvas: HTMLCanvasElement;
  private readonly screenCtx: CanvasRenderingContext2D | null;
  private readonly screenTexture: THREE.CanvasTexture;
  private readonly screenLight: THREE.PointLight;
  private readonly lampLight: THREE.PointLight;
  private readonly keyCaps: THREE.Mesh[] = [];
  private readonly keyBaseMat: THREE.MeshToonMaterial;
  private readonly keyGlowMat: THREE.MeshBasicMaterial;
  private lastScreenDrawMs = -Infinity;
  private activeKeyIndex = -1;

  /** 角色入座时在 3D 世界中的目标落位与朝向 */
  readonly seatPosition = new THREE.Vector3(0.18, 0.04, -0.04);
  readonly seatYaw = -0.22;

  constructor() {
    this.group.name = 'work-scene-3d';
    this.group.visible = false;
    this.gradientMap = createToonGradient();
    this.outlineMat = new THREE.LineBasicMaterial({ color: STROKE_HEX, transparent: true, opacity: 0.72 });

    this.screenCanvas = document.createElement('canvas');
    this.screenCanvas.width = 256;
    this.screenCanvas.height = 192;
    this.screenCtx = this.screenCanvas.getContext('2d');
    this.screenTexture = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTexture.colorSpace = THREE.SRGBColorSpace;
    this.screenTexture.minFilter = THREE.LinearFilter;

    this.keyBaseMat = toonMat(0xf4f8ff, this.gradientMap);
    this.keyGlowMat = new THREE.MeshBasicMaterial({ color: 0xa3fff1 });

    // 真实屏幕冷蓝补光，照亮角色面部与桌面
    this.screenLight = new THREE.PointLight(0x89ccff, 0, 2.2, 1.5);
    this.screenLight.position.set(-0.22, 0.62, 0.14);
    this.group.add(this.screenLight);

    // 暖色台灯微光
    this.lampLight = new THREE.PointLight(0xffe1a0, 0, 2.0, 1.6);
    this.lampLight.position.set(-0.34, 0.84, -0.02);
    this.group.add(this.lampLight);

    this.buildChair();
    this.buildDesk();
    this.buildMonitor();
    this.buildKeyboardAndMouse();
    this.buildLamp();
    this.buildCoffeeAndNotebook();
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

  private buildChair(): void {
    const chair = new THREE.Group();
    chair.position.set(0.2, 0, -0.08);
    chair.rotation.y = -0.28;

    const metalMat = toonMat(0x9fb3dc, this.gradientMap);
    const darkMat = toonMat(0x36436b, this.gradientMap);
    const shellMat = toonMat(0xf4f8ff, this.gradientMap);
    const cushionMat = toonMat(0x4a6db3, this.gradientMap);
    const cushionAccentMat = toonMat(0x7ca4e8, this.gradientMap);

    // 五星脚架与滑轮
    const hub = this.mesh(new THREE.CylinderGeometry(0.036, 0.044, 0.04, 12), darkMat);
    hub.position.y = 0.04;
    chair.add(hub);

    for (let i = 0; i < 5; i++) {
      const angle = (i * Math.PI * 2) / 5 + 0.3;
      const leg = this.mesh(new THREE.BoxGeometry(0.026, 0.02, 0.19), metalMat);
      leg.position.set(Math.sin(angle) * 0.09, 0.032, Math.cos(angle) * 0.09);
      leg.rotation.y = angle;
      chair.add(leg);

      const wheel = this.mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.02, 10), darkMat, false);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(Math.sin(angle) * 0.175, 0.018, Math.cos(angle) * 0.175);
      chair.add(wheel);
    }

    // 气压升降柱
    const stem = this.mesh(new THREE.CylinderGeometry(0.024, 0.028, 0.2, 12), darkMat);
    stem.position.y = 0.14;
    chair.add(stem);

    // 椅垫底座与软垫（顶面 y ≈ 0.285，精准承托坐姿角色）
    const seatShell = this.mesh(new THREE.CylinderGeometry(0.21, 0.19, 0.045, 20), shellMat);
    seatShell.scale.set(1.06, 1, 0.94);
    seatShell.position.y = 0.245;
    chair.add(seatShell);

    const seatPad = this.mesh(new THREE.CylinderGeometry(0.185, 0.19, 0.032, 20), cushionMat, false);
    seatPad.scale.set(1.04, 1, 0.92);
    seatPad.position.y = 0.27;
    chair.add(seatPad);

    // 靠背（在角色身后 -Z 方向）
    const backShell = this.mesh(new THREE.BoxGeometry(0.36, 0.44, 0.052), shellMat);
    backShell.position.set(0, 0.51, -0.175);
    backShell.rotation.x = -0.12;
    chair.add(backShell);

    const backPad = this.mesh(new THREE.BoxGeometry(0.3, 0.36, 0.032), cushionMat);
    backPad.position.set(0, 0.51, -0.148);
    backPad.rotation.x = -0.12;
    chair.add(backPad);

    const headPillow = this.mesh(new THREE.BoxGeometry(0.22, 0.1, 0.045), cushionAccentMat);
    headPillow.position.set(0, 0.67, -0.155);
    headPillow.rotation.x = -0.12;
    chair.add(headPillow);

    // 扶手
    for (const side of [-1, 1]) {
      const armPost = this.mesh(new THREE.BoxGeometry(0.025, 0.14, 0.03), metalMat);
      armPost.position.set(side * 0.2, 0.33, -0.02);
      chair.add(armPost);
      const armPad = this.mesh(new THREE.BoxGeometry(0.045, 0.026, 0.2), shellMat);
      armPad.position.set(side * 0.2, 0.4, 0.02);
      chair.add(armPad);
    }

    this.group.add(chair);
  }

  private buildDesk(): void {
    const desk = new THREE.Group();
    desk.position.set(-0.08, 0, 0.24);
    desk.rotation.y = 0.24;

    const topMat = toonMat(0xf7fbff, this.gradientMap);
    const trimMat = toonMat(0xc8d8f2, this.gradientMap);
    const padMat = toonMat(0x7ca9ea, this.gradientMap);

    // 桌面（顶面高度 y = 0.45，位于角色膝盖上方、手肘高度）
    const tabletop = this.mesh(new THREE.BoxGeometry(0.86, 0.042, 0.44), topMat);
    tabletop.position.y = 0.43;
    desk.add(tabletop);

    // 蓝白桌垫
    const deskMat = this.mesh(new THREE.BoxGeometry(0.5, 0.008, 0.26), padMat);
    deskMat.position.set(0.08, 0.454, -0.02);
    desk.add(deskMat);

    // 四条斜支撑桌腿
    const legCoords: ReadonlyArray<readonly [number, number]> = [
      [-0.36, -0.16],
      [0.36, -0.16],
      [-0.36, 0.16],
      [0.36, 0.16],
    ];
    for (const [lx, lz] of legCoords) {
      const leg = this.mesh(new THREE.BoxGeometry(0.042, 0.42, 0.042), trimMat);
      leg.position.set(lx, 0.21, lz);
      desk.add(leg);
    }

    this.group.add(desk);
  }

  private buildMonitor(): void {
    const monitor = new THREE.Group();
    monitor.position.set(-0.34, 0.45, 0.17);
    monitor.rotation.y = 0.68;

    const silverMat = toonMat(0xeef5ff, this.gradientMap);
    const standMat = toonMat(0x7b93c4, this.gradientMap);
    const bezelMat = toonMat(0x283a68, this.gradientMap);

    // 底座与支架
    const base = this.mesh(new THREE.CylinderGeometry(0.09, 0.105, 0.018, 16), standMat);
    base.position.y = 0.009;
    monitor.add(base);

    const neck = this.mesh(new THREE.BoxGeometry(0.045, 0.12, 0.026), standMat);
    neck.position.set(0, 0.075, -0.02);
    neck.rotation.x = -0.1;
    monitor.add(neck);

    // 显示器机身
    const body = this.mesh(new THREE.BoxGeometry(0.46, 0.34, 0.036), silverMat);
    body.position.set(0, 0.27, 0);
    monitor.add(body);

    const bezel = this.mesh(new THREE.BoxGeometry(0.43, 0.31, 0.01), bezelMat, false);
    bezel.position.set(0, 0.27, 0.016);
    monitor.add(bezel);

    // 动态代码仪表盘屏幕
    const screenMat = new THREE.MeshBasicMaterial({ map: this.screenTexture });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.28), screenMat);
    screen.position.set(0, 0.27, 0.023);
    monitor.add(screen);

    // 屏幕左下角的黄色便利贴
    const stickyMat = toonMat(0xfff1a8, this.gradientMap);
    const sticky = this.mesh(new THREE.BoxGeometry(0.055, 0.055, 0.004), stickyMat);
    sticky.position.set(-0.16, 0.12, 0.023);
    sticky.rotation.z = -0.12;
    monitor.add(sticky);

    this.group.add(monitor);
  }

  private buildKeyboardAndMouse(): void {
    const kb = new THREE.Group();
    kb.position.set(0.01, 0.455, 0.19);
    kb.rotation.y = 0.24;

    const frameMat = toonMat(0xdce8ff, this.gradientMap);
    const funcKeyMat = toonMat(0x6e8fd9, this.gradientMap);

    const chassis = this.mesh(new THREE.BoxGeometry(0.32, 0.022, 0.12), frameMat);
    chassis.position.y = 0.011;
    kb.add(chassis);

    // 3 行 × 9 列微型立体键帽，支持实时打字高亮反馈
    const keyGeo = new THREE.BoxGeometry(0.026, 0.012, 0.024);
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 9; col++) {
        const isFn = col >= 7 || (row === 2 && col === 0);
        const cap = new THREE.Mesh(keyGeo, isFn ? funcKeyMat : this.keyBaseMat);
        cap.position.set(-0.125 + col * 0.031, 0.026, -0.034 + row * 0.032);
        cap.userData.baseY = 0.026;
        cap.userData.defaultMat = cap.material;
        kb.add(cap);
        this.keyCaps.push(cap);
      }
    }

    // 鼠标
    const mouseMat = toonMat(0xd5e8ff, this.gradientMap);
    const mouse = this.mesh(new THREE.SphereGeometry(0.036, 12, 10), mouseMat);
    mouse.scale.set(0.85, 0.55, 1.25);
    mouse.position.set(0.22, 0.018, 0.01);
    kb.add(mouse);

    this.group.add(kb);
  }

  private buildLamp(): void {
    const lamp = new THREE.Group();
    lamp.position.set(-0.46, 0.45, 0.14);
    lamp.rotation.y = 0.4;

    const armMat = toonMat(0x88a9e3, this.gradientMap);
    const shadeMat = toonMat(0xeff5ff, this.gradientMap);
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xfff3cf });

    const base = this.mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.018, 14), armMat);
    base.position.y = 0.009;
    lamp.add(base);

    const pole = this.mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.4, 10), armMat);
    pole.position.set(0, 0.21, 0);
    lamp.add(pole);

    const arm = this.mesh(new THREE.CylinderGeometry(0.01, 0.012, 0.2, 10), armMat);
    arm.position.set(0.08, 0.42, 0.02);
    arm.rotation.z = -1.25;
    lamp.add(arm);

    const shade = this.mesh(new THREE.ConeGeometry(0.075, 0.09, 14), shadeMat);
    shade.position.set(0.17, 0.42, 0.03);
    shade.rotation.z = 0.35;
    lamp.add(shade);

    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), bulbMat);
    bulb.position.set(0.18, 0.385, 0.03);
    lamp.add(bulb);

    this.group.add(lamp);
  }

  private buildCoffeeAndNotebook(): void {
    const props = new THREE.Group();
    props.position.set(-0.18, 0.45, 0.33);
    props.rotation.y = 0.24;

    const saucerMat = toonMat(0xdca878, this.gradientMap);
    const mugMat = toonMat(0xf8fbff, this.gradientMap);
    const coffeeMat = new THREE.MeshBasicMaterial({ color: 0x9c623d });
    const coverMat = toonMat(0x5d82c7, this.gradientMap);
    const pageMat = toonMat(0xfff9ec, this.gradientMap);
    const penMat = toonMat(0x4b74c9, this.gradientMap);

    // 咖啡杯与木垫
    const saucer = this.mesh(new THREE.CylinderGeometry(0.052, 0.054, 0.01, 14), saucerMat);
    saucer.position.set(0.02, 0.005, -0.02);
    props.add(saucer);

    const mug = this.mesh(new THREE.CylinderGeometry(0.038, 0.032, 0.072, 14), mugMat);
    mug.position.set(0.02, 0.045, -0.02);
    props.add(mug);

    const liquid = new THREE.Mesh(new THREE.CircleGeometry(0.033, 14), coffeeMat);
    liquid.rotation.x = -Math.PI / 2;
    liquid.position.set(0.02, 0.082, -0.02);
    props.add(liquid);

    const handle = this.mesh(new THREE.TorusGeometry(0.02, 0.006, 8, 12), mugMat, false);
    handle.position.set(0.056, 0.046, -0.02);
    props.add(handle);

    // 笔记本与笔
    const cover = this.mesh(new THREE.BoxGeometry(0.16, 0.012, 0.11), coverMat);
    cover.position.set(-0.14, 0.008, 0.03);
    cover.rotation.y = -0.18;
    props.add(cover);

    const pages = this.mesh(new THREE.BoxGeometry(0.15, 0.01, 0.1), pageMat);
    pages.position.set(-0.138, 0.017, 0.03);
    pages.rotation.y = -0.18;
    props.add(pages);

    const pen = this.mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.13, 8), penMat);
    pen.rotation.z = Math.PI / 2;
    pen.rotation.y = 0.52;
    pen.position.set(-0.04, 0.018, 0.06);
    props.add(pen);

    this.group.add(props);
  }

  private drawDashboard(frame: WorkFrame): void {
    const ctx = this.screenCtx;
    if (!ctx) return;
    const w = this.screenCanvas.width;
    const h = this.screenCanvas.height;

    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#162952');
    grad.addColorStop(0.55, '#21457d');
    grad.addColorStop(1, '#2c5d9e');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 顶栏与侧栏
    ctx.fillStyle = '#385c9c';
    ctx.fillRect(0, 0, w, 18);
    ctx.fillStyle = '#86c2ff';
    ctx.fillRect(10, 6, 72, 6);
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i === 0 ? '#ff8b9e' : i === 1 ? '#ffd87a' : '#85f2c8';
      ctx.beginPath();
      ctx.arc(w - 36 + i * 11, 9, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#2d5399';
    ctx.fillRect(0, 18, 30, h - 18);
    ctx.fillStyle = '#4e83d4';
    ctx.fillRect(4, 48, 22, 18);

    // 代码滚动区
    ctx.fillStyle = '#152a54';
    ctx.fillRect(38, 26, 126, 98);
    ctx.strokeStyle = '#5489cf';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(38, 26, 126, 98);

    const rowHeight = 12;
    const scrollPx = (frame.scroll * 3.1) % (CODE_ROWS.length * rowHeight);
    const firstRow = Math.floor(scrollPx / rowHeight);
    ctx.save();
    ctx.beginPath();
    ctx.rect(40, 28, 122, 94);
    ctx.clip();
    for (let r = 0; r < 9; r++) {
      const idx = (firstRow + r) % CODE_ROWS.length;
      const y = 32 + r * rowHeight - (scrollPx % rowHeight);
      ctx.fillStyle = '#688bc7';
      ctx.fillRect(44, y, 6, 4);
      CODE_ROWS[idx].forEach(([offset, width], token) => {
        ctx.fillStyle = CODE_PALETTE[(idx + token) % CODE_PALETTE.length];
        ctx.fillRect(55 + offset, y, width, 4.5);
      });
    }
    ctx.restore();

    // 底部波形柱状图
    ctx.fillStyle = '#1e3f75';
    ctx.fillRect(38, 132, 126, 50);
    for (let i = 0; i < 9; i++) {
      const barH = 10 + 24 * (0.5 + 0.5 * Math.sin(i * 1.45 + frame.scroll * 0.14));
      ctx.fillStyle = '#6ba6f5';
      ctx.fillRect(46 + i * 12.5, 174 - barH, 7.5, barH);
    }

    // 右侧思维拓扑节点
    ctx.fillStyle = '#244a88';
    ctx.fillRect(172, 26, 74, 72);
    const pulse = frame.phase === 'thinking' ? 0.65 + 0.35 * Math.sin(frame.phaseMs / 140) : 0.45;
    const nodes: ReadonlyArray<readonly [number, number]> = [
      [188, 56], [206, 40], [230, 44], [232, 74], [200, 82], [209, 60],
    ];
    ctx.strokeStyle = `rgba(140, 224, 255, ${0.3 + pulse * 0.6})`;
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.moveTo(nodes[i][0], nodes[i][1]);
      ctx.lineTo(nodes[(i + 1) % 5][0], nodes[(i + 1) % 5][1]);
      ctx.moveTo(nodes[i][0], nodes[i][1]);
      ctx.lineTo(nodes[5][0], nodes[5][1]);
      ctx.stroke();
    }
    for (const [nx, ny] of nodes) {
      ctx.fillStyle = '#d4f8ff';
      ctx.beginPath();
      ctx.arc(nx, ny, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // 右下任务完成徽章
    ctx.fillStyle = '#264d8d';
    ctx.fillRect(172, 106, 74, 76);
    if (frame.completion > 0.02) {
      ctx.save();
      ctx.globalAlpha = frame.completion;
      ctx.fillStyle = '#238288';
      ctx.fillRect(178, 126, 62, 34);
      ctx.strokeStyle = '#9fffe1';
      ctx.lineWidth = 2;
      ctx.strokeRect(178, 126, 62, 34);
      ctx.fillStyle = '#a4ffd9';
      ctx.beginPath();
      ctx.arc(194, 143, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d4ffef';
      ctx.fillRect(208, 138, 24, 4);
      ctx.fillRect(208, 146, 16, 3.5);
      ctx.restore();
    } else {
      ctx.fillStyle = '#4f7ec7';
      ctx.fillRect(180, 118, 56, 12);
      ctx.fillRect(180, 138, 48, 12);
      ctx.fillRect(180, 158, 52, 12);
    }

    this.screenTexture.needsUpdate = true;
  }

  update(frame: WorkFrame | undefined, nowMs: number): void {
    const visible = Boolean(frame && frame.entrance > 0.005);
    this.group.visible = visible;
    if (!visible || !frame) {
      this.screenLight.intensity = 0;
      this.lampLight.intensity = 0;
      return;
    }

    // 弹性入场缩放
    const s = 0.72 + 0.28 * frame.entrance;
    this.group.scale.set(s, s, s);
    this.group.position.y = (1 - frame.entrance) * -0.08;

    // 动态蓝光随代码阶段与完成状态脉动
    const pulse = 0.1 * Math.sin(frame.elapsedMs / 240);
    this.screenLight.intensity = (1.15 + pulse + frame.completion * 0.75) * frame.entrance;
    this.lampLight.intensity = 0.55 * frame.entrance;

    // 同步发光按下的键帽
    if (this.activeKeyIndex >= 0 && this.activeKeyIndex < this.keyCaps.length) {
      const prev = this.keyCaps[this.activeKeyIndex];
      prev.material = prev.userData.defaultMat as THREE.Material;
      prev.position.y = prev.userData.baseY as number;
    }
    if (frame.keyGlow > 0.15 && frame.keyIndex >= 0 && this.keyCaps.length > 0) {
      const idx =
        frame.phase === 'confirm'
          ? this.keyCaps.length - 1
          : (frame.keyIndex * 5 + 3) % this.keyCaps.length;
      const cap = this.keyCaps[idx];
      cap.material = this.keyGlowMat;
      cap.position.y = (cap.userData.baseY as number) - 0.004 * frame.keyGlow;
      this.activeKeyIndex = idx;
    } else {
      this.activeKeyIndex = -1;
    }

    // 25 FPS 节流重绘 2D 屏幕仪表盘纹理，降低 CPU 开销
    if (nowMs - this.lastScreenDrawMs >= 40) {
      this.lastScreenDrawMs = nowMs;
      this.drawDashboard(frame);
    }
  }

  dispose(): void {
    this.screenTexture.dispose();
    this.gradientMap.dispose();
    this.outlineMat.dispose();
    this.keyBaseMat.dispose();
    this.keyGlowMat.dispose();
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
