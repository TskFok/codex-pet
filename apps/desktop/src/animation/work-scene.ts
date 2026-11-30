import type { FrameRect } from '../types';
import type { WorkFrame } from './work-action';

export const WORK_WIDTH = 240;
export const WORK_HEIGHT = 180;
const STROKE = '#26314f';
const TAU = 2 * Math.PI;
type Context = CanvasRenderingContext2D;
type Point = readonly [number, number];
type Paint = string | CanvasGradient;

export interface WorkScene {
  x: number;
  y: number;
  scale: number;
  clip: FrameRect;
}

export function canDrawWorkScene(ctx: Context): boolean {
  return typeof ctx.save === 'function' && typeof ctx.restore === 'function' &&
    typeof ctx.translate === 'function' && typeof ctx.scale === 'function' &&
    typeof ctx.rotate === 'function' && typeof ctx.transform === 'function' &&
    typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' &&
    typeof ctx.lineTo === 'function' && typeof ctx.quadraticCurveTo === 'function' &&
    typeof ctx.bezierCurveTo === 'function' && typeof ctx.closePath === 'function' &&
    typeof ctx.rect === 'function' && typeof ctx.clip === 'function' &&
    typeof ctx.fill === 'function' && typeof ctx.stroke === 'function' &&
    typeof ctx.fillRect === 'function' && typeof ctx.ellipse === 'function' &&
    typeof ctx.createLinearGradient === 'function' && typeof ctx.createRadialGradient === 'function';
}

/** 舞台贴底，异形窗口用等比留白容纳完整的 4:3 工位。 */
export function workScene(viewport: FrameRect, width: number, height: number): WorkScene | undefined {
  const top = Math.max(0, viewport.y);
  const stageHeight = height - top;
  const scale = Math.min(width / WORK_WIDTH, stageHeight / WORK_HEIGHT);
  if (!(scale > 0) || Math.ceil(top) >= height) return undefined;
  return {
    x: (width - WORK_WIDTH * scale) / 2,
    y: height - WORK_HEIGHT * scale,
    scale,
    clip: { x: 0, y: top, width, height: stageHeight },
  };
}

/** 以脚底为锚缩放，220ms 内从普通视口移入右侧坐垫。 */
export function workSpriteBounds(scene: WorkScene, normal: FrameRect, entrance: number): FrameRect {
  const scale = scene.scale * 0.89 * Math.min(160 / normal.width, 180 / normal.height);
  const width = normal.width * (1 + (scale - 1) * entrance);
  const height = normal.height * (1 + (scale - 1) * entrance);
  const center = normal.x + normal.width / 2;
  const foot = normal.y + normal.height;
  return {
    x: center + (scene.x + 153 * scene.scale - center) * entrance - width / 2,
    y: foot + (scene.y + 163 * scene.scale - foot) * entrance - height,
    width, height,
  };
}

export function clipWorkStage(ctx: Context, clip: FrameRect): void {
  ctx.beginPath();
  // Canvas 像素行不可跨越气泡区边界，尤其是非整数 DPR 对应的尺寸。
  const top = Math.ceil(clip.y);
  ctx.rect(clip.x, top, clip.width, Math.max(0, clip.y + clip.height - top));
  ctx.clip();
}

function beginLayer(ctx: Context, scene: WorkScene, frame?: WorkFrame): boolean {
  if (frame?.entrance === 0 || !canDrawWorkScene(ctx)) return false;
  ctx.save();
  clipWorkStage(ctx, scene.clip);
  ctx.translate(scene.x, scene.y);
  ctx.scale(scene.scale, scene.scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (frame) ctx.globalAlpha *= frame.entrance;
  return true;
}

function linear(ctx: Context, from: Point, to: Point, ...colors: string[]): CanvasGradient {
  const gradient = ctx.createLinearGradient(...from, ...to);
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  return gradient;
}

function glow(ctx: Context, x: number, y: number, radius: number, center: string, edge: string): CanvasGradient {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, center);
  gradient.addColorStop(1, edge);
  return gradient;
}

function paint(ctx: Context, color: Paint, outline?: string, width = 1): void {
  ctx.fillStyle = color;
  ctx.fill();
  if (outline) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function path(ctx: Context, points: readonly Point[]): void {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
}

function line(ctx: Context, points: readonly Point[], color: Paint, width = 1): void {
  path(ctx, points);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function polygon(ctx: Context, points: readonly Point[], color: Paint, outline?: string, width = 1): void {
  path(ctx, points);
  ctx.closePath();
  paint(ctx, color, outline, width);
}

function rounded(ctx: Context, x: number, y: number, w: number, h: number, r: number, color: Paint, outline?: string, width = 1): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  paint(ctx, color, outline, width);
}

function oval(ctx: Context, x: number, y: number, rx: number, ry: number, color: Paint, outline?: string, width = 1): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  paint(ctx, color, outline, width);
}

