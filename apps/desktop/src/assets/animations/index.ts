import askCallUrl from './ask-call.vrma?url';
import askNudgeUrl from './ask-nudge.vrma?url';
import deepBubbleBlowUrl from './deep-bubble-blow.vrma?url';
import deepDanceUrl from './deep-dance.vrma?url';
import deepMaidCurtsyUrl from './deep-maid-curtsy.vrma?url';
import deepTailBoogieUrl from './deep-tail-boogie.vrma?url';
import deepThinkEurekaUrl from './deep-think-eureka.vrma?url';
import dragDangleUrl from './drag-dangle.vrma?url';
import edgeCaughtLeftUrl from './edge-caught-left.vrma?url';
import edgeCaughtRightUrl from './edge-caught-right.vrma?url';
import edgeHideLeftUrl from './edge-hide-left.vrma?url';
import edgeHideRightUrl from './edge-hide-right.vrma?url';
import edgePeekLeftUrl from './edge-peek-left.vrma?url';
import edgePeekRightUrl from './edge-peek-right.vrma?url';
import edgeRecoilLeftUrl from './edge-recoil-left.vrma?url';
import edgeRecoilRightUrl from './edge-recoil-right.vrma?url';
import failedLoopUrl from './failed-loop.vrma?url';
import failedRecoverUrl from './failed-recover.vrma?url';
import failedUrl from './failed.vrma?url';
import idleUrl from './idle.vrma?url';
import interruptedUrl from './interrupted.vrma?url';
import jumpingUrl from './jumping.vrma?url';
import mioZephyrDanceUrl from './mio-zephyr-dance.vrma?url';
import mioFluteSerenadeUrl from './mio-flute-serenade.vrma?url';
import mioRingFlourishUrl from './mio-ring-flourish.vrma?url';
import mioEarTwitchUrl from './mio-ear-twitch.vrma?url';
import mioDiaryJotUrl from './mio-diary-jot.vrma?url';
import reviewUrl from './review.vrma?url';
import runningLeftUrl from './running-left.vrma?url';
import runningRightUrl from './running-right.vrma?url';
import runningUrl from './running.vrma?url';
import sitDozeUrl from './sit-doze.vrma?url';
import sitEnterUrl from './sit-enter.vrma?url';
import sitExitUrl from './sit-exit.vrma?url';
import sitIdleUrl from './sit-idle.vrma?url';
import sleepCurlUrl from './sleep-curl.vrma?url';
import stretchUrl from './stretch.vrma?url';
import waitingUrl from './waiting.vrma?url';
import walkingLeftUrl from './walking-left.vrma?url';
import walkingRightUrl from './walking-right.vrma?url';
import wavingUrl from './waving.vrma?url';
import workConfirmUrl from './work-confirm.vrma?url';
import workEnterUrl from './work-enter.vrma?url';
import workExitUrl from './work-exit.vrma?url';
import workSprintUrl from './work-sprint.vrma?url';
import workThinkUrl from './work-think.vrma?url';
import workTypingUrl from './work-typing.vrma?url';

export type VrmClipId =
  | 'idle'
  | 'running-right'
  | 'running-left'
  | 'walking-right'
  | 'walking-left'
  | 'running'
  | 'waving'
  | 'jumping'
  | 'waiting'
  | 'review'
  | 'ask-call'
  | 'ask-nudge'
  | 'interrupted'
  | 'failed'
  | 'failed-loop'
  | 'failed-recover'
  | 'stretch'
  | 'sit-enter'
  | 'sit-idle'
  | 'sit-doze'
  | 'sit-exit'
  | 'sleep-curl'
  | 'work-enter'
  | 'work-typing'
  | 'work-sprint'
  | 'work-think'
  | 'work-confirm'
  | 'work-exit'
  | 'drag-dangle'
  | 'edge-hide-left'
  | 'edge-hide-right'
  | 'edge-peek-left'
  | 'edge-peek-right'
  | 'edge-recoil-left'
  | 'edge-recoil-right'
  | 'edge-caught-left'
  | 'edge-caught-right'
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

export interface VrmClipSpec {
  url: string;
  loop: boolean;
  fadeSec: number;
  /** 逻辑名义时长（毫秒），用于无 WebGL 环境的测试/调度同步 */
  durationMs: number;
}

