import type { InteractionEffect } from '../animation/effects';
import { EXPRESSION_IDS, EXPRESSION_LABELS, EXPRESSION_QUIPS } from '../animation/expressions';
import { IDLE_ACTIONS, petExclusiveIdleActions } from '../animation/idle-actions';
import type { EdgeSide, IdleActionId, PetExpressionId, PetSnapshot, PetSoundCue } from '../types';
import { IDLE_ACTION_MURMURS } from './idle-murmurs';
import { PET_FRAME_HEIGHT, PET_FRAME_WIDTH } from '../animation/pet-frame';
import { PET_STAGE_HEIGHT, PET_STAGE_WIDTH } from './pet';
import { isSubagentSession } from './reminder';

export interface PetClickEvent {
  x: number;
  y: number;
  clickCount?: number;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type PetHitZone = 'head' | 'body-left' | 'body-center' | 'body-right' | 'feet';

export type InteractionBubbleAction = 'pet_feed' | 'pet_play' | 'pet_notifications';

export interface InteractionStep {
  state: string;
  durationMs?: number;
}

export interface InteractionBubble {
  id: string;
  title: string;
  detail: string;
  actions: InteractionBubbleAction[];
  expiresAtMs: number;
}

export interface InteractionOutcome {
  steps?: InteractionStep[];
  idleAction?: IdleActionId;
  idleActionDurationMs?: number;
  expression?: PetExpressionId;
  expressionDurationMs?: number;
  effect?: InteractionEffect;
  sound?: PetSoundCue;
  bubble?: InteractionBubble;
  openNotifications?: boolean;
  closeBubble?: boolean;
}

export interface PetInteractionStats {
  affinity: number;
  interactions: number;
  feeds: number;
}

export interface InteractionContext {
  petName: string;
  petId?: string;
  snapshot?: PetSnapshot;
  notifySubagents?: boolean;
}

export const INTERACTION_ACTION_LABELS: Record<InteractionBubbleAction, string> = {
  pet_feed: '投喂',
  pet_play: '玩耍',
  pet_notifications: '通知',
};

const IDLE_ACTION_SOUND_CUES: Partial<Record<IdleActionId, PetSoundCue>> = {
  'mio-flute-serenade': 'mio_flute',
  'mio-diary-jot': 'mio_diary',
  'mio-zephyr-dance': 'mio_dance',
  'mio-ring-flourish': 'mio_ring',
  'mio-ear-twitch': 'mio_ear',
};

export function idleActionSoundCue(actionId: IdleActionId): PetSoundCue | undefined {
  return IDLE_ACTION_SOUND_CUES[actionId];
}

const STORAGE_KEY = 'codex-pet:interaction-stats:v1';
const MULTI_CLICK_MS = 350;
const MULTI_CLICK_DIST = 0.1;
const POKE_WINDOW_MS = 2800;
const DIZZY_THRESHOLD = 6;
const DIZZY_COOLDOWN_MS = 2600;
const DRAG_REACT_COOLDOWN_MS = 8000;
const QUIP_DURATION_MS = 2800;
const PANEL_DURATION_MS = 8500;

const STAGE_LEFT = (PET_FRAME_WIDTH - PET_STAGE_WIDTH) / 2 / PET_FRAME_WIDTH;
const STAGE_WIDTH = PET_STAGE_WIDTH / PET_FRAME_WIDTH;
const STAGE_TOP = (PET_FRAME_HEIGHT - PET_STAGE_HEIGHT) / PET_FRAME_HEIGHT;
const STAGE_HEIGHT = PET_STAGE_HEIGHT / PET_FRAME_HEIGHT;

const HEAD_LINES = [
  '被摸头了，好开心~',
  '呼噜呼噜，充满干劲！',
  '再多摸一会儿嘛 ✨',
  '收到摸头鼓励，继续加油！',
];

const BODY_CENTER_LINES = [
  '在呢在呢，随时待命！',
  '双击可以打开互动面板哦~',
  '我正帮你盯着工作进度呢！',
  '轻轻戳一下就好啦~',
];

const BODY_LEFT_LINES = ['诶嘿，向右闪避 →', '别戳左边啦，痒痒的~', '反应够快吧，抓不到我！'];

const BODY_RIGHT_LINES = ['← 向左闪避成功！', '这边也会怕痒的哦~', '灵活走位，躲开啦！'];

const FEET_LINES = ['好痒！差点原地起飞啦', '别挠脚底板呀~', '哇！跳起来躲一躲！'];

const FEED_LINES = [
  '啊呜~ 点心真好吃！亲密度 +2',
  '能量补满，继续陪你写代码 ✨',
  '谢谢投喂小零食，元气满满！',
];

const PLAY_LINES = [
  '来啦来啦，转圈圈起跳！',
  '热身完毕，活力百分百 ♪',
  '嘿咻！和你一起玩最开心啦~',
];

const DIZZY_LINES = ['别再猛戳啦，头要转成小风车了…', '好晕好晕，让我缓两秒钟~'];

const DRAG_DIZZY_LINES = [
  '别晃啦别晃啦，桌面都转成漩涡了…',
  '停——！让我分清楚哪边是上面…',
  '刚才那趟过山车，下次能不能先打声招呼~',
];

const DRAG_LINES = ['换个舒服的新位置待着~', '新视野不错，这里很稳！'];

const EDGE_DROP_LINES = [
  '深海隐身术启动！只露一撮呆毛应该不会被发现吧~',
  '嘘——我要藏到屏幕后面玩捉迷藏啦，假装没看见我哦！',
  '小鲸鱼成功潜入边框暗礁，开始暗中观察…',
];

const EDGE_CLICK_LINES = [
  '呜哇，被抓个正着！不算不算，刚才只是呆毛露馅了！',
  '嘘——我藏得这么好，怎么还是被你发现啦~',
  '呀！眼力也太好了吧… 我先换个高度继续藏！',
];

const EDGE_SURRENDER_LINES = [
  '好吧好吧，捉迷藏算你赢啦 ♪ 双击我就跳回桌面哦~',
  '被彻底找到啦！投降投降，拉我出来继续陪你吧~',
];

const EDGE_RECOIL_LINES = [
  '哇！光标雷达扫过来了，紧急下潜！',
  '嗖——你什么都没看见，这里只有一缕海风！',
];

const INTERACTION_LINES = {
  head: HEAD_LINES,
  'body-left': BODY_LEFT_LINES,
  'body-right': BODY_RIGHT_LINES,
  feet: FEET_LINES,
  center: BODY_CENTER_LINES,
  feed: FEED_LINES,
  triple: ['收到超强应援！活力瞬间拉满 ✨'],
  dizzy: DIZZY_LINES,
  'dizzy-recover': ['还在转圈圈呢，稍等我缓一下~'],
  drag: DRAG_LINES,
  'drag-dizzy': DRAG_DIZZY_LINES,
  'edge-drop': EDGE_DROP_LINES,
  'edge-click': EDGE_CLICK_LINES,
  'edge-surrender': EDGE_SURRENDER_LINES,
  'edge-recoil': EDGE_RECOIL_LINES,
  'edge-undock': ['嘿咻！小鲸鱼浮出水面，重新归队报道 ✨'],
};

type InteractionLine = keyof typeof INTERACTION_LINES;
const PET_INTERACTION_LINES: Partial<
  Record<string, Partial<Record<InteractionLine, readonly string[]>>>
> = {
  'mio-3d': {
    head: [
      '耳朵很灵的……想摸的话，记得先叫我一声。',
      '红发卡没歪吧？你笑得这么开心，我有点不放心。',
      '嗯，耳朵抖了一下。那是因为你摸得太突然啦。',
    ],
    'body-left': [
      '向右滑半步。疾风士的空当没那么好抓哦！',
      '左侧有动静，右侧就有退路。看清了吗？',
      '你从左边来？那我的短靴就往右走啦。',
    ],
    'body-right': [
      '左闪成功！刚才那声风响是我的脚步哦。',
      '右边有动静。嘿，我已经在你左边啦。',
      '想抓右侧的空当？再快上半拍说不定就行。',
    ],
    feet: [
      '隔着短靴也痒！刚才那一跳你就当没看见吧。',
      '哇，脚心是弱点！疾风士也只能跳开啦。',
      '靴子还没踩稳呢，先让我落地呀。',
    ],
    center: [
      '我在。你写你的，这一段咱们并肩守着。',
      '轻轻拍就好。要一起停下来喝口水吗？',
      '收到，我帮你听着动静。肩膀放松点。',
    ],
    feed: [
      '饭团还温着。分你一半，补给要一起吃才香。',
      '这碗热汤让我想起营地。谢谢，先捧一会儿暖手。',
      '茶点我收下啦。等这段跑完，我们一起歇两口。',
    ],
    triple: [
      '三声都收到了，羁绊满格！这段路我陪你冲过去。',
      '连着三个拍子？好，双环跟上，我们一起收尾！',
    ],
    dizzy: ['呜，猫耳都跟着打转了……让我踩实地面。', '等一下，桌面怎么在绕着我的双环转？'],
    'dizzy-recover': ['耳朵还没找准方向呢。陪我缓一口气吧。', '等那些小星星停一停，我就能站稳了。'],
    'drag-dizzy': ['风向全乱了……疾风士也禁不起这么甩呀。', '落地了吗？我的猫耳还在半空中转圈呢。'],
    drag: ['短靴先着地。好了，这边看过去视野真开阔。', '占到一块新高地啦。我就在这儿陪你。'],
    'edge-drop': [
      '我从屏幕边绕过去。耳朵要是露了尖，你就当没看见。',
      '把银发往里拢一点……好，你现在找不到我了。',
    ],
    'edge-click': ['被抓到啦！是不是红发卡先露出来了？', '哎呀，刚把猫耳收好，银发就露了馅。'],
    'edge-surrender': [
      '好，这回是你赢了。双击一下，我就跳出来陪你。',
      '猫耳先探出来认输。来，接我回桌面吧。',
    ],
    'edge-recoil': [
      '光标来了！贴着边框侧滑一步，没看见我吧？',
      '耳朵听见你靠近了，先把红发卡也藏起来。',
    ],
    'edge-undock': ['短靴落地，归队。接下来还并肩走吧？', '呼，猫耳终于可以伸直啦。我回来了。'],
  },
};

const EDGE_RECOIL_BUBBLE_COOLDOWN_MS = 12_000;

const SHOWCASE_SEQUENCE: Array<{
  state?: string;
  expression?: PetExpressionId;
  label: string;
  detail?: string;
  durationMs?: number;
}> = [
  { state: 'jumping', expression: 'excited', label: '开心跳跃' },
  { state: 'waving', expression: 'happy', label: '招手打招呼' },
  { state: 'running-right', expression: 'excited', label: '向右冲刺', durationMs: 1400 },
  { state: 'running-left', expression: 'happy', label: '向左冲刺', durationMs: 1400 },
  { state: 'review', expression: 'confused', label: '认真审阅', durationMs: 1600 },
  { state: 'waiting', expression: 'shy', label: '乖巧等待', durationMs: 1600 },
  ...EXPRESSION_IDS.map((expression) => ({
    expression,
    label: `表情 · ${EXPRESSION_LABELS[expression]}`,
    detail: EXPRESSION_QUIPS[expression],
    durationMs: 2600,
  })),
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function classifyHitZone(x: number, y: number): PetHitZone {
  const localX = clamp((x - STAGE_LEFT) / STAGE_WIDTH, 0, 1);
  const localY = clamp((y - STAGE_TOP) / STAGE_HEIGHT, 0, 1);
  if (localY < 0.38) return 'head';
  if (localY >= 0.74) return 'feet';
  if (localX < 0.42) return 'body-left';
  if (localX > 0.58) return 'body-right';
  return 'body-center';
}

export function affinityTier(affinity: number): string {
  if (affinity >= 70) return '形影不离';
  if (affinity >= 30) return '默契搭档';
  if (affinity >= 10) return '渐渐熟络';
  return '初来乍到';
}

function summarizeStatus(
  snapshot: PetSnapshot | undefined,
  stats: PetInteractionStats,
  notifySubagents = true,
): string {
  if (snapshot) {
    let pendingCount = 0;
    let runningCount = 0;
    for (const session of snapshot.sessions) {
      if (!notifySubagents && isSubagentSession(session)) continue;
      if (session.status === 'needs_attention') pendingCount += Math.max(1, session.pending.length);
      else if (session.status === 'running') runningCount += 1;
    }
    if (pendingCount > 0)
      return `有 ${pendingCount} 项待处理请求 · 已互动 ${stats.interactions} 次`;
    if (runningCount > 0) return `${runningCount} 个会话运行中 · 正在认真值守`;
  }
  return `当前空闲中 · 已互动 ${stats.interactions} 次，投喂 ${stats.feeds} 次`;
}

function loadStats(): PetInteractionStats {
  try {
    if (typeof localStorage === 'undefined') return { affinity: 0, interactions: 0, feeds: 0 };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { affinity: 0, interactions: 0, feeds: 0 };
    const parsed = JSON.parse(raw) as Partial<PetInteractionStats>;
    return {
      affinity:
        typeof parsed.affinity === 'number' && Number.isFinite(parsed.affinity)
          ? Math.max(0, Math.floor(parsed.affinity))
          : 0,
      interactions:
        typeof parsed.interactions === 'number' && Number.isFinite(parsed.interactions)
          ? Math.max(0, Math.floor(parsed.interactions))
          : 0,
      feeds:
        typeof parsed.feeds === 'number' && Number.isFinite(parsed.feeds)
          ? Math.max(0, Math.floor(parsed.feeds))
          : 0,
    };
  } catch {
    return { affinity: 0, interactions: 0, feeds: 0 };
  }
}

function saveStats(stats: PetInteractionStats): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // 忽略受限环境中的本地存储错误
  }
}

