import { WebPlugin } from '@capacitor/core';

import type { BillNativePlugin } from './definitions.js';

const PREFIX = 'bill.secure.';

/**
 * Web fallback. The real app never stores credentials through this path:
 * browsers rely on HttpOnly cookies, Windows on the Credential Manager and
 * iOS on the Keychain implementation in this plugin.
 */
export class BillNativeWeb extends WebPlugin implements BillNativePlugin {
  async recognize(): Promise<{ lines: string[] }> {
    throw new Error('本机 OCR 仅在 iOS 上可用');
  }

  async readClipboardImage(): Promise<{ base64?: string }> {
    throw new Error('读取剪贴板图片仅在 iOS 上可用');
  }

  async secureSet(options: { key: string; value: string }): Promise<void> {
    localStorage.setItem(PREFIX + options.key, options.value);
  }

  async secureGet(options: { key: string }): Promise<{ value: string | null }> {
    return { value: localStorage.getItem(PREFIX + options.key) };
  }

  async secureDelete(options: { key: string }): Promise<void> {
    localStorage.removeItem(PREFIX + options.key);
  }
}
