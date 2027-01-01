import { BillNative } from '@bill/native';
import { invoke } from '@tauri-apps/api/core';
import { runtimePlatform } from './platform';

/**
 * Credential storage:
 *  - iOS     : Keychain via the local BillNative Capacitor plugin
 *  - Windows : Windows Credential Manager via a Tauri command (`keyring` crate)
 *  - Web     : never touched — HttpOnly cookies are managed by the browser
 */
export const secureStorage = {
  async get(key: string): Promise<string | null> {
    const rt = runtimePlatform();
    try {
      if (rt === 'ios-native') {
        const res = await BillNative.secureGet({ key });
        return res.value ?? null;
      }
      if (rt === 'tauri') {
        const v = await invoke<string | null>('secure_get', { key });
        return v ?? null;
      }
    } catch (err) {
      console.warn('secureStorage.get failed', err);
    }
    return null;
  },

  async set(key: string, value: string): Promise<void> {
    const rt = runtimePlatform();
    if (rt === 'ios-native') {
      await BillNative.secureSet({ key, value });
      return;
    }
    if (rt === 'tauri') {
      await invoke('secure_set', { key, value });
    }
  },

  async delete(key: string): Promise<void> {
    const rt = runtimePlatform();
    try {
      if (rt === 'ios-native') {
        await BillNative.secureDelete({ key });
        return;
      }
      if (rt === 'tauri') {
        await invoke('secure_delete', { key });
      }
    } catch (err) {
      console.warn('secureStorage.delete failed', err);
    }
  },
};
