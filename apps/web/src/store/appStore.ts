import { create } from 'zustand';
import type { AppSettings, Member, ServerConfig, SessionUser } from '../core/types';
import type { Skin } from '../core/platform';
import { newId } from '../core/id';

export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'error';

export interface ToastItem {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'error' | 'warn';
  actionLabel?: string;
  onAction?: () => void;
}

export interface SyncInfo {
  status: SyncStatus;
  message: string;
  pendingOps: number;
  conflicts: number;
  lastSyncedAt: number | null;
}

export interface AiSeed {
  preset?: 'overview' | 'save' | 'where' | 'anomaly' | 'budget' | 'settle' | 'forecast';
  nonce?: number;
}

export interface UiState {
  quickOpen: boolean;
  quickEditId: string | null;
  quickSource: 'manual' | 'shortcut' | 'ocr';
  quickOcrRequest: number;
  detailTxnId: string | null;
  searchOpen: boolean;
  aiOpen: boolean;
  aiSeed: AiSeed | null;
  sidebarOpen: boolean;
  homeScope: string;
  homeMonth: string | null;
  statsScope: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  openQuickOnLaunch: true,
  hapticOnSave: true,
  closeToTray: false,
  globalShortcutEnabled: true,
  includeNotesInAi: false,
};

const SETTINGS_KEY = 'bill.settings.v1';

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function persistSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* ignore quota errors */
  }
}

const emptySync: SyncInfo = { status: 'synced', message: '', pendingOps: 0, conflicts: 0, lastSyncedAt: null };

const emptyUi: UiState = {
  quickOpen: false,
  quickEditId: null,
  quickSource: 'manual',
  quickOcrRequest: 0,
  detailTxnId: null,
  searchOpen: false,
  aiOpen: false,
  aiSeed: null,
  sidebarOpen: false,
  homeScope: 'total',
  homeMonth: null,
  statsScope: 'total',
};

interface AppState {
  ready: boolean;
  bootError: string | null;
  mode: 'demo' | 'live' | null;
  skin: Skin;
  isDesktop: boolean;
  today: string;
  user: SessionUser | null;
  groupId: string;
  members: Member[];
  settings: AppSettings;
  sync: SyncInfo;
  online: boolean;
  aiEnabled: boolean;
  ocrEnabled: boolean;
  authExpired: boolean;
  toasts: ToastItem[];
  ui: UiState;

  setReady: (ready: boolean) => void;
  setBootError: (err: string | null) => void;
  setShell: (patch: Partial<Pick<AppState, 'mode' | 'skin' | 'isDesktop' | 'today' | 'online'>>) => void;
  setSession: (patch: { user: SessionUser; groupId: string; members?: Member[]; mode?: 'demo' | 'live' }) => void;
  clearSession: () => void;
  setMembers: (members: Member[]) => void;
  setCaps: (patch: Partial<Pick<AppState, 'aiEnabled' | 'ocrEnabled'>>) => void;
  applyServerConfig: (config: ServerConfig) => void;
  setOnline: (online: boolean) => void;
  syncSet: (patch: Partial<SyncInfo>) => void;
  setAuthExpired: (expired: boolean) => void;
  patchSettings: (patch: Partial<AppSettings>) => void;
  pushToast: (text: string, tone?: ToastItem['tone'], action?: { label: string; onAction: () => void }, ttlMs?: number) => void;
  dismissToast: (id: string) => void;

  openQuick: (opts?: { editId?: string | null; source?: UiState['quickSource']; ocr?: boolean }) => void;
  closeQuick: () => void;
  setDetail: (id: string | null) => void;
  setSearchOpen: (open: boolean) => void;
  setAiOpen: (open: boolean, seed?: AiSeed | null) => void;
  setSidebarOpen: (open: boolean) => void;
  setHomeScope: (scope: string) => void;
  setHomeMonth: (month: string | null) => void;
  setStatsScope: (scope: string) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  ready: false,
  bootError: null,
  mode: null,
  skin: 'web',
  isDesktop: false,
  today: '',
  user: null,
  groupId: '',
  members: [],
  settings: loadSettings(),
  sync: { ...emptySync },
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  aiEnabled: false,
  ocrEnabled: false,
  authExpired: false,
  toasts: [],
  ui: { ...emptyUi },

  setReady: (ready) => set({ ready }),
  setBootError: (bootError) => set({ bootError }),
  setShell: (patch) => set(patch),
  setSession: ({ user, groupId, members, mode }) =>
    set((s) => ({
      user,
      groupId,
      members: members ?? s.members,
      mode: mode ?? s.mode,
      authExpired: false,
    })),
  clearSession: () =>
    set({
      user: null,
      groupId: '',
      members: [],
      sync: { ...emptySync },
      aiEnabled: false,
      ocrEnabled: false,
      authExpired: false,
      ui: { ...emptyUi },
    }),
  setMembers: (members) => set({ members }),
  setCaps: (patch) => set(patch),
  applyServerConfig: (config) => set({ aiEnabled: config.ai_enabled, ocrEnabled: config.ocr_enabled }),
  setOnline: (online) => set({ online }),
  syncSet: (patch) => set((s) => ({ sync: { ...s.sync, ...patch } })),
  setAuthExpired: (authExpired) => set({ authExpired }),
  patchSettings: (patch) => {
    const next = { ...get().settings, ...patch };
    persistSettings(next);
    set({ settings: next });
  },
  pushToast: (text, tone = 'info', action, ttlMs) => {
    const id = newId();
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, tone, actionLabel: action?.label, onAction: action?.onAction }] }));
    const ttl = ttlMs ?? (tone === 'error' ? 6500 : 3200);
    window.setTimeout(() => {
      get().dismissToast(id);
    }, ttl);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  openQuick: (opts) =>
    set((s) => ({
      ui: {
        ...s.ui,
        quickOpen: true,
        quickEditId: opts?.editId ?? null,
        quickSource: opts?.source ?? 'manual',
        quickOcrRequest: opts?.ocr ? s.ui.quickOcrRequest + 1 : s.ui.quickOcrRequest,
      },
    })),
  closeQuick: () =>
    set((s) => ({
      ui: { ...s.ui, quickOpen: false, quickEditId: null, quickSource: 'manual' },
    })),
  setDetail: (detailTxnId) => set((s) => ({ ui: { ...s.ui, detailTxnId } })),
  setSearchOpen: (searchOpen) => set((s) => ({ ui: { ...s.ui, searchOpen } })),
  setAiOpen: (aiOpen, seed) =>
    set((s) => ({
      ui: {
        ...s.ui,
        aiOpen,
        aiSeed: aiOpen ? { preset: seed?.preset, nonce: seed?.nonce ?? Date.now() } : null,
      },
    })),
  setSidebarOpen: (sidebarOpen) => set((s) => ({ ui: { ...s.ui, sidebarOpen } })),
  setHomeScope: (homeScope) => set((s) => ({ ui: { ...s.ui, homeScope, homeMonth: null } })),
  setHomeMonth: (homeMonth) => set((s) => ({ ui: { ...s.ui, homeMonth } })),
  setStatsScope: (statsScope) => set((s) => ({ ui: { ...s.ui, statsScope } })),
}));
