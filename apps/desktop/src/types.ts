import type { InteractionEffect } from './animation/effects';

export interface FrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ModelSpec {
  path: string;
  scale: number;
  yOffset: number;
  cameraFov: number;
  cameraDistance: number;
  cameraTargetY: number;
}

export type PetExpressionId =
  | 'happy'
  | 'excited'
  | 'confused'
  | 'angry'
  | 'sad'
  | 'shy'
  | 'sleepy'
  | 'surprised'
  | 'dizzy'
  | 'smug'
  | 'wink';

export interface HelmetEyeGlowState {
  color: string;
  intensity: number;
  pulseHz: number;
  pulseAmplitude: number;
  flicker?: number;
}

export interface HelmetSteamConfig {
  anchorName: string;
  /** 找不到锚点时，使用归一化头骨局部坐标中的偏移（原始模型单位）。 */
  localOffset: readonly [number, number, number];
  /** 每条气孔沿发射节点局部 X 轴的偏移（原始模型单位）。 */
  holeOffsets: readonly number[];
  triggerExpressions: readonly PetExpressionId[];
  particlesPerSecond: number;
  speed: number;
  spread: number;
  color: string;
}

export interface HelmetFxConfig {
  eyeMaterialNames: readonly string[];
  neutral: HelmetEyeGlowState;
  expressions?: Partial<Record<PetExpressionId, HelmetEyeGlowState>>;
  angrySteam?: HelmetSteamConfig;
}

export interface ArmClearanceConfig {
  /** 原始 hips 局部坐标（米），+X 为角色左侧，+Z 为前方。截面按 Y 递增并线性插值。 */
  sections: readonly { y: number; radiusX: number; radiusZ: number }[];
  /** 手臂采样点到碰撞包络的安全距离（米）。 */
  margin: number;
  /** 校正回落的指数平滑速率（每秒）。 */
  smoothingRate: number;
  /** 从蒙皮网格采样手臂外缘与躯干包络。 */
  useMeshEnvelope?: boolean;
  skirtSpring?: {
    jointPrefixes: readonly string[];
    stiffnessScale: number;
    minHitRadius: number;
  };
}

export interface PetManifest {
  version: 2;
  id: string;
  name: string;
  model: ModelSpec;
  expressionMap?: Record<string, string>;
  expressionPoses?: Record<string, string>;
  animationOverrides?: Record<string, string>;
  armClearance?: ArmClearanceConfig;
  helmetFx?: HelmetFxConfig;
}

export type Source = 'codex' | 'deepseek' | 'antigravity' | 'claude_code';
export interface SessionKey {
  source: Source;
  installationId: string;
  sessionId: string;
}
export interface ProjectContext {
  name: string;
  directory?: string;
}
export type Reason = 'approval' | 'answer';
export type Outcome = 'completed' | 'interrupted' | 'failed' | 'unknown';
export interface PendingRequest {
  id: string;
  turnId?: string;
  reason: Reason;
  summary?: string;
  lifetime?: 'turn' | 'until_resolved';
}
export interface SessionProjection {
  key: SessionKey;
  status: 'running' | 'needs_attention' | 'ended' | 'interrupted' | 'failed' | 'unknown';
  parentSessionId?: string;
  isSubagent?: boolean;
  turnId?: string;
  pending: PendingRequest[];
  project?: ProjectContext;
  summary?: string;
  unread: boolean;
  lastEventAtMs: number;
}
export type NotificationKind =
  | {
      type: 'attention';
      requestId: string;
      reason: Reason;
      resolved: boolean;
      lifetime?: 'turn' | 'until_resolved';
    }
  | { type: 'turn_ended'; outcome: Outcome };
export interface NotificationRecord {
  id: string;
  key: SessionKey;
  turnId?: string;
  kind: NotificationKind;
  summary?: string;
  project?: ProjectContext;
  occurredAtMs: number;
  read: boolean;
}
export interface PetSnapshot {
  revision: number;
  sessions: SessionProjection[];
  notifications: NotificationRecord[];
  importedUnreadEnds?: SessionKey[];
  active?: SessionKey;
}
export interface Placement {
  x: number;
  y: number;
  scale: number;
  monitorId: string | null;
}

export type EdgeSide = 'left' | 'right';

export interface EdgePeekState {
  side: EdgeSide | null;
  dragging: boolean;
  /** 桌宠此刻在窗口内的抬高量，以窗口高度为单位。 */
  rise?: number;
  /** 抬高量将要停下的值。 */
  restRise?: number;
}

export interface PetDragMoveEvent {
  dx: number;
  dy: number;
}

export interface PetDragEndEvent {
  edge: EdgeSide | null;
  /** 为 false 表示只是原地提起又放下。 */
  moved?: boolean;
  dx?: number;
  dy?: number;
}

export interface PetPointerEvent {
  /** 以定位框左上角为原点，允许超出 [0, 1]。 */
  x: number;
  y: number;
  /** 从桌宠视线锚点出发的逻辑像素位移，向右和向下为正。 */
  dx: number;
  dy: number;
  hoveringPet: boolean;
  hoveringBubble: boolean;
  pressed: boolean;
}

