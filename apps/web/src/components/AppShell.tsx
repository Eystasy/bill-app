import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ChartColumn,
  Ellipsis,
  Hourglass,
  Plus,
  ReceiptText,
  RefreshCw,
  Settings as SettingsIcon,
  Trash,
  Wallet,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { App as CapApp } from '@capacitor/app';
import { listen } from '@tauri-apps/api/event';
import { useAppStore } from '../store/appStore';
import { getDb, hasDb } from '../db/db';
import { useDbKey, useGroup } from '../hooks/useCore';
import { isDemoMode } from '../core/session';
import { runtimePlatform } from '../core/platform';
import { signOut } from '../boot';
import { scheduleSync } from '../sync/engine';
import { Avatar, Spinner } from './Icon';
import { ToastHost } from './Ui';
import { ConflictDialog } from './ConflictDialog';
import { SearchOverlay } from './SearchOverlay';
import { QuickAdd } from './QuickAdd';

function fmtClock(ts: number | null): string {
  if (!ts) return '尚未同步';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function SyncBadge({ onOpenConflicts }: { onOpenConflicts: () => void }) {
  const sync = useAppStore((s) => s.sync);
  const online = useAppStore((s) => s.online);
  const authExpired = useAppStore((s) => s.authExpired);
  const skin = useAppStore((s) => s.skin);
  const pushToast = useAppStore((s) => s.pushToast);
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState<{ order?: number; target: string; error: string }[]>([]);
  const key = useDbKey();
  const ref = useRef<HTMLDivElement>(null);

  const demo = isDemoMode();
  const dot = demo ? 'synced' : !online ? 'offline' : sync.conflicts > 0 || authExpired ? 'error' : sync.status;
  const label = demo
    ? '演示模式 · 仅本机'
    : !online
      ? '离线 · 本机已保存'
      : authExpired
        ? '登录已过期'
        : sync.conflicts > 0
          ? `${sync.conflicts} 处冲突`
          : sync.status === 'syncing'
            ? '同步中…'
            : sync.status === 'error'
              ? '需处理'
              : '已同步';

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  useEffect(() => {
    if (!open || demo) return;
    void (async () => {
      if (!hasDb()) return;
      try {
        const rows = await getDb()
          .outbox.filter((o) => !!o.last_error && o.last_error !== 'CONFLICT')
          .toArray();
        setBlocked(rows.map((r) => ({ order: r.order, target: r.target, error: r.last_error || '被服务器拒绝' })));
      } catch {
        setBlocked([]);
      }
    })();
  }, [open, demo, key, sync.pendingOps, sync.conflicts, sync.status]);

  const retryBlocked = async () => {
    if (!hasDb()) return;
    const db = getDb();
    await db.outbox
      .filter((o) => !!o.last_error && o.last_error !== 'CONFLICT')
      .modify({ last_error: undefined, mergeable: true, inflight: false });
    const pending = await db.outbox.count();
    useAppStore.getState().syncSet({ pendingOps: pending, status: 'syncing', message: '' });
    scheduleSync(60);
    pushToast('已重新提交未上传的修改', 'info');
    setOpen(false);
  };

  return (
    <div className={`sync-badge-wrap ${skin === 'windows' ? 'is-win' : ''}`} ref={ref}>
      <button
        type="button"
        className={`sync-badge dot-${dot}`}
        aria-label={`同步状态：${label}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="sync-dot" />
        {!open && <span className="sync-badge-text">{label}</span>}
      </button>
      {open && (
        <div className="sync-pop" role="dialog" aria-label="同步状态">
          <div className="sync-pop-head">
            <span className={`sync-dot dot-${dot}`} />
            <strong>{label}</strong>
            <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setOpen(false)}>
              <X size={16} />
            </button>
          </div>
          {demo ? (
            <p className="sync-pop-note">
              当前为演示数据，所有修改只保存在这台设备上，不会上传。登录正式账号后可体验多端同步。
            </p>
          ) : (
            <>
              <dl className="sync-pop-grid">
                <div>
                  <dt>待上传</dt>
                  <dd>{sync.pendingOps} 项</dd>
                </div>
                <div>
                  <dt>待处理冲突</dt>
                  <dd>{sync.conflicts} 项</dd>
                </div>
                <div>
                  <dt>上次同步</dt>
                  <dd>{sync.status === 'syncing' ? '进行中…' : fmtClock(sync.lastSyncedAt)}</dd>
                </div>
              </dl>
              {sync.message && <p className="sync-pop-msg">{sync.message}</p>}
              {blocked.length > 0 && (
                <div className="sync-pop-blocked">
                  <div className="sync-pop-blocked-title">有 {blocked.length} 项修改被服务器拒绝</div>
                  <ul>
                    {blocked.slice(0, 4).map((b) => (
                      <li key={b.order ?? b.target}>
                        {b.error}
                        <span>（{b.target}）</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="sync-pop-actions">
                {sync.conflicts > 0 && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setOpen(false);
                      onOpenConflicts();
                    }}
                  >
                    查看冲突
                  </button>
                )}
                {blocked.length > 0 && (
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => void retryBlocked()}>
                    重试未上传的修改
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    scheduleSync(10);
                  }}
                >
                  <RefreshCw size={14} /> 立即同步
                </button>
              </div>
              <p className="sync-pop-note">绿色=已同步 · 黄色=同步中 · 灰色=离线已保存 · 红色=需处理。同步失败不会阻止记账。</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const NAV_MAIN = [
  { to: '/', label: '账单', icon: ReceiptText, end: true },
  { to: '/ledgers', label: '账本', icon: Wallet, end: false },
  { to: '/stats', label: '统计', icon: ChartColumn, end: false },
];

const NAV_TOOLS = [
  { to: '/trash', label: '回收站', icon: Trash },
  { to: '/shortcuts', label: '快捷指令', icon: Zap },
  { to: '/settings', label: '设置', icon: SettingsIcon },
];

export function AppShell() {
  const skin = useAppStore((s) => s.skin);
  const user = useAppStore((s) => s.user);
  const group = useGroup();
  const ui = useAppStore((s) => s.ui);
  const quickOpen = useAppStore((s) => s.ui.quickOpen);
  const openQuick = useAppStore((s) => s.openQuick);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setOnline = useAppStore((s) => s.setOnline);
  const pushToast = useAppStore((s) => s.pushToast);
  const authExpired = useAppStore((s) => s.authExpired);
  const location = useLocation();
  const navigate = useNavigate();
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const key = useDbKey();
  const txnCount = useLiveQuery(async () => (hasDb() ? getDb().txns.count() : 0), [key]) ?? 0;
  const isHome = location.pathname === '/';

  // ---- PWA: service worker only caches the app shell; prompt on updates ----
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({ immediate: true });

  useEffect(() => {
    if (!offlineReady) return;
    if (runtimePlatform() === 'web') pushToast('离线缓存已就绪，断网也能打开应用', 'success');
    setOfflineReady(false);
  }, [offlineReady, pushToast, setOfflineReady]);

  useEffect(() => {
    if (!needRefresh) return;
    if (runtimePlatform() === 'web') {
      pushToast(
        '发现新版本',
        'info',
        { label: '刷新', onAction: () => void updateServiceWorker(true) },
        15_000,
      );
    }
    setNeedRefresh(false);
  }, [needRefresh, pushToast, setNeedRefresh, updateServiceWorker]);

  // ---- iOS URL scheme: billapp://add[?from=clipboard] (cold + warm start) ----
  useEffect(() => {
    if (runtimePlatform() !== 'ios-native') return;
    let disposed = false;
    const unsubs: Array<() => void> = [];
    const handleUrl = (url: string | undefined | null) => {
      if (!url) return;
      if (url.startsWith('billapp://add')) {
        const clipboard = url.includes('from=clipboard');
        openQuick({ source: 'shortcut', ocr: clipboard });
      }
    };
    void CapApp.addListener('appUrlOpen', ({ url }) => handleUrl(url)).then((h) => {
      if (disposed) void h.remove();
      else unsubs.push(() => void h.remove());
    });
    void CapApp.getLaunchUrl().then((res) => handleUrl(res?.url));
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) scheduleSync(60);
    }).then((h) => {
      if (disposed) void h.remove();
      else unsubs.push(() => void h.remove());
    });
    return () => {
      disposed = true;
      for (const u of unsubs) u();
    };
  }, [openQuick]);

  // ---- Tauri: tray / global shortcut events ----
  useEffect(() => {
    if (runtimePlatform() !== 'tauri') return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<string>('tray://quick-add', () => openQuick({ source: 'shortcut' })).then((u) => {
      if (disposed) u();
      else unlisten = u;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openQuick]);

  // ---- Online / offline (also drives the badge; sync engine handles its own) ----
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [setOnline]);

  // ---- Keyboard shortcuts: N 记账, / 搜索, Windows 下 Ctrl+F 搜索 ----
  const openQuickRef = useRef(openQuick);
  openQuickRef.current = openQuick;
  const setSearchRef = useRef(setSearchOpen);
  setSearchRef.current = setSearchOpen;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      const state = useAppStore.getState();
      if (e.key === 'Escape') {
        if (state.ui.searchOpen) {
          e.preventDefault();
          setSearchRef.current(false);
        }
        return;
      }
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod || e.altKey) {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' && state.skin === 'windows') {
          e.preventDefault();
          setSearchRef.current(true);
        }
        return;
      }
      if (e.key === 'n' || e.key === 'N') {
        if (state.ui.quickOpen || state.ui.searchOpen || state.ui.aiOpen) return;
        e.preventDefault();
        openQuickRef.current();
      } else if (e.key === '/') {
        e.preventDefault();
        setSearchRef.current(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const closeDrawer = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  const doSignOut = async (keepCache = false) => {
    await signOut({ keepCache });
    navigate('/login', { replace: true });
  };

  return (
    <div className="app-shell" data-skin={skin}>
      {ui.sidebarOpen && <div className="drawer-backdrop" onClick={closeDrawer} />}
      <aside className={`sidebar ${ui.sidebarOpen ? 'is-open' : ''}`} aria-label="主导航">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ¥
          </span>
          <div className="brand-text">
            <strong>好记账</strong>
            <span>三端同步 · 离线可用</span>
          </div>
        </div>
        <button type="button" className="sidebar-add" onClick={() => { closeDrawer(); openQuick(); }}>
          <span className="sidebar-add-plus">
            <Plus size={20} strokeWidth={2.6} />
          </span>
          <span className="sidebar-add-label">记一笔</span>
          <kbd>N</kbd>
        </button>
        <nav className="sidebar-nav">
          {NAV_MAIN.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `side-link ${isActive ? 'is-active' : ''}`} onClick={closeDrawer}>
              <item.icon size={19} strokeWidth={1.9} />
              <span>{item.label}</span>
            </NavLink>
          ))}
          <div className="side-divider" />
          {NAV_TOOLS.map((item) => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => `side-link ${isActive ? 'is-active' : ''}`} onClick={closeDrawer}>
              <item.icon size={19} strokeWidth={1.9} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <SyncBadge onOpenConflicts={() => setConflictsOpen(true)} />
          <div className="side-user">
            <Avatar value={user?.avatar ?? null} size={36} fallback={(user?.display_name || user?.username || '我').slice(0, 1)} />
            <div className="side-user-text">
              <strong>{user?.display_name || user?.username}</strong>
              <span>{group?.name ?? user?.group_name ?? '我的家'}</span>
            </div>
            <button type="button" className="icon-btn" aria-label="退出登录" title="退出登录" onClick={() => void doSignOut()}>
              <Ellipsis size={18} />
            </button>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="mobile-topbar">
          <button type="button" className="topbar-menu" aria-label="打开菜单" onClick={() => setSidebarOpen(true)}>
            <Avatar value={group?.avatar ?? user?.avatar ?? null} size={34} fallback="🏡" />
          </button>
          <div className="topbar-title">好记账</div>
          <SyncBadge onOpenConflicts={() => setConflictsOpen(true)} />
        </header>
        {authExpired && (
          <div className="expired-banner" role="alert">
            <span>登录已过期，本机账单仍可查看和记账。重新登录后会自动继续同步。</span>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void doSignOut(true)}>
              重新登录
            </button>
          </div>
        )}
        <Outlet />
      </div>

      <nav className="tabbar" aria-label="底部导航">
        {NAV_MAIN.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `tab-item ${isActive ? 'is-active' : ''}`}>
            <item.icon size={23} strokeWidth={1.8} />
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>

      {isHome && (
        <div className={`fab-wrap ${txnCount === 0 ? 'is-empty' : ''}`}>
          {txnCount === 0 && <div className="fab-bubble">点这里记一笔</div>}
          <button type="button" className={`fab ${txnCount === 0 ? 'is-breathing' : ''}`} aria-label="记一笔" onClick={() => openQuick()}>
            <Plus size={30} strokeWidth={2.6} />
          </button>
        </div>
      )}

      {quickOpen && <QuickAdd />}
      <ConflictDialog open={conflictsOpen} onClose={() => setConflictsOpen(false)} />
      <SearchOverlay open={ui.searchOpen} onClose={() => setSearchOpen(false)} />
      <ToastHost />
    </div>
  );
}

export function useLogout() {
  return async () => {
    await signOut();
  };
}

export { Hourglass, WifiOff };
