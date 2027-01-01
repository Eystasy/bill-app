import {
  ApiError,
  fetchConfig,
  fetchMe,
  fetchMembers,
  login as apiLogin,
  logout as apiLogout,
  setAuthLostHandler,
  acceptInvite as apiAcceptInvite,
  type InviteInput,
} from './core/api';
import { localDay } from './core/date';
import {
  DEFAULT_NATIVE_API,
  detectDemo,
  detectSkin,
  exitDemoFlag,
  getApiBase,
  isDesktopViewport,
  isNativeClient,
  setApiBase,
  type Skin,
} from './core/platform';
import {
  currentToday,
  demoDbName,
  liveDbName,
  setAppContext,
} from './core/session';
import type { Member, SessionUser } from './core/types';
import { closeDatabase, getMeta, openDatabase, setMeta } from './db/db';
import {
  DEMO_GROUP_ID,
  DEMO_ME,
  DEMO_MEMBERS,
  seedDemoData,
} from './db/seed';
import { useAppStore } from './store/appStore';
import { startSyncEngine, stopSyncEngine } from './sync/engine';

export const APP_VERSION = '1.0.10';

function applySkinDom(skin: Skin): void {
  const root = document.documentElement;
  root.dataset.skin = skin;
  root.dataset.platform = skin === 'windows' ? 'win' : skin;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && skin === 'web') meta.setAttribute('content', '#f7f4f2');
}

function watchViewport(): void {
  const mq = window.matchMedia('(min-width: 900px)');
  const apply = () => useAppStore.getState().setShell({ isDesktop: isDesktopViewport() });
  apply();
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', apply);
  else mq.addListener(apply);
}

function demoUser(): SessionUser {
  return {
    id: DEMO_ME.id,
    username: DEMO_ME.username,
    display_name: DEMO_ME.display_name,
    avatar: DEMO_ME.avatar,
    is_admin: 1,
    group_id: DEMO_GROUP_ID,
    group_name: '我们的小家',
    group_avatar: '🏡',
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** Open the local database and enter the offline demo workspace. */
export async function enterDemo(): Promise<void> {
  stopSyncEngine();
  const skin = detectSkin();
  applySkinDom(skin);
  const db = await openDatabase(demoDbName());
  await seedDemoData(db);
  setAppContext({ mode: 'demo', dbName: demoDbName(), userId: DEMO_ME.id, groupId: DEMO_GROUP_ID, skin });
  const s = useAppStore.getState();
  s.setShell({ mode: 'demo', skin, today: currentToday() });
  s.setSession({ user: demoUser(), groupId: DEMO_GROUP_ID, members: DEMO_MEMBERS, mode: 'demo' });
  s.setCaps({ aiEnabled: true, ocrEnabled: true });
  s.setBootError(null);
  s.setReady(true);
}

/** Open the local database for a signed-in user and start the sync engine. */
export async function enterLive(user: SessionUser): Promise<void> {
  stopSyncEngine();
  const skin = detectSkin();
  applySkinDom(skin);
  s_setLiveShell(skin);
  const db = await openDatabase(liveDbName(user.id));
  setAppContext({ mode: 'live', dbName: liveDbName(user.id), userId: user.id, groupId: user.group_id, skin: detectSkin() });
  const s = useAppStore.getState();
  s.setShell({ mode: 'live', today: localDay() });
  s.setSession({ user, groupId: user.group_id, mode: 'live' });
  s.setBootError(null);

  // Cached members make the UI immediately readable while offline.
  try {
    const cached = await getMeta<Member[]>('members', []);
    if (cached.length) s.setMembers(cached);
  } catch {
    /* ignore */
  }
  s.setReady(true);

  void (async () => {
    try {
      const members = await fetchMembers();
      if (useAppStore.getState().user?.id === user.id) {
        useAppStore.getState().setMembers(members);
        await setMeta('members', members).catch(() => undefined);
      }
    } catch {
      /* offline: keep cached members */
    }
    try {
      const config = await fetchConfig();
      if (useAppStore.getState().user?.id === user.id) useAppStore.getState().applyServerConfig(config);
    } catch {
      /* offline: AI/OCR stay hidden until the first successful sync */
    }
  })();

  void startSyncEngine();
  void db;
}

function s_setLiveShell(skin: Skin): void {
  const s = useAppStore.getState();
  s.setShell({ mode: 'live', skin, today: localDay() });
}

/** Decide between demo mode and a signed-in / signed-out live session. */
export async function bootApp(): Promise<void> {
  const s = useAppStore.getState();
  const skin = detectSkin();
  applySkinDom(skin);
  s.setShell({ skin, today: detectDemo() ? currentToday() : localDay() });
  s.setAuthExpired(false);
  setAuthLostHandler(() => {
    useAppStore.getState().setAuthExpired(true);
  });

  if (detectDemo()) {
    try {
      await enterDemo();
    } catch (err) {
      s.setBootError(err instanceof Error ? err.message : '演示数据初始化失败');
    }
    return;
  }

  try {
    const user = await fetchMe();
    await enterLive(user);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      s.clearSession();
      s.setShell({ mode: 'live', today: localDay(), skin });
      s.setReady(true);
      return;
    }
    // Network problems: show the login screen with a hint, keep the app usable.
    s.clearSession();
    s.setShell({ mode: 'live', today: localDay(), skin });
    s.setBootError(
      isNetworkErrorText(err)
        ? '暂时无法连接服务器，请检查网络后登录'
        : err instanceof Error
          ? err.message
          : '无法连接服务器',
    );
    s.setReady(true);
  }
}

function isNetworkErrorText(err: unknown): boolean {
  return err instanceof ApiError && (err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT');
}

export async function signIn(username: string, password: string): Promise<void> {
  const user = await apiLogin(username.trim(), password);
  useAppStore.getState().setBootError(null);
  await enterLive(user);
}

export async function signUpWithInvite(input: InviteInput): Promise<void> {
  const user = await apiAcceptInvite(input);
  useAppStore.getState().setBootError(null);
  await enterLive(user);
}

export async function signOut(): Promise<void> {
  stopSyncEngine();
  exitDemoFlag();
  const mode = useAppStore.getState().mode;
  if (mode === 'live') await apiLogout();
  setAppContext(null);
  closeDatabase();
  const s = useAppStore.getState();
  s.clearSession();
  s.setShell({ mode: 'live', today: localDay() });
  s.setReady(true);
}

export async function leaveDemo(): Promise<void> {
  stopSyncEngine();
  exitDemoFlag();
  closeDatabase();
  setAppContext(null);
  const s = useAppStore.getState();
  s.clearSession();
  s.setReady(true);
  window.location.href = '/';
}

export function nativeApiBase(): string {
  return getApiBase() || DEFAULT_NATIVE_API;
}

export function saveApiBase(base: string): string {
  return setApiBase(base);
}

export { isNativeClient, wait, watchViewport };