export class PetInteractionController {
  private stats: PetInteractionStats;
  private recentClicks: number[] = [];
  private lastClick?: { atMs: number; x: number; y: number; streak: number };
  private dizzyUntilMs = -Infinity;
  private lastDragReactAtMs = -Infinity;
  private lastEdgeRecoilBubbleAtMs = -Infinity;
  private bubbleSeq = 0;
  private lineCounters = new Map<string, number>();
  private showcaseIndex = 0;
  private readonly exclusiveShowcaseIndices = new Map<string, number>();
  private readonly exclusivePlayIndices = new Map<string, number>();
  private headAlternator = 0;
  private centerAlternator = 0;

  constructor(initialStats?: PetInteractionStats) {
    this.stats = initialStats ? { ...initialStats } : loadStats();
  }

  getStats(): PetInteractionStats {
    return { ...this.stats };
  }

  handleClick(
    event: PetClickEvent,
    nowMs: number,
    context: InteractionContext,
  ): InteractionOutcome {
    const x = clamp(Number.isFinite(event.x) ? event.x : 0.5, 0, 1);
    const y = clamp(Number.isFinite(event.y) ? event.y : 0.72, 0, 1);

    // 1. Alt/Option + 单击：快捷投喂
    if (event.altKey) {
      this.recordInteraction(2, 1);
      return {
        steps: [{ state: 'jumping' }],
        expression: 'excited',
        expressionDurationMs: 2800,
        effect: { x, y, kind: 'snack', bounce: 1.15 },
        sound: 'feed',
        bubble: this.makeBubble(
          `${context.petName} · 收到投喂`,
          this.interactionLine(context.petId, 'feed'),
          [],
          nowMs + 3200,
        ),
      };
    }

    // 2. Shift + 单击：动作与表情轮播展示
    if (event.shiftKey) {
      this.recordInteraction(1, 0);
      const petId = context.petId ?? '';
      const exclusive = petExclusiveIdleActions(petId);
      const index =
        exclusive.length > 0
          ? this.nextExclusiveIndex(
              this.exclusiveShowcaseIndices,
              petId,
              exclusive.length + SHOWCASE_SEQUENCE.length,
            )
          : this.showcaseIndex++ % SHOWCASE_SEQUENCE.length;
      const idleAction = exclusive[index];
      if (idleAction) {
        const { label, durationMs } = IDLE_ACTIONS[idleAction];
        return {
          idleAction,
          idleActionDurationMs: durationMs,
          sound: idleActionSoundCue(idleAction) ?? 'showcase',
          bubble: this.makeBubble(
            `${context.petName} · ${label}`,
            this.pickLine(idleAction, IDLE_ACTION_MURMURS[idleAction]),
            [],
            nowMs + durationMs,
          ),
        };
      }
      const item = SHOWCASE_SEQUENCE[index - exclusive.length]!;
      return {
        ...(item.state ? { steps: [{ state: item.state, durationMs: item.durationMs }] } : {}),
        ...(item.expression
          ? { expression: item.expression, expressionDurationMs: item.durationMs ?? 2400 }
          : {}),
        effect: { x, y, kind: 'star', bounce: 0.9 },
        sound: 'showcase',
        bubble: this.makeBubble(
          `${context.petName} · ${item.state ? '动作演示' : item.label}`,
          item.detail ?? `正在表演：${item.label}`,
          [],
          nowMs + 2600,
        ),
      };
    }

    // 3. 眩晕恢复冷却期内轻柔反馈
    if (nowMs < this.dizzyUntilMs) {
      return {
        expression: 'angry',
        expressionDurationMs: 2000,
        effect: { x, y, kind: 'dizzy', bounce: 0.5, count: 2 },
        sound: 'dizzy_recover',
        bubble: this.makeBubble(
          `${context.petName} · 缓一缓`,
          this.interactionLine(context.petId, 'dizzy-recover'),
          [],
          nowMs + 2000,
        ),
      };
    }

    // 4. 统计短时间连戳频率，达到阈值触发眩晕彩蛋
    this.recentClicks = this.recentClicks.filter((ts) => nowMs - ts <= POKE_WINDOW_MS);
    this.recentClicks.push(nowMs);
    if (this.recentClicks.length >= DIZZY_THRESHOLD) {
      return {
        ...this.becomeDizzy(nowMs, context, 'dizzy', { x, y, bounce: 1.3 }),
        sound: 'dizzy',
      };
    }

    // 5. 计算连击次数（兼容原生 clickCount 与时间窗口判定）
    const isMultiClick =
      this.lastClick !== undefined &&
      nowMs - this.lastClick.atMs <= MULTI_CLICK_MS &&
      Math.hypot(x - this.lastClick.x, y - this.lastClick.y) <= MULTI_CLICK_DIST;
    const trackedStreak = isMultiClick ? this.lastClick!.streak + 1 : 1;
    const effectiveClickCount = Math.max(event.clickCount ?? 1, trackedStreak);
    this.lastClick = { atMs: nowMs, x, y, streak: effectiveClickCount };

    // 6. 三连击：活力应援连招
    if (effectiveClickCount >= 3) {
      this.recordInteraction(2, 0);
      return {
        steps: [{ state: 'running-right', durationMs: 650 }, { state: 'jumping' }],
        expression: 'excited',
        expressionDurationMs: 2800,
        effect: { x, y, kind: 'star', bounce: 1.2, count: 6 },
        sound: 'triple_combo',
        bubble: this.makeBubble(
          `${context.petName} · 三连击！`,
          this.interactionLine(context.petId, 'triple'),
          [],
          nowMs + 3200,
        ),
      };
    }

    // 7. 双击：打开快捷互动面板
    if (effectiveClickCount === 2) {
      this.recordInteraction(1, 0);
      return {
        steps: [{ state: 'jumping' }],
        expression: 'happy',
        expressionDurationMs: 2400,
        effect: { x, y, kind: 'sparkle', bounce: 1.05, count: 6 },
        sound: 'double_click',
        bubble: this.makePanelBubble(
          context.petName,
          summarizeStatus(context.snapshot, this.stats, context.notifySubagents ?? true),
          nowMs,
        ),
      };
    }

    // 8. 单击：按命中部位给出不同反应
    const zone = classifyHitZone(x, y);
    if (zone === 'head') {
      this.recordInteraction(1, 0);
      const turn = this.headAlternator++;
      const state = turn % 2 === 0 ? 'waving' : 'jumping';
      const expression: PetExpressionId = turn % 2 === 0 ? 'happy' : 'shy';
      return {
        steps: [{ state }],
        expression,
        expressionDurationMs: 2400,
        effect: { x, y, kind: 'heart', bounce: 0.85 },
        sound: 'pet_head',
        bubble: this.makeBubble(
          `${context.petName} · 摸摸头`,
          this.interactionLine(context.petId, 'head'),
          [],
          nowMs + QUIP_DURATION_MS,
        ),
      };
    }
    if (zone === 'body-left') {
      this.recordInteraction(1, 0);
      return {
        steps: [{ state: 'running-right', durationMs: 950 }],
        expression: 'shy',
        expressionDurationMs: 2000,
        effect: { x, y, kind: 'note', bounce: 0.95 },
        sound: 'dodge',
        bubble: this.makeBubble(
          `${context.petName} · 躲闪`,
          this.interactionLine(context.petId, 'body-left'),
          [],
          nowMs + QUIP_DURATION_MS,
        ),
      };
    }
    if (zone === 'body-right') {
      this.recordInteraction(1, 0);
      return {
        steps: [{ state: 'running-left', durationMs: 950 }],
        expression: 'shy',
        expressionDurationMs: 2000,
        effect: { x, y, kind: 'note', bounce: 0.95 },
        sound: 'dodge',
        bubble: this.makeBubble(
          `${context.petName} · 躲闪`,
          this.interactionLine(context.petId, 'body-right'),
          [],
          nowMs + QUIP_DURATION_MS,
        ),
      };
    }
    if (zone === 'feet') {
      this.recordInteraction(1, 0);
      return {
        steps: [{ state: 'jumping' }],
        expression: 'surprised',
        expressionDurationMs: 2200,
        effect: { x, y, kind: 'star', bounce: 1.2 },
        sound: 'tickle_feet',
        bubble: this.makeBubble(
          `${context.petName} · 好痒呀`,
          this.interactionLine(context.petId, 'feet'),
          [],
          nowMs + QUIP_DURATION_MS,
        ),
      };
    }

    this.recordInteraction(1, 0);
    const centerExpression: PetExpressionId =
      this.centerAlternator++ % 2 === 0 ? 'happy' : 'confused';
    return {
      steps: [{ state: 'waving' }],
      expression: centerExpression,
      expressionDurationMs: 2200,
      effect: { x, y, kind: 'sparkle', bounce: 1.0 },
      sound: 'poke_body',
      bubble: this.makeBubble(
        `${context.petName} · 轻拍回应`,
        this.interactionLine(context.petId, 'center'),
        [],
        nowMs + QUIP_DURATION_MS,
      ),
    };
  }

