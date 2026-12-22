import { SHARED_VRMA_CLIPS, type VrmClipId } from '../assets/animations';
import type { PetExpressionId } from '../types';
import type { ExpressionSample } from './expressions';

// 蹲下后短暂停留，再通知上层结束本次提醒。
export const FAILED_HOLD_MS = 800;
const WAIT_MS = 5200;
const PULSE_WINDOW_MS = 240;

export function isTaskFeedbackState(state: string): boolean {
  return state === 'failed' || state === 'interrupted' || state === 'waiting' || state === 'review';
}

interface TaskFrame {
  clipId: VrmClipId;
  expression?: ExpressionSample;
  lookY?: number;
  particle?: 'question' | 'sweat';
}

function expression(id: PetExpressionId, elapsedMs: number, weight: number): ExpressionSample {
  return {
    id,
    elapsedMs,
    durationMs: 2400,
    progress: Math.min(1, elapsedMs / 2400),
    alpha: weight,
    priority: 3,
  };
}

export class TaskFeedback {
  private lastPulse?: string;

  reset(): void {
    this.lastPulse = undefined;
  }

  private pulse(
    key: string,
    elapsedMs: number,
    kind: TaskFrame['particle'],
  ): TaskFrame['particle'] {
    const fresh = key !== this.lastPulse;
    this.lastPulse = key;
    return fresh && elapsedMs < PULSE_WINDOW_MS ? kind : undefined;
  }

  sample(state: string, elapsedMs: number): TaskFrame | undefined {
    switch (state) {
      case 'failed':
        return {
          clipId: elapsedMs < SHARED_VRMA_CLIPS.failed.durationMs ? 'failed' : 'failed-loop',
          expression: expression('sad', elapsedMs, 0.95),
          particle: this.pulse('failed', elapsedMs, 'sweat'),
        };
      case 'interrupted': {
        const startled = elapsedMs < 480;
        const phaseMs = startled ? elapsedMs : elapsedMs - 480;
        const timeLeft = SHARED_VRMA_CLIPS.interrupted.durationMs - elapsedMs;
        return {
          clipId: 'interrupted',
          expression:
            timeLeft > 0
              ? expression(
                  startled ? 'surprised' : 'confused',
                  phaseMs,
                  Math.min(1, timeLeft / 220),
                )
              : undefined,
          particle: this.pulse(
            startled ? 'startle' : 'shrug',
            phaseMs,
            startled ? 'sweat' : 'question',
          ),
        };
      }
      case 'waiting':
      case 'review': {
        const callMs = SHARED_VRMA_CLIPS['ask-call'].durationMs;
        if (elapsedMs < callMs) {
          return {
            clipId: 'ask-call',
            expression: expression('confused', elapsedMs, 0.9),
            lookY: -0.22,
            particle: this.pulse('call', elapsedMs, 'question'),
          };
        }
        const period = WAIT_MS + SHARED_VRMA_CLIPS['ask-nudge'].durationMs;
        const sinceCall = elapsedMs - callMs;
        const cycle = Math.floor(sinceCall / period);
        const cycleMs = sinceCall % period;
        const nudging = cycleMs >= WAIT_MS;
        const phaseMs = nudging ? cycleMs - WAIT_MS : cycleMs;
        const pulseMs = phaseMs % (WAIT_MS / 2);
        const beat = Math.floor(phaseMs / (WAIT_MS / 2));
        return {
          clipId: nudging ? 'ask-nudge' : state,
          expression: expression(
            nudging ? 'surprised' : 'confused',
            phaseMs,
            nudging ? 0.74 : 0.82,
          ),
          lookY: nudging ? -0.23 : state === 'review' ? -0.19 : -0.12,
          particle: this.pulse(
            `${cycle}:${nudging ? 'nudge' : beat}`,
            pulseMs,
            nudging ? 'sweat' : 'question',
          ),
        };
      }
    }
    return undefined;
  }
}
