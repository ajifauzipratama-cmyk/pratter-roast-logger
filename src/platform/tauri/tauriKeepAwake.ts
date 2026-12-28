import type { KeepAwakeAdapter } from '../types.ts';

async function getInvoke() {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke;
}

/**
 * Tauri v2 desktop keep-awake adapter backed by Rust `keepawake` crate.
 */
export function createTauriKeepAwakeAdapter(): KeepAwakeAdapter {
  return {
    async keepAwake(): Promise<void> {
      const invoke = await getInvoke();
      await invoke<void>('power_keep_awake');
    },

    async allowSleep(): Promise<void> {
      const invoke = await getInvoke();
      await invoke<void>('power_allow_sleep');
    },

    async isSupported(): Promise<boolean> {
      const invoke = await getInvoke();
      return Boolean(await invoke<boolean>('power_is_supported'));
    },
  };
}