function drawFloor(ctx: Context): void {
  const shadows = [
    { x: 62, y: 163, width: 69, height: 13 },
    { x: 181, y: 172, width: 49, height: 7 },
  ];
  for (const shadow of shadows) {
    ctx.save();
    ctx.translate(shadow.x, shadow.y);
    ctx.scale(shadow.width, shadow.height);
    oval(ctx, 0, 0, 1, 1, glow(ctx, 0, 0, 1, 'rgba(61, 83, 131, .28)', 'rgba(61, 83, 131, 0)'));
    ctx.restore();
  }
}

function drawChair(ctx: Context, details: boolean): void {
  // 轮子、五星底座和气压杆从椅垫下露出。
  const hub: Point = [181, 165];
  const casters: readonly Point[] = [[140, 165], [165, 158], [201, 159], [220, 169], [177, 175]];
  for (const caster of casters) {
    const x = caster[0];
    const y = caster[1];
    line(ctx, [hub, [x, y - 1]], STROKE, 4.6);
    line(ctx, [[181, 163.8], [x, y - 1.8]], '#a8b8de', 2.35);
    rounded(ctx, x - 3.3, y - 1.2, 6.6, 4.6, 2, '#36436b', STROKE, 0.85);
    if (details) line(ctx, [[x - 1.1, y + 0.1], [x + 1.4, y + 0.1]], '#889bc5', 0.72);
  }
  rounded(ctx, 176, 148, 10, 19, 2.8, linear(ctx, [176, 0], [186, 0], '#636e99', '#bcc7e7', '#546587'), STROKE);
  ctx.beginPath();
  ctx.moveTo(133, 140);
  ctx.bezierCurveTo(130, 131, 160, 131, 180, 129);
  ctx.bezierCurveTo(207, 128, 216, 132, 215, 141);
  ctx.bezierCurveTo(214, 150, 203, 152, 185, 152);
  ctx.bezierCurveTo(161, 153, 133, 152, 133, 140);
  ctx.closePath();
  paint(ctx, linear(ctx, [0, 138], [0, 152], '#8b9ec9', '#fbfcff', '#becce8'), STROKE, 1.35);
  oval(ctx, 174, 137, 39, 8, '#4663a1', STROKE, 1.25);

  ctx.beginPath();
  ctx.moveTo(172, 133);
  ctx.bezierCurveTo(175, 119, 174, 104, 169, 84);
  ctx.bezierCurveTo(164, 59, 171, 48, 187, 44);
  ctx.bezierCurveTo(204, 39, 218, 45, 222, 57);
  ctx.bezierCurveTo(227, 73, 215, 102, 210, 127);
  ctx.quadraticCurveTo(204, 144, 180, 142);
  ctx.quadraticCurveTo(171, 140, 172, 133);
  ctx.closePath();
  paint(ctx, linear(ctx, [171, 52], [219, 106], '#fffefe', '#f0f5ff', '#a6bbeb'), STROKE, 1.55);
  ctx.beginPath();
  ctx.moveTo(186, 48);
  ctx.bezierCurveTo(224, 37, 221, 68, 216, 83);
  ctx.bezierCurveTo(207, 107, 209, 132, 197, 135);
  ctx.quadraticCurveTo(186, 140, 177, 136);
  ctx.bezierCurveTo(188, 126, 185, 106, 180, 84);
  ctx.quadraticCurveTo(173, 62, 186, 48);
  ctx.closePath();
  paint(ctx, linear(ctx, [184, 57], [209, 126], '#8cafea', '#4361a1', '#324674'), '#526b9f', 0.9);
  ctx.beginPath();
  ctx.moveTo(184, 78);
  ctx.bezierCurveTo(186, 64, 180, 60, 185, 52);
  ctx.bezierCurveTo(189, 47, 208, 44, 213, 51);
  ctx.quadraticCurveTo(214, 61, 210, 71);
  ctx.quadraticCurveTo(203, 78, 184, 78);
  ctx.closePath();
  paint(ctx, linear(ctx, [0, 47], [0, 79], '#fbfcff', '#d5e3fa', '#9ab5e6'), '#516797', 1);
  if (details) {
    line(ctx, [[199, 82], [208, 81], [204, 95], [200, 116], [197, 125]], '#89a9e1', 0.75);
    line(ctx, [[200, 51], [205, 50], [209, 51]], '#ffffff', 1.5);
    oval(ctx, 205, 58, 4.5, 3.4, '#789bd6');
    line(ctx, [[203.2, 58], [204.7, 59.4], [207.3, 56.9]], '#e6f1ff', 0.9);
  }
  ctx.beginPath();
  ctx.moveTo(204, 130);
  ctx.quadraticCurveTo(218, 126, 223, 131);
  ctx.quadraticCurveTo(225, 134, 221, 136);
  ctx.lineTo(205, 139);
  ctx.quadraticCurveTo(199, 137, 204, 130);
  ctx.closePath();
  paint(ctx, linear(ctx, [0, 129], [0, 138], '#e9f1ff', '#5c76a8'), STROKE, 1);
}