  handleAction(
    action: InteractionBubbleAction,
    nowMs: number,
    context: InteractionContext,
  ): InteractionOutcome {
    if (action === 'pet_notifications') {
      return { openNotifications: true, closeBubble: true };
    }
    if (action === 'pet_feed') {
      this.recordInteraction(2, 1);
      return {
        steps: [{ state: 'jumping' }],
        expression: 'excited',
        expressionDurationMs: 2800,
        effect: { x: 0.5, y: 0.68, kind: 'snack', bounce: 1.15, count: 6 },
        sound: 'feed',
        bubble: this.makePanelBubble(
          context.petName,
          this.interactionLine(context.petId, 'feed'),
          nowMs,
        ),
      };
    }
    this.recordInteraction(2, 0);
    const petId = context.petId ?? '';
    const exclusive = petExclusiveIdleActions(petId);
    if (exclusive.length > 0) {
      const idleAction =
        exclusive[this.nextExclusiveIndex(this.exclusivePlayIndices, petId, exclusive.length)]!;
      return {
        idleAction,
        idleActionDurationMs: IDLE_ACTIONS[idleAction].durationMs,
        sound: idleActionSoundCue(idleAction) ?? 'play',
        bubble: this.makePanelBubble(
          context.petName,
          this.pickLine(idleAction, IDLE_ACTION_MURMURS[idleAction]),
          nowMs,
        ),
      };
    }
    return {
      steps: [
        { state: 'running-right', durationMs: 700 },
        { state: 'running-left', durationMs: 700 },
        { state: 'jumping' },
      ],
      expression: 'excited',
      expressionDurationMs: 2800,
      effect: { x: 0.5, y: 0.66, kind: 'note', bounce: 1.1, count: 6 },
      sound: 'play',
      bubble: this.makePanelBubble(context.petName, this.pickLine('play', PLAY_LINES), nowMs),
    };
  }

