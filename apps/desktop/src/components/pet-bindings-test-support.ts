import { vi } from 'vitest';
import { listen } from '@tauri-apps/api/event';
import type { PetSnapshot } from '../types';
import fixture from '../../../../tests/fixtures/events/child-folding.json';

// pet-bindings 系列测试共用的辅助函数；各测试文件需自行 mock @tauri-apps/api/event。
export function deliverBubbleAction(stamp: number, action: string, bubble = 0) {
  const handler = vi.mocked(listen).mock.lastCall?.[1];
  if (!handler) throw new Error('缺少气泡输入监听');
  handler({ event: 'pet:bubble-action', id: 1, payload: { stamp, bubble, action } });
}

export function singleAttentionSnapshot(): PetSnapshot {
  const snap = structuredClone(fixture.expected) as PetSnapshot;
  snap.sessions = [snap.sessions[0]!];
  snap.notifications = snap.notifications.filter(
    (n) => n.key.sessionId === snap.sessions[0]!.key.sessionId,
  );
  return snap;
}

export function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
  };
}