function drawLamp(ctx: Context, details: boolean): void {
  oval(ctx, 13, 114, 9, 3, '#a4b8df', STROKE);
  ctx.beginPath();
  ctx.moveTo(13, 112);
  ctx.lineTo(11, 38);
  ctx.bezierCurveTo(10, 18, 19, 8, 34, 8);
  ctx.lineTo(49, 9);
  ctx.strokeStyle = STROKE;
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = linear(ctx, [10, 0], [49, 0], '#4e69a9', '#9cbbec', '#e7eeff');
  ctx.lineWidth = 3.8;
  ctx.stroke();

  if (details) {
    ctx.save();
    ctx.translate(53, 22);
    ctx.scale(1.5, 0.75);
    oval(ctx, 0, 0, 23, 23, glow(ctx, 0, 0, 23, 'rgba(255, 219, 146, .33)', 'rgba(255, 219, 146, 0)'));
    ctx.restore();
  }
  ctx.beginPath();
  ctx.moveTo(33, 11);
  ctx.quadraticCurveTo(34, 6, 41, 7);
  ctx.lineTo(73, 12);
  ctx.quadraticCurveTo(81, 14, 81, 20);
  ctx.quadraticCurveTo(80, 24, 74, 24);
  ctx.lineTo(34, 17);
  ctx.quadraticCurveTo(30, 16, 33, 11);
  ctx.closePath();
  paint(ctx, linear(ctx, [0, 8], [0, 22], '#f9fbff', '#8da7dc', '#5269a8'), STROKE, 1.15);
  ctx.beginPath();
  ctx.moveTo(34, 15);
  ctx.quadraticCurveTo(38, 14, 44, 15);
  ctx.lineTo(76, 20);
  ctx.quadraticCurveTo(81, 21, 75, 23);
  ctx.lineTo(36, 17.8);
  ctx.quadraticCurveTo(32, 17, 34, 15);
  ctx.closePath();
  paint(ctx, '#fff3cf', '#d5a668', 0.7);
}

// 屏幕左缘较高，成排的代码、面板和图表沿同一个梯形投影。
function project(u: number, v: number): Point {
  return [16 + u + v * 0.035, 36 + v + u / 74 * (17 - v * 0.31)];
}

function screenRect(ctx: Context, u: number, v: number, w: number, h: number, color: Paint, outline?: string): void {
  polygon(ctx, [project(u, v), project(u + w, v), project(u + w, v + h), project(u, v + h)], color, outline, 0.55);
}

const CODE_PALETTE = ['#89e7db', '#bbb2ff', '#ffb7da', '#ffdb9a', '#86c8ff'];
const CODE_ROWS = [
  [[0, 6], [7, 8], [16, 11]], [[3, 6], [10, 16]], [[5, 9], [15, 7]],
  [[5, 4], [10, 10], [21, 6]], [[8, 11], [20, 4]], [[3, 5], [9, 13]],
  [[0, 9], [10, 14]], [[4, 6], [11, 5], [17, 8]],
];

