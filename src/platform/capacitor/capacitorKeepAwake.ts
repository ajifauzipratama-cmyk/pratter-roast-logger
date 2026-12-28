import { KeepAwake } from '@capacitor-community/keep-awake';
import type { KeepAwakeAdapter } from '../types.ts';

export function createCapacitorKeepAwakeAdapter(): KeepAwakeAdapter {
  return {
    async keepAwake(): Promise<void> {
      await KeepAwake.keepAwake();
    },

    async allowSleep(): Promise<void> {
      await KeepAwake.allowSleep();
    },

    async isSupported(): Promise<boolean> {
      const res = await KeepAwake.isSupported();
      return Boolean(res?.isSupported);
    },
  };
}
