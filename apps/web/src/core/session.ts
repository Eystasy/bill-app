import { DEMO_TODAY, type Skin } from './platform';
import { localDay } from './date';

export { isNativeClient, runtimePlatform, getApiBase, detectSkin, detectDemo } from './platform';

export interface AppContext {
  mode: 'demo' | 'live';
  dbName: string;
  userId: string;
  groupId: string;
  skin: Skin;
}

let ctx: AppContext | null = null;

export function setAppContext(next: AppContext | null): void {
  ctx = next;
}

export function getAppContext(): AppContext {
  if (!ctx) throw new Error('应用尚未初始化');
  return ctx;
}

export function hasAppContext(): boolean {
  return ctx !== null;
}

export function isDemoMode(): boolean {
  return ctx?.mode === 'demo';
}

/** Demo data is anchored to a fixed day so screenshots and comparisons are stable. */
export function currentToday(): string {
  return ctx?.mode === 'demo' ? DEMO_TODAY : localDay();
}

export function demoDbName(): string {
  return 'bill-app-demo';
}

export function liveDbName(userId: string): string {
  return `bill-app-${userId}`;
}