function drawDashboard(ctx: Context, frame: WorkFrame): void {
  ctx.save();
  screenRect(ctx, 0, 0, 74, 75, linear(ctx, [22, 43], [89, 103], '#172953', '#244881', '#3062a1'));
  ctx.clip();
  screenRect(ctx, 0, 0, 74, 7, '#395c9c');
  screenRect(ctx, 2, 2.4, 23, 1.6, '#83b6f8');
  screenRect(ctx, 56, 2.4, 8, 1.55, '#719ad4');
  for (let i = 0; i < 3; i++) screenRect(ctx, 66 + i * 2.5, 2.4, 1, 1.5, '#b7d8ff');
  screenRect(ctx, 0, 7, 11, 68, '#365eac');
  screenRect(ctx, 0, 21, 11, 8, '#5082d4');
  const icons: readonly (readonly Point[])[] = [
    [[2, 4], [5, 1], [8, 4], [7, 4], [7, 7], [3, 7], [3, 4]],
    [[4, 2], [2, 4], [4, 6]], [[6, 2], [8, 4], [6, 6]],
    [[2, 7], [2, 5]], [[5, 7], [5, 3]], [[8, 7], [8, 1]],
    [[2, 1], [8, 1], [8, 6], [5, 6], [3, 8], [3, 6], [2, 6], [2, 1]],
  ];
  const rows = [12, 21, 21, 33, 33, 33, 45];
  icons.forEach((icon, i) => line(ctx, icon.map((point) => project(point[0] + 0.5, rows[i] + point[1])), '#d5eeff', 0.8));

  screenRect(ctx, 13, 9, 33, 41, '#182f5b', '#5185c9');
  screenRect(ctx, 13, 9, 33, 5, '#345b98');
  screenRect(ctx, 15, 11, 11, 1.25, '#84c8ff');
  screenRect(ctx, 40, 11, 3, 1.1, '#7d9ed3');
  ctx.save();
  screenRect(ctx, 13.5, 15, 32, 34, '#1a315b');
  ctx.clip();
  const scroll = frame.scroll % (CODE_ROWS.length * 4.65);
  const first = Math.floor(scroll / 4.65);
  for (let row = 0; row < 9; row++) {
    const index = (first + row) % CODE_ROWS.length;
    const y = 16 + row * 4.65 - scroll % 4.65;
    screenRect(ctx, 15, y, 1.35, 1.25, '#7195cf');
    CODE_ROWS[index].forEach((segment, token) => {
      screenRect(ctx, 18 + segment[0], y, segment[1], 1.28, CODE_PALETTE[(index + token) % CODE_PALETTE.length]);
    });
  }
  ctx.restore();

  screenRect(ctx, 13, 52, 33, 20, '#234980', '#689bd9');
  line(ctx, [project(15, 68), project(44, 68)], '#6f94c7', 0.58);
  const wave: Point[] = [];
  for (let i = 0; i < 8; i++) {
    const height = 3.5 + 6 * (0.5 + 0.5 * Math.sin(i * 1.63 + frame.scroll * 0.07));
    screenRect(ctx, 15.4 + i * 3.65, 68 - height, 2.1, height, '#659ced');
    wave.push(project(16.5 + i * 3.65, 66 - height));
  }
  line(ctx, wave, '#b1edff', 0.92);

  screenRect(ctx, 48, 9, 24, 27, '#284f92', '#6d9fde');
  const nodes = [[51, 23], [56, 15], [64, 14], [69, 21], [66, 31], [58, 30], [61, 23]];
  const edges = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [0, 6], [1, 6], [2, 6], [3, 6], [4, 6], [5, 6]];
  const pulse = frame.phase === 'thinking' ? 0.58 + 0.35 * Math.sin(frame.phaseMs / 155) : 0.37;
  const projectedNodes = nodes.map((node) => project(node[0], node[1]));
  for (const edge of edges) {
    line(ctx, [projectedNodes[edge[0]], projectedNodes[edge[1]]], `rgba(135, 219, 255, ${0.26 + pulse * 0.62})`, 0.6);
  }
  for (const node of projectedNodes) {
    const x = node[0];
    const y = node[1];
    oval(ctx, x, y, 2.5, 2.5, glow(ctx, x, y, 2.5, `rgba(120, 223, 255, ${pulse})`, 'rgba(120, 223, 255, 0)'));
    oval(ctx, x, y, 0.96, 0.96, '#d4f8ff');
  }

  screenRect(ctx, 48, 39, 24, 33, '#2b5598', '#6497db');
  screenRect(ctx, 50, 42, 20, 8, '#4a7bc1');
  screenRect(ctx, 50, 52, 18, 7, '#426cad');
  screenRect(ctx, 51, 61, 19, 8, '#547ed1');
  const bot = project(53.5, 46);
  const botX = bot[0];
  const botY = bot[1];
  rounded(ctx, botX - 2.25, botY - 1.5, 4.5, 3, 0.75, '#e2f4ff');
  oval(ctx, botX - 0.9, botY, 0.38, 0.44, '#426cad');
  oval(ctx, botX + 0.9, botY, 0.38, 0.44, '#426cad');
  line(ctx, [[botX, botY - 1.5], [botX, botY - 2.5]], '#d7ecff', 0.65);
  for (const message of [[58, 44, 10], [58, 47, 8], [52, 54, 13], [52, 56.5, 9], [54, 64, 12]]) {
    screenRect(ctx, message[0], message[1], message[2], 1.1, '#b1ddff');
  }
  if (frame.completion > 0) {
    ctx.save();
    ctx.globalAlpha *= frame.completion;
    const badge = project(60, 61);
    const x = badge[0];
    const y = badge[1];
    oval(ctx, x, y, 15, 15, glow(ctx, x, y, 15, 'rgba(120, 255, 215, .65)', 'rgba(120, 255, 215, 0)'));
    screenRect(ctx, 49, 58, 22, 13, '#247b82', '#9fffe1');
    oval(ctx, x - 6, y + 2.7, 3.1, 3.1, '#9cf8d6');
    line(ctx, [[x - 7.6, y + 2.65], [x - 6.35, y + 3.85], [x - 4.3, y + 1.6]], '#22676c', 0.85);
    screenRect(ctx, 58, 63, 10, 1.45, '#c7ffed');
    screenRect(ctx, 58, 66, 7, 0.95, '#86e8d3');
    ctx.restore();
  }
  ctx.restore();
}