  handleEdgeClick(
    event: PetClickEvent,
    nowMs: number,
    context: InteractionContext,
    stage: 'startle' | 'surrender' = 'startle',
  ): InteractionOutcome {
    this.recordInteraction(1, 0);
    if (stage === 'surrender') {
      return {
        expression: 'wink',
        expressionDurationMs: 2400,
        effect: { x: event.x, y: event.y, kind: 'heart', bounce: 0, count: 4 },
        sound: 'double_click',
        bubble: this.makeBubble(
          `${context.petName} · 捉迷藏认输`,
          this.interactionLine(context.petId, 'edge-surrender'),
          [],
          nowMs + 3600,
        ),
      };
    }
    return {
      expression: 'surprised',
      expressionDurationMs: 1800,
      effect: { x: event.x, y: event.y, kind: 'sparkle', bounce: 0, count: 3 },
      sound: 'poke_body',
      bubble: this.makeBubble(
        `${context.petName} · 被抓包啦`,
        this.interactionLine(context.petId, 'edge-click'),
        [],
        nowMs + 3200,
      ),
    };
  }

  handleEdgeRecoil(
    side: EdgeSide,
    nowMs: number,
    context: InteractionContext,
  ): InteractionOutcome | undefined {
    if (nowMs - this.lastEdgeRecoilBubbleAtMs < EDGE_RECOIL_BUBBLE_COOLDOWN_MS) {
      return undefined;
    }
    this.lastEdgeRecoilBubbleAtMs = nowMs;
    return {
      effect: { x: side === 'left' ? 0.14 : 0.86, y: 0.68, kind: 'sweat', bounce: 0, count: 1 },
      bubble: this.makeBubble(
        context.petName,
        this.interactionLine(context.petId, 'edge-recoil'),
        [],
        nowMs + 2400,
      ),
    };
  }

