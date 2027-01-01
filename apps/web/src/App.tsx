import { useEffect, useRef } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { bootApp, watchViewport } from './boot';
import { initInstallPrompt } from './features/native';
import { useAppStore } from './store/appStore';
import { AppShell } from './components/AppShell';
import { QuickAdd } from './components/QuickAdd';
import { Home } from './pages/Home';
import { Stats } from './pages/Stats';
import { Ledgers } from './pages/Ledgers';
import { Settings } from './pages/Settings';
import { TrashPage } from './pages/Trash';
import { Shortcuts } from './pages/Shortcuts';
import { Login } from './pages/Login';
import { Join } from './pages/Join';

function Splash() {
  return (
    <div className="splash" role="status" aria-live="polite">
      <span className="brand-mark splash-mark">¥</span>
      <strong>拾光记账</strong>
      <span className="splash-sub">正在打开账本…</span>
      <span className="splash-bar">
        <i />
      </span>
    </div>
  );
}

/** Standalone /quick page (deep link, screenshots, URL scheme fallback). */
function QuickPage() {
  return (
    <div className="quick-page-wrap">
      <QuickAdd mode="page" />
    </div>
  );
}

function LiveGate() {
  const ready = useAppStore((s) => s.ready);
  const user = useAppStore((s) => s.user);
  const mode = useAppStore((s) => s.mode);
  const skin = useAppStore((s) => s.skin);
  const location = useLocation();
  const autoOpened = useRef(false);
  const openQuick = useAppStore((s) => s.openQuick);
  const openQuickOnLaunch = useAppStore((s) => s.settings.openQuickOnLaunch);
  const homeScope = useAppStore((s) => s.ui.homeScope);

  // Cold start → open the quick-add panel once (skipped in demo so /?demo=1 shows the ledger list).
  useEffect(() => {
    if (!ready || !user || mode !== 'live' || autoOpened.current) return;
    if (location.pathname !== '/' || homeScope !== 'total') return;
    autoOpened.current = true;
    if (openQuickOnLaunch) {
      const t = window.setTimeout(() => openQuick(), 60);
      return () => window.clearTimeout(t);
    }
  }, [ready, user, mode, location.pathname, homeScope, openQuickOnLaunch, openQuick]);

  if (!ready) return <Splash />;

  const isAuthPath = location.pathname === '/login' || location.pathname === '/join';

  if (!user || !mode) {
    if (isAuthPath) {
      return (
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/join" element={<Join />} />
        </Routes>
      );
    }
    const code = new URLSearchParams(location.search).get('code');
    const target = code ? `/join?code=${encodeURIComponent(code)}` : '/login';
    return <Navigate to={target} replace />;
  }

  if (isAuthPath) return <Navigate to="/" replace />;

  return (
    <div className="app-root" data-skin={skin}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<Home />} />
          <Route path="/quick" element={<QuickPage />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="/ledgers" element={<Ledgers />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/trash" element={<TrashPage />} />
          <Route path="/shortcuts" element={<Shortcuts />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </div>
  );
}

export function App() {
  useEffect(() => {
    watchViewport();
    const disposeInstall = initInstallPrompt();
    void bootApp();
    return () => disposeInstall();
  }, []);

  return (
    <BrowserRouter>
      <LiveGate />
    </BrowserRouter>
  );
}

export default App;