function drawMonitor(ctx: Context, frame?: WorkFrame): void {
  // 背盖厚度、面框和独立支架分开，近侧银边更宽。
  oval(ctx, 47, 113, 22, 4, '#9dadd2', STROKE);
  polygon(ctx, [[37, 100], [46, 101], [43, 111], [52, 113], [26, 114], [30, 111], [35, 108]], '#677da7', STROKE);
  ctx.beginPath();
  ctx.moveTo(11, 29);
  ctx.quadraticCurveTo(7, 28, 7, 33);
  ctx.lineTo(10, 112);
  ctx.quadraticCurveTo(11, 118, 15, 118);
  ctx.lineTo(90, 111);
  ctx.quadraticCurveTo(96, 111, 96, 106);
  ctx.lineTo(94, 51);
  ctx.quadraticCurveTo(94, 48, 90, 47);
  ctx.closePath();
  paint(ctx, linear(ctx, [8, 58], [89, 81], '#526791', '#b7c8eb', '#7089b8'), STROKE, 1.5);
  ctx.beginPath();
  ctx.moveTo(15, 29);
  ctx.quadraticCurveTo(11, 28, 11.5, 33);
  ctx.lineTo(14.6, 112);
  ctx.quadraticCurveTo(14.8, 117, 20, 117);
  ctx.lineTo(91.5, 110.5);
  ctx.quadraticCurveTo(96, 110, 95.8, 106);
  ctx.lineTo(93.5, 51.2);
  ctx.quadraticCurveTo(93.3, 48, 89.8, 47);
  ctx.closePath();
  paint(ctx, linear(ctx, [13, 30], [68, 112], '#fbfdff', '#d5e2f7', '#f8fcff', '#b4c7eb'), STROKE, 1.25);
  polygon(ctx, [project(0, 0), project(74, 0), project(74, 75), project(0, 75)], '#1a315c', '#354e7d', 1.2);
  if (frame) {
    drawDashboard(ctx, frame);
    line(ctx, [[13.1, 33.5], [15.7, 110.9], [17.6, 114.4]], '#ffffff', 0.8);
    line(ctx, [[47, 113], [60, 112]], '#9fb1d8', 0.65);
    oval(ctx, 87.5, 108.7, 0.8, 0.56, '#76bdf1');
  }
  polygon(ctx, [[19, 101], [31, 99.5], [35, 115], [22, 118]], linear(ctx, [20, 100], [33, 117], '#fff8cd', '#ffdd82'), '#aa8050', 0.75);
  if (frame) {
    oval(ctx, 26.7, 109.1, 3.1, 1.9, '#fff7d7', '#527abd', 0.7);
    line(ctx, [[29.5, 109.4], [31.4, 107.1], [32.1, 108.6], [29.9, 110.1]], '#527abd', 0.66);
    oval(ctx, 25.4, 108.6, 0.33, 0.35, '#466daa');
    line(ctx, [[25.9, 105.7], [25.2, 104.3], [24.2, 104.3]], '#527abd', 0.67);
    line(ctx, [[26.9, 105.5], [27.6, 103.7], [28.5, 103.9]], '#527abd', 0.67);
  }
}

/** 省略帧数据时只绘制可交互道具，不计投影、屏幕动画和特效。 */
export function drawWorkBackdrop(ctx: Context, scene: WorkScene, frame?: WorkFrame): void {
  if (!beginLayer(ctx, scene, frame)) return;
  if (frame) drawFloor(ctx);
  drawChair(ctx, frame !== undefined);
  drawLamp(ctx, frame !== undefined);
  drawMonitor(ctx, frame);
  ctx.restore();
}

