import { Capacitor } from '@capacitor/core';

export type Skin = 'ios' | 'windows' | 'web';
export type RuntimePlatform = 'ios-native' | 'tauri' | 'web';

export const DEMO_TODAY = '2026-12-20';

function hasTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function hasCapacitorIOS(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

export function runtimePlatform(): RuntimePlatform {
  if (hasCapacitorIOS()) return 'ios-native';
  if (hasTauri()) return 'tauri';
  return 'web';
}

export function isNativeClient(): boolean {
  return runtimePlatform() !== 'web';
}

export function detectSkin(): Skin {
  const q = new URLSearchParams(window.location.search);
  const p = q.get('skin');
  if (p === 'ios' || p === 'windows' || p === 'web') {
    sessionStorage.setItem('bill.skin', p);
    return p;
  }
  const stored = sessionStorage.getItem('bill.skin');
  if (stored === 'ios' || stored === 'windows' || stored === 'web') return stored;
  const rt = runtimePlatform();
  if (rt === 'ios-native') return 'ios';
  if (rt === 'tauri') return 'windows';
  return 'web';
}

export function detectDemo(): boolean {
  const q = new URLSearchParams(window.location.search);
  if (q.get('demo') === '1') {
    sessionStorage.setItem('bill.demo', '1');
    return true;
  }
  if (q.get('demo') === '0') {
    sessionStorage.removeItem('bill.demo');
    return false;
  }
  return sessionStorage.getItem('bill.demo') === '1';
}

export function exitDemoFlag(): void {
  sessionStorage.removeItem('bill.demo');
}

export function isDemoUrl(): boolean {
  return new URLSearchParams(window.location.search).get('demo') === '1';
}

const API_KEY = 'bill.apiBase';
export const DEFAULT_NATIVE_API = 'https://bill.okkk.top';

export function normalizeApiBase(base: string): string {
  const trimmed = (base || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) return `https://${trimmed}`;
  return trimmed;
}

export function getApiBase(): string {
  if (!isNativeClient()) return '';
  const stored = localStorage.getItem(API_KEY);
  return normalizeApiBase(stored || DEFAULT_NATIVE_API);
}

export function setApiBase(base: string): string {
  const normalized = normalizeApiBase(base);
  localStorage.setItem(API_KEY, normalized || DEFAULT_NATIVE_API);
  return normalized || DEFAULT_NATIVE_API;
}

export function isDesktopViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function isStandalonePwa(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true)
  );
}
