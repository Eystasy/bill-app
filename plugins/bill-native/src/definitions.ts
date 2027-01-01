export interface BillNativePlugin {
  /**
   * On-device OCR using Apple Vision. Pass a base64 encoded image or omit it to
   * read the current pasteboard image (used by the Shortcuts workflow).
   */
  recognize(options?: { base64?: string }): Promise<{ lines: string[] }>;

  /** Read an image from UIPasteboard and return it as a JPEG base64 string. */
  readClipboardImage(): Promise<{ base64?: string; width?: number; height?: number }>;

  /** Store a secret in the iOS Keychain (accessible after first unlock, this device only). */
  secureSet(options: { key: string; value: string }): Promise<void>;

  /** Read a secret from the iOS Keychain. */
  secureGet(options: { key: string }): Promise<{ value: string | null }>;

  /** Remove a secret from the iOS Keychain. */
  secureDelete(options: { key: string }): Promise<void>;
}