/** 在独立精灵画布上加光，避免给已经绘制的椅背或透明区域染色。 */
export function drawWorkLight(ctx: Context, scene: WorkScene, frame: WorkFrame): void {
  if (!beginLayer(ctx, scene, frame)) return;
  const opacity = 0.24 + 0.025 * Math.sin(frame.elapsedMs / 220) + frame.completion * 0.1;
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = glow(ctx, 91, 79, 83, `rgba(137, 204, 255, ${opacity})`, 'rgba(137, 204, 255, 0)');
  ctx.fillRect(77, 6, 100, 144);
  ctx.restore();
}

function drawDesk(ctx: Context, details: boolean): void {
  // 桌脚微微内收，前侧桌板沿镜头方向斜伸出左边缘。
  polygon(ctx, [[8, 146], [16, 147], [14, 174], [9, 176], [6, 173]], '#cbd9ef', STROKE, 1.15);
  polygon(ctx, [[112, 139], [121, 137], [120, 164], [115, 168], [112, 165]], '#c1cfe8', STROKE, 1.15);
  line(ctx, [[12.5, 158], [11.4, 171]], '#f7fbff', 1.1);
  line(ctx, [[115.5, 146], [116, 162]], '#ebf4ff', 0.95);

  ctx.beginPath();
  ctx.moveTo(-3, 146);
  ctx.lineTo(141, 126);
  ctx.quadraticCurveTo(152, 125, 149, 134);
  ctx.quadraticCurveTo(148, 138, 142, 140);
  ctx.lineTo(48, 168);
  ctx.quadraticCurveTo(36, 172, 25, 170);
  ctx.lineTo(-4, 166);
  ctx.closePath();
  paint(ctx, linear(ctx, [0, 143], [0, 169], '#ccd8ee', '#e3eaf7', '#a9badb'), STROKE, 1.4);

  ctx.beginPath();
  ctx.moveTo(-4, 124);
  ctx.lineTo(10, 116.6);
  ctx.quadraticCurveTo(17, 113, 26, 114);
  ctx.lineTo(136, 117);
  ctx.quadraticCurveTo(151, 119, 150, 128);
  ctx.quadraticCurveTo(149, 132, 140, 135);
  ctx.lineTo(47, 161);
  ctx.quadraticCurveTo(40, 164, 29, 162);
  ctx.lineTo(-4, 159);
  ctx.closePath();
  paint(ctx, linear(ctx, [0, 113], [73, 157], '#f8fbff', '#fffffc', '#ecf3ff'), STROKE, 1.35);

  ctx.beginPath();
  ctx.moveTo(59, 118);
  ctx.lineTo(125, 118.7);
  ctx.quadraticCurveTo(138, 120, 142, 126);
  ctx.quadraticCurveTo(142, 129, 135, 131);
  ctx.lineTo(77, 147);
  ctx.quadraticCurveTo(71, 149, 65, 148);
  ctx.lineTo(40, 143);
  ctx.quadraticCurveTo(35, 142, 37, 139);
  ctx.lineTo(54, 121);
  ctx.quadraticCurveTo(56, 119, 59, 118);
  ctx.closePath();
  paint(ctx, linear(ctx, [52, 123], [94, 152], '#a8d5fa', '#7ca9ea', '#657fc1'), '#536d9e', 0.9);
  if (details) {
    line(ctx, [[43, 140], [69, 145.6], [81, 143], [132, 129]], '#dcefff', 0.85);
    ctx.beginPath();
    ctx.moveTo(55, 137.8);
    ctx.quadraticCurveTo(59, 133.7, 66, 136);
    ctx.quadraticCurveTo(72, 133.6, 76, 136.9);
    ctx.quadraticCurveTo(72.6, 139.5, 67, 140.2);
    ctx.quadraticCurveTo(62, 141.8, 55, 137.8);
    ctx.strokeStyle = '#c9e8ff';
    ctx.lineWidth = 0.82;
    ctx.stroke();
  }
}

function drawMouse(ctx: Context, details: boolean): void {
  ctx.beginPath();
  ctx.moveTo(104, 117);
  ctx.bezierCurveTo(105, 112, 111, 108, 116, 109);
  ctx.quadraticCurveTo(124, 109.5, 123.5, 115.5);
  ctx.quadraticCurveTo(122.5, 120.5, 113, 121);
  ctx.quadraticCurveTo(104, 122, 104, 117);
  ctx.closePath();
  paint(ctx, linear(ctx, [109, 110], [119, 122], '#faffff', '#bed9ff', '#4e77c7'), STROKE, 1);
  if (details) {
    line(ctx, [[112.7, 110.6], [113.8, 114.4], [120.6, 115]], '#6c87b7', 0.7);
    rounded(ctx, 112.6, 111.6, 1.6, 2.35, 0.55, '#4665a1');
    line(ctx, [[108, 117.5], [111, 118.1]], '#d5edff', 0.7);
  }
}

