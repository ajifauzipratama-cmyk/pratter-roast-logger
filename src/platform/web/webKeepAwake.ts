import type { KeepAwakeAdapter } from '../types.ts';

interface MinimalWakeLockSentinel {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: 'screen'): Promise<MinimalWakeLockSentinel>;
  };
}

function getWakeLockApi(): NavigatorWithWakeLock['wakeLock'] | null {
  if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
    return null;
  }
  const nav = navigator as unknown as NavigatorWithWakeLock;
  return nav.wakeLock ?? null;
}

/**
 * Safe web Screen Wake Lock adapter with graceful no-op fallback in Node/unsupported browsers.
 */
export function createWebKeepAwakeAdapter(): KeepAwakeAdapter {
  let sentinel: MinimalWakeLockSentinel | null = null;

  return {
    async keepAwake(): Promise<void> {
      const wakeLock = getWakeLockApi();
      if (!wakeLock) {
        return;
      }
      if (sentinel) {
        return;
      }
      try {
        const acquired = await wakeLock.request('screen');
        sentinel = acquired;
        acquired.addEventListener('release', () => {
          if (sentinel === acquired) {
            sentinel = null;
          }
        });
      } catch {
        sentinel = null;
      }
    },

    async allowSleep(): Promise<void> {
      const current = sentinel;
      if (!current) {
        return;
      }
      try {
        await current.release();
      } catch {
        // Ignore release errors when document/tab already dropped wake lock.
      } finally {
        if (sentinel === current) {
          sentinel = null;
        }
      }
    },

    async isSupported(): Promise<boolean> {
      return getWakeLockApi() !== null;
    },
  };
}
