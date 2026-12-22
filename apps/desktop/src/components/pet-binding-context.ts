import { api } from '../api';
import type { PetSnapshot, PetSoundCue, Settings } from '../types';
import type { mountPet } from './pet';
import type { InteractionContext } from './pet-interactions';
import { isSubagentSession } from './reminder';

export type PetHandle = ReturnType<typeof mountPet>;

/** 桌宠各绑定模块（气泡、贴边拖拽、活动调度）共享的运行时状态，由 bindReminder 统一持有和更新。 */
export interface PetBindingContext {
  readonly canvas: HTMLCanvasElement;
  readonly pet: PetHandle;
  /** 校验模式下固定展示的状态，此时禁用所有交互、自主活动和贴边逻辑。 */
  readonly validationState?: string;
  stopped: boolean;
  settings?: Settings;
  snapshot?: PetSnapshot;
  selectedPet: string;
  petName: string;
}

export function notifySubagentsEnabled(ctx: PetBindingContext): boolean {
  return ctx.settings?.notifySubagents ?? true;
}

export function isAutonomyActive(ctx: PetBindingContext): boolean {
  return Boolean(ctx.settings?.deepseekApiKeyConfigured && (ctx.settings?.deepseekEnabled ?? true));
}

export function hasUrgentAttention(ctx: PetBindingContext): boolean {
  const allowSubagents = notifySubagentsEnabled(ctx);
  return Boolean(
    ctx.snapshot?.sessions.some(
      (session) =>
        session.status === 'needs_attention' && (allowSubagents || !isSubagentSession(session)),
    ),
  );
}

/** 贴边互动只需要宠物身份。 */
export function petIdentity(ctx: PetBindingContext): InteractionContext {
  return { petName: ctx.petName, petId: ctx.selectedPet };
}

/** 本体点击、拖拽与面板操作需要结合会话快照生成互动。 */
export function interactionContext(ctx: PetBindingContext): InteractionContext {
  return {
    petName: ctx.petName,
    petId: ctx.selectedPet,
    snapshot: ctx.snapshot,
    notifySubagents: notifySubagentsEnabled(ctx),
  };
}

export function playPetSound(cue: PetSoundCue): void {
  void Promise.resolve(api.playPetSound(cue)).catch(console.error);
}