  handleEdgeUndock(nowMs: number, context: InteractionContext): InteractionOutcome {
    this.recordInteraction(1, 0);
    return {
      expression: 'happy',
      expressionDurationMs: 2000,
      effect: { x: 0.5, y: 0.72, kind: 'heart', bounce: 0, count: 4 },
      sound: 'double_click',
      bubble: this.makeBubble(
        context.petName,
        this.interactionLine(context.petId, 'edge-undock'),
        [],
        nowMs + QUIP_DURATION_MS,
      ),
    };
  }

  handleDragEnd(
    nowMs: number,
    context: InteractionContext,
    edge?: EdgeSide | null,
    moved = true,
    dizzy = false,
  ): InteractionOutcome | undefined {
    // 贴边时原地提起又放下，直接躲回去。
    if (edge && !moved) return undefined;
    if (edge) {
      return {
        expression: 'shy',
        expressionDurationMs: 2000,
        effect: { x: edge === 'left' ? 0.08 : 0.92, y: 0.72, kind: 'sparkle', bounce: 0, count: 3 },
        sound: 'drag_drop',
        bubble: this.makeBubble(
          context.petName,
          this.interactionLine(context.petId, 'edge-drop'),
          [],
          nowMs + QUIP_DURATION_MS,
        ),
      };
    }
    if (dizzy) {
      // 音效在晃晕的那一刻已经播过，落地时只瘫坐缓神。
      this.lastDragReactAtMs = nowMs;
      return this.becomeDizzy(nowMs, context, 'drag-dizzy', { x: 0.5, y: 0.7, bounce: 0.9 });
    }
    if (nowMs - this.lastDragReactAtMs < DRAG_REACT_COOLDOWN_MS) return undefined;
    this.lastDragReactAtMs = nowMs;
    return {
      steps: [{ state: 'jumping' }],
      expression: 'happy',
      expressionDurationMs: 2200,
      effect: { x: 0.5, y: 0.72, kind: 'sparkle', bounce: 0.9, count: 4 },
      sound: 'drag_drop',
      // 台词都在说新位置，原地放下时不说。
      bubble: moved
        ? this.makeBubble(
            `${context.petName} · 安顿好啦`,
            this.interactionLine(context.petId, 'drag'),
            [],
            nowMs + 2400,
          )
        : undefined,
    };
  }

