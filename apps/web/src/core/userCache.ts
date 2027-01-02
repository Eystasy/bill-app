import type { SessionUser } from './types';

// 只缓存用户资料（不含密码、令牌）。长期有效，仅在退出登录时清除。
const KEY = 'bill.cachedUser';

export function loadCachedUser(): SessionUser | null {
  try {
    const raw = localStorage.getItem(KEY);
    const user = raw ? (JSON.parse(raw) as SessionUser) : null;
    return user && user.id && user.group_id ? user : null;
  } catch {
    return null;
  }
}

export function saveCachedUser(user: SessionUser): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(user));
  } catch {
    /* ignore */
  }
}

export function clearCachedUser(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
