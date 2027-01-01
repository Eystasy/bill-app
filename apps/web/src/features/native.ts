/** Desktop / PWA glue: install prompt, Tauri settings commands, window helpers. */
import { runtimePlatform } from '../core/platform';
import type { AppSettings } from '../core/types';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

/** Call once at startup (web only). Returns a disposer. */
export function initInstallPrompt(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onPrompt = (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    notify();
  };
  const onInstalled = () => {
    deferredPrompt = null;
    notify();
  };
  window.addEventListener('beforeinstallprompt', onPrompt);
  window.addEventListener('appinstalled', onInstalled);
  return () => {
    window.removeEventListener('beforeinstallprompt', onPrompt);
    window.removeEventListener('appinstalled', onInstalled);
  };
}

export function canInstallPwa(): boolean {
  return deferredPrompt !== null;
}

export function onInstallStateChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function promptInstallPwa(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  const ev = deferredPrompt;
  deferredPrompt = null;
  try {
    await ev.prompt();
    const choice = await ev.userChoice;
    notify();
    return choice.outcome;
  } catch {
    notify();
    return 'unavailable';
  }
}

// ---------------------------------------------------------------------------
// Tauri commands (Windows)
// ---------------------------------------------------------------------------

export async function tauriInvoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (runtimePlatform() !== 'tauri') return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<T>(cmd, args);
  } catch {
    return null;
  }
}

/** Push desktop-only preferences to the Rust side (tray / shortcut / window behaviour). */
export async function applyDesktopSettings(settings: Pick<AppSettings, 'closeToTray' | 'globalShortcutEnabled'>): Promise<void> {
  if (runtimePlatform() !== 'tauri') return;
  await tauriInvoke('set_close_to_tray', { enabled: settings.closeToTray });
  await tauriInvoke('set_global_shortcut', { enabled: settings.globalShortcutEnabled });
}

export async function setGlobalShortcut(enabled: boolean): Promise<boolean> {
  const res = await tauriInvoke<boolean>('set_global_shortcut', { enabled });
  return res !== null ? !!res : false;
}

export async function setCloseToTray(enabled: boolean): Promise<void> {
  await tauriInvoke('set_close_to_tray', { enabled });
}

/** Tell the tray to show the main window and focus it. */
export async function showMainWindow(): Promise<void> {
  await tauriInvoke('show_main_window');
}

export async function currentShortcut(): Promise<string | null> {
  return (await tauriInvoke<string | null>('current_shortcut')) ?? null;
}