  /** 连戳或晃动后晕倒：瘫坐缓神，期间再点击只会得到缓一缓的反应。 */
  private becomeDizzy(
    nowMs: number,
    context: InteractionContext,
    line: InteractionLine,
    effect: Omit<InteractionEffect, 'kind'>,
  ): InteractionOutcome {
    this.recentClicks = [];
    this.lastClick = undefined;
    this.dizzyUntilMs = nowMs + DIZZY_COOLDOWN_MS;
    this.recordInteraction(0, 0);
    return {
      steps: [{ state: 'failed' }],
      expression: 'dizzy',
      expressionDurationMs: 3200,
      effect: { ...effect, kind: 'dizzy' },
      bubble: this.makeBubble(
        `${context.petName} · 转晕啦`,
        this.interactionLine(context.petId, line),
        [],
        nowMs + 3400,
      ),
    };
  }

  private recordInteraction(affinityDelta: number, feedDelta: number): void {
    this.stats = {
      affinity: this.stats.affinity + affinityDelta,
      interactions: this.stats.interactions + 1,
      feeds: this.stats.feeds + feedDelta,
    };
    saveStats(this.stats);
  }

  private nextExclusiveIndex(indices: Map<string, number>, petId: string, length: number): number {
    const index = indices.get(petId) ?? 0;
    indices.set(petId, (index + 1) % length);
    return index;
  }

  private interactionLine(petId: string | undefined, bucket: InteractionLine): string {
    const lines = petId ? PET_INTERACTION_LINES[petId]?.[bucket] : undefined;
    return lines
      ? this.pickLine(`${petId}:${bucket}`, lines)
      : this.pickLine(bucket, INTERACTION_LINES[bucket]);
  }

  private pickLine(bucket: string, lines: readonly string[]): string {
    const index = this.lineCounters.get(bucket) ?? 0;
    this.lineCounters.set(bucket, index + 1);
    return lines[index % lines.length]!;
  }

  private makePanelBubble(petName: string, detail: string, nowMs: number): InteractionBubble {
    const tier = affinityTier(this.stats.affinity);
    return this.makeBubble(
      `${petName} · ${tier} ♥ ${this.stats.affinity}`,
      detail,
      ['pet_feed', 'pet_play', 'pet_notifications'],
      nowMs + PANEL_DURATION_MS,
    );
  }

  private makeBubble(
    title: string,
    detail: string,
    actions: InteractionBubbleAction[],
    expiresAtMs: number,
  ): InteractionBubble {
    return {
      id: `pet-interaction:${++this.bubbleSeq}`,
      title,
      detail,
      actions,
      expiresAtMs,
    };
  }
}