export type DeepSeekModel = 'deepseek-chat' | 'deepseek-reasoner';
export type SoundPack = 'healing' | 'retro' | 'minimal';
export type PetSoundCue =
  | 'pet_head'
  | 'poke_body'
  | 'dodge'
  | 'tickle_feet'
  | 'double_click'
  | 'triple_combo'
  | 'dizzy'
  | 'dizzy_recover'
  | 'feed'
  | 'play'
  | 'showcase'
  | 'drag_drop'
  | 'ambient_hop'
  | 'ambient_wave'
  | 'ambient_murmur'
  | 'mio_flute'
  | 'mio_diary'
  | 'mio_dance'
  | 'mio_ring'
  | 'mio_ear'
  | 'alert_approval'
  | 'alert_answer'
  | 'alert_complete'
  | 'alert_failed'
  | 'alert_interrupted';
export type ActivityRangePreset =
  'full' | 'bottom' | 'lower_half' | 'left_edge' | 'right_edge' | 'custom';
export interface ActivityRange {
  preset: ActivityRangePreset;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}
export interface DeepSeekActivityStatus {
  configured: boolean;
  enabled: boolean;
  running: boolean;
  model: string;
  lastAction?: string | null;
  lastThought?: string | null;
  lastUpdatedAtMs?: number | null;
  lastError?: string | null;
}
export interface DeepSeekTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  reply: string;
}
export type IdleActionId =
  | 'glance-around'
  | 'stretch'
  | 'doze'
  | 'hum-sway'
  | 'mini-hop'
  | 'pacing'
  | 'curious-peek'
  | 'happy-wiggle'
  | 'spin-peek'
  | 'daydream'
  | 'sit-rest'
  | 'sit-doze'
  | 'nap'
  | 'deep-dance'
  | 'deep-bubble-blow'
  | 'deep-think-eureka'
  | 'deep-maid-curtsy'
  | 'deep-tail-boogie'
  | 'mio-zephyr-dance'
  | 'mio-flute-serenade'
  | 'mio-ring-flourish'
  | 'mio-ear-twitch'
  | 'mio-diary-jot';

/** 自主移动的路程与速度曲线，由原生端随活动开始事件给出。 */
export interface Locomotion {
  distancePx: number;
  /** 迈步前看向目标的时长，不计入 durationMs。 */
  leadMs: number;
  /** 起步加速与停下减速各自的时长。 */
  rampMs: number;
  durationMs: number;
  /** 起点与终点处的行进方向（屏幕坐标，向右、向下为正）。 */
  from: [number, number];
  to: [number, number];
}

export interface PetActivityEvent {
  id: string;
  phase: 'start' | 'update' | 'end';
  state?: string;
  idleAction?: IdleActionId;
  idleActionDurationMs?: number;
  expression?: PetExpressionId;
  expressionDurationMs?: number;
  effect?: InteractionEffect;
  thought?: string;
  thoughtDurationMs?: number;
  locomotion?: Locomotion;
}
export interface Settings {
  revision: number;
  fps: 30 | 60;
  sound: boolean;
  interactionSound?: boolean;
  ambientSound?: boolean;
  soundPack?: SoundPack;
  soundVolume?: number;
  autostart: boolean;
  petId: string;
  mutedSources: Source[];
  notifySubagents?: boolean;
  deepseekEnabled?: boolean;
  deepseekModel?: DeepSeekModel;
  deepseekApiKeyConfigured?: boolean;
  deepseekApiKeyHint?: string | null;
  activityRange?: ActivityRange;
  activitySpeed?: number;
  bubbleAutoCloseSeconds?: number;
  placement: Placement;
}
export type SettingsPatch = Partial<
  Omit<Settings, 'revision' | 'placement' | 'deepseekApiKeyConfigured' | 'deepseekApiKeyHint'>
> & {
  deepseekApiKey?: string;
  placement?: Placement | Pick<Placement, 'scale'>;
};
export interface PetChoice {
  id: string;
  name: string;
  builtin?: boolean;
}
export interface DeletePetResult {
  id: string;
  name: string;
  settings?: Settings;
}
export interface PoseCorrectiveTrigger {
  vrm_humanoid_bone: string;
  vrm_to_blender_basis_quaternion_wxyz: readonly number[];
  vrm_raw_local_rest_quaternion_wxyz: readonly number[];
  target_quaternion_wxyz: readonly number[];
  cos_zero: number;
  cos_full: number;
}

export interface PoseCorrectiveRule {
  expression: string;
  triggers: readonly PoseCorrectiveTrigger[];
}

export interface PoseCorrectiveConfig {
  correctives: readonly PoseCorrectiveRule[];
}

export interface PetAsset {
  manifest: PetManifest;
  modelUrl: string;
  animationOverrideUrls?: Record<string, string>;
  poseCorrectives?: PoseCorrectiveConfig;
}
export interface IntegrationStatus {
  source: Source;
  host: string;
  installationId?: string | null;
  version?: string | null;
  installed: boolean;
  capabilities: { name: string; status: 'verified' | 'unsupported' | 'unverified' }[];
  problem?: string | null;
  target: string;
}
export interface InstallReport {
  changed: boolean;
  backupPath?: string | null;
  ownedEntryIds: string[];
  warnings: string[];
  bundlePath?: string | null;
}

export type OpenIntent = 'session' | 'application';
export type OpenOutcome =
  | { status: 'requested' }
  | { status: 'application_only'; opened: boolean }
  | { status: 'unavailable' };