function drawKeyboard(ctx: Context, frame?: WorkFrame): void {
  ctx.save();
  ctx.translate(72, 116);
  ctx.transform(1, 0.106, -0.7, 1, 0, 0);
  rounded(ctx, 0, 2, 72, 15, 2.3, linear(ctx, [0, 5], [0, 17], '#b4c6ec', '#748bbb'), STROKE, 1.22);
  rounded(ctx, 0, 0, 72, 13.7, 2, linear(ctx, [0, 0], [0, 14], '#fcfdff', '#dfeaff'), '#344666', 0.9);
  if (frame) {
    const activeKey = frame.phase === 'confirm' ? 32 : (frame.keyIndex * 7 + 4) % 33;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 11; col++) {
        const x = 2.5 + col * 6.1;
        const y = 1.25 + row * 3.72;
        const functionKey = col >= 9 || (row === 2 && col < 2);
        rounded(ctx, x, y + 0.55, 5.3, 2.95, 0.5, functionKey ? '#4766af' : '#96a8d4');
        rounded(ctx, x, y, 5.15, 2.5, 0.45, functionKey ? (col === 10 ? '#7b91da' : '#94a7ec') : '#fbfcff', '#8497c7', 0.38);
        if (row * 11 + col === activeKey && frame.keyGlow > 0) {
          rounded(ctx, x - 0.15, y - 0.12, 5.45, 2.8, 0.6, `rgba(163, 255, 241, ${frame.keyGlow})`, `rgba(235, 255, 255, ${frame.keyGlow})`, 0.72);
        }
      }
    }
    line(ctx, [[3, 14.7], [68, 14.7]], '#dae9ff', 0.74);
  }
  ctx.restore();

  if (!frame || frame.keyGlow <= 0) return;
  const sprint = frame.phase === 'sprint';
  const lift = (1 - frame.keyGlow) * 3;
  ctx.beginPath();
  ctx.moveTo(120, 118 - lift);
  ctx.quadraticCurveTo(123.5, 111 - lift, 129, 114 - lift);
  if (sprint) {
    ctx.moveTo(130, 119 - lift);
    ctx.quadraticCurveTo(133.7, 111 - lift, 139, 114 - lift);
  }
  ctx.strokeStyle = `rgba(222, 255, 249, ${frame.keyGlow * (sprint ? 1 : 0.85)})`;
  ctx.lineWidth = sprint ? 1.55 : 1.1;
  ctx.stroke();
}

function drawCoffee(ctx: Context, frame?: WorkFrame): void {
  oval(ctx, 46, 134.5, 13.4, 4.1, '#b98159', '#685674', 0.9);
  oval(ctx, 46, 132.6, 13.1, 3.9, linear(ctx, [35, 131], [56, 134], '#c99872', '#f3cc9e', '#bb825d'), '#896550', 0.8);
  oval(ctx, 55.5, 121.7, 5, 5.5, '#f4f9ff', STROKE, 1.05);
  oval(ctx, 55.7, 121.6, 2.3, 3.1, '#a9c5ee', '#7a91b6', 0.6);
  ctx.beginPath();
  ctx.moveTo(35, 113.5);
  ctx.lineTo(36.4, 128);
  ctx.quadraticCurveTo(37, 132.5, 44.7, 132.8);
  ctx.quadraticCurveTo(52.3, 132.9, 54, 128);
  ctx.lineTo(55.5, 113.5);
  ctx.closePath();
  paint(ctx, linear(ctx, [35, 0], [55, 0], '#d0dff6', '#fffdf9', '#eff5ff', '#9fb8e6'), STROKE, 1.02);
  oval(ctx, 45.25, 113.4, 10.2, 3.6, '#fff9ed', STROKE, 0.95);
  oval(ctx, 45.25, 113.8, 8.25, 2.35, '#bc7950', '#e1a26d', 0.55);
  if (!frame) return;
  ctx.beginPath();
  ctx.moveTo(46, 114.9);
  ctx.quadraticCurveTo(39, 113.8, 42.4, 113);
  ctx.quadraticCurveTo(45.2, 112.6, 45.9, 113.9);
  ctx.quadraticCurveTo(47.4, 112.8, 49.9, 113.4);
  ctx.quadraticCurveTo(51.1, 114.1, 46, 114.9);
  paint(ctx, '#fff1cd');
  ctx.beginPath();
  ctx.moveTo(39.5, 124.2);
  ctx.quadraticCurveTo(44, 120.2, 48.5, 123.7);
  ctx.quadraticCurveTo(50.1, 123.8, 51, 122.1);
  ctx.quadraticCurveTo(52.8, 125, 48.7, 126.2);
  ctx.quadraticCurveTo(44.5, 129.6, 39.5, 124.2);
  paint(ctx, '#6389cb');
  oval(ctx, 42.2, 124.1, 0.45, 0.46, '#fffaff');

  const phase = frame.elapsedMs / 490;
  for (let i = 0; i < 2; i++) {
    const x = 43 + i * 5.1;
    const y = 109 - i * 2;
    const drift = Math.sin(phase + i * 1.8);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x + 4 + drift, y - 4, x - 4 + drift, y - 5.5, x - 2 + drift, y - 10 - i);
    ctx.strokeStyle = linear(ctx, [0, y], [0, y - 13], `rgba(255, 244, 223, ${0.77 + drift * 0.1})`, 'rgba(255, 244, 223, 0)');
    ctx.lineWidth = 1.35;
    ctx.stroke();
  }
}