export const SHARED_VRMA_CLIPS: Readonly<Record<VrmClipId, VrmClipSpec>> = {
  idle: { url: idleUrl, loop: true, fadeSec: 0.28, durationMs: 2800 },
  'running-right': { url: runningRightUrl, loop: true, fadeSec: 0.16, durationMs: 720 },
  'running-left': { url: runningLeftUrl, loop: true, fadeSec: 0.16, durationMs: 720 },
  'walking-right': { url: walkingRightUrl, loop: true, fadeSec: 0.26, durationMs: 960 },
  'walking-left': { url: walkingLeftUrl, loop: true, fadeSec: 0.26, durationMs: 960 },
  running: { url: runningUrl, loop: true, fadeSec: 0.18, durationMs: 840 },
  waving: { url: wavingUrl, loop: false, fadeSec: 0.18, durationMs: 1500 },
  jumping: { url: jumpingUrl, loop: false, fadeSec: 0.14, durationMs: 1050 },
  waiting: { url: waitingUrl, loop: true, fadeSec: 0.24, durationMs: 2200 },
  review: { url: reviewUrl, loop: true, fadeSec: 0.24, durationMs: 2400 },
  'ask-call': { url: askCallUrl, loop: false, fadeSec: 0.16, durationMs: 1150 },
  'ask-nudge': { url: askNudgeUrl, loop: false, fadeSec: 0.18, durationMs: 1300 },
  interrupted: { url: interruptedUrl, loop: false, fadeSec: 0.14, durationMs: 1400 },
  failed: { url: failedUrl, loop: false, fadeSec: 0.24, durationMs: 1500 },
  'failed-loop': { url: failedLoopUrl, loop: true, fadeSec: 0.16, durationMs: 2400 },
  'failed-recover': { url: failedRecoverUrl, loop: false, fadeSec: 0.16, durationMs: 650 },
  stretch: { url: stretchUrl, loop: false, fadeSec: 0.22, durationMs: 2400 },
  'sit-enter': { url: sitEnterUrl, loop: false, fadeSec: 0.18, durationMs: 480 },
  'sit-idle': { url: sitIdleUrl, loop: true, fadeSec: 0.24, durationMs: 2600 },
  'sit-doze': { url: sitDozeUrl, loop: true, fadeSec: 0.26, durationMs: 3600 },
  'sit-exit': { url: sitExitUrl, loop: false, fadeSec: 0.18, durationMs: 440 },
  'sleep-curl': { url: sleepCurlUrl, loop: true, fadeSec: 0.3, durationMs: 3200 },
  'work-enter': { url: workEnterUrl, loop: false, fadeSec: 0.16, durationMs: 450 },
  'work-typing': { url: workTypingUrl, loop: true, fadeSec: 0.22, durationMs: 1400 },
  'work-sprint': { url: workSprintUrl, loop: true, fadeSec: 0.16, durationMs: 720 },
  'work-think': { url: workThinkUrl, loop: true, fadeSec: 0.24, durationMs: 2400 },
  'work-confirm': { url: workConfirmUrl, loop: false, fadeSec: 0.16, durationMs: 1100 },
  'work-exit': { url: workExitUrl, loop: false, fadeSec: 0.18, durationMs: 380 },
  'drag-dangle': { url: dragDangleUrl, loop: true, fadeSec: 0.14, durationMs: 1300 },
  'edge-hide-left': { url: edgeHideLeftUrl, loop: true, fadeSec: 0.2, durationMs: 2600 },
  'edge-hide-right': { url: edgeHideRightUrl, loop: true, fadeSec: 0.2, durationMs: 2600 },
  'edge-peek-left': { url: edgePeekLeftUrl, loop: true, fadeSec: 0.22, durationMs: 2800 },
  'edge-peek-right': { url: edgePeekRightUrl, loop: true, fadeSec: 0.22, durationMs: 2800 },
  'edge-recoil-left': { url: edgeRecoilLeftUrl, loop: false, fadeSec: 0.08, durationMs: 380 },
  'edge-recoil-right': { url: edgeRecoilRightUrl, loop: false, fadeSec: 0.08, durationMs: 380 },
  'edge-caught-left': { url: edgeCaughtLeftUrl, loop: false, fadeSec: 0.14, durationMs: 1100 },
  'edge-caught-right': { url: edgeCaughtRightUrl, loop: false, fadeSec: 0.14, durationMs: 1100 },
  'deep-dance': { url: deepDanceUrl, loop: false, fadeSec: 0.22, durationMs: 4800 },
  'deep-bubble-blow': { url: deepBubbleBlowUrl, loop: false, fadeSec: 0.22, durationMs: 4200 },
  'deep-think-eureka': { url: deepThinkEurekaUrl, loop: false, fadeSec: 0.22, durationMs: 4600 },
  'deep-maid-curtsy': { url: deepMaidCurtsyUrl, loop: false, fadeSec: 0.24, durationMs: 3800 },
  'deep-tail-boogie': { url: deepTailBoogieUrl, loop: false, fadeSec: 0.22, durationMs: 4000 },
  'mio-zephyr-dance': { url: mioZephyrDanceUrl, loop: false, fadeSec: 0.22, durationMs: 4800 },
  'mio-flute-serenade': { url: mioFluteSerenadeUrl, loop: false, fadeSec: 0.22, durationMs: 5000 },
  'mio-ring-flourish': { url: mioRingFlourishUrl, loop: false, fadeSec: 0.22, durationMs: 4400 },
  'mio-ear-twitch': { url: mioEarTwitchUrl, loop: false, fadeSec: 0.22, durationMs: 4000 },
  'mio-diary-jot': { url: mioDiaryJotUrl, loop: false, fadeSec: 0.22, durationMs: 4600 },
};

export const VRM_CLIP_IDS = Object.keys(SHARED_VRMA_CLIPS) as VrmClipId[];

export function isVrmClipId(value: string): value is VrmClipId {
  return Object.prototype.hasOwnProperty.call(SHARED_VRMA_CLIPS, value);
}

export function isVrmClipAvailable(value: string, petId?: string): value is VrmClipId {
  return (
    isVrmClipId(value) &&
    (!value.startsWith('deep-') || petId === 'deep-3d') &&
    (!value.startsWith('mio-') || petId === 'mio-3d')
  );
}