function drawNotebook(ctx: Context, details: boolean): void {
  ctx.save();
  ctx.translate(19, 148);
  ctx.transform(1, -0.18, 0.65, 1, 0, 0);
  rounded(ctx, 0, 1, 38, 24, 1.5, '#6083c3', STROKE, 1.05);
  rounded(ctx, 0.8, 0, 36, 23, 1.2, '#dac9b9', '#897b8e', 0.79);
  rounded(ctx, 1.7, -1.3, 35, 23, 1.2, linear(ctx, [0, 0], [0, 22], '#fffdf5', '#fff0dc'), '#8e7885', 0.82);
  if (details) {
    for (let i = 0; i < 6; i++) {
      const x = 5 + i * 5.5;
      ctx.beginPath();
      ctx.moveTo(x, 1.3);
      ctx.quadraticCurveTo(x - 2.7, -4.2, x + 0.4, -3.45);
      ctx.quadraticCurveTo(x + 2.2, -3.4, x + 2.05, -0.65);
      ctx.strokeStyle = '#594a66';
      ctx.lineWidth = 0.91;
      ctx.stroke();
    }
    for (let i = 0; i < 3; i++) {
      const y = 4.6 + i * 5;
      rounded(ctx, 6.3, y, 3.05, 3, 0.4, '#fff9e8', '#6689bf', 0.61);
      line(ctx, [[6.7, y + 1.1], [8.2, y + 2.55], [10.2, y - 0.75]], '#3f72bb', 0.76);
      line(ctx, [[12, y + 1.25], [29.5 - i * 2.25, y + 1.25]], '#8299bd', 0.78);
    }
  }
  ctx.restore();

  ctx.save();
  ctx.translate(67, 150);
  ctx.rotate(0.94);
  rounded(ctx, 0, 0, 22, 3.6, 1.35, linear(ctx, [0, 0], [0, 3.6], '#96bafb', '#36599c', '#284376'), STROKE, 0.75);
  polygon(ctx, [[20, 0.15], [23, 0.6], [26, 1.75], [23, 3], [20, 3.5]], '#f3c483', '#6d565b', 0.65);
  if (details) {
    line(ctx, [[2.4, 0.85], [7.5, 0.85], [7, 1.7]], '#f9da96', 0.68);
    line(ctx, [[18.5, 0.65], [18.5, 2.9]], '#f7cf8a', 0.8);
    line(ctx, [[23.5, 1.75], [25, 1.75]], '#515676', 0.5);
  }
  ctx.restore();
}

function star(ctx: Context, x: number, y: number, radius: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y - radius);
  ctx.quadraticCurveTo(x + radius * 0.16, y - radius * 0.13, x + radius * 0.72, y);
  ctx.quadraticCurveTo(x + radius * 0.15, y + radius * 0.12, x, y + radius);
  ctx.quadraticCurveTo(x - radius * 0.15, y + radius * 0.12, x - radius * 0.72, y);
  ctx.quadraticCurveTo(x - radius * 0.16, y - radius * 0.13, x, y - radius);
  ctx.closePath();
  paint(ctx, '#fff3ba', '#dca354', 0.8);
}

export function drawWorkForeground(ctx: Context, scene: WorkScene, frame?: WorkFrame): void {
  if (!beginLayer(ctx, scene, frame)) return;
  drawDesk(ctx, frame !== undefined);
  drawMouse(ctx, frame !== undefined);
  drawKeyboard(ctx, frame);
  drawCoffee(ctx, frame);
  drawNotebook(ctx, frame !== undefined);
  if (frame) {
    const pulse = 0.5 + 0.5 * Math.sin(frame.elapsedMs / 380);
    star(ctx, 100, 46 + pulse, 5.25 + pulse * 0.6);
    star(ctx, 97, 61 - pulse, 2.65 + pulse * 0.45);
  }
  ctx.restore();
}
