import { useLiveQuery } from 'dexie-react-hooks';
import { useAppStore } from '../store/appStore';
import { getDb, hasDb } from '../db/db';
import type { Category, GroupRow, Ledger, Txn } from '../core/types';
import { getAppContext } from '../core/session';

/** Changes whenever the active IndexedDB database changes (demo ↔ user). */
export function useDbKey(): string {
  return useAppStore((s) => (s.mode === 'demo' ? 'demo' : `live:${s.user?.id ?? 'none'}`));
}

export function useTxns(): Txn[] {
  const key = useDbKey();
  return (
    useLiveQuery(async () => {
      if (!hasDb()) return [] as Txn[];
      return getDb().txns.toArray();
    }, [key]) ?? []
  );
}

export function useCategories(): Category[] {
  const key = useDbKey();
  return (
    useLiveQuery(async () => {
      if (!hasDb()) return [] as Category[];
      return getDb().categories.toArray();
    }, [key]) ?? []
  );
}

export function useLedgers(): Ledger[] {
  const key = useDbKey();
  return (
    useLiveQuery(async () => {
      if (!hasDb()) return [] as Ledger[];
      return getDb().ledgers.toArray();
    }, [key]) ?? []
  );
}

export function useGroup(): GroupRow | undefined {
  const key = useDbKey();
  const groupId = useAppStore((s) => s.groupId);
  return useLiveQuery(async () => {
    if (!hasDb() || !groupId) return undefined;
    return getDb().groups.get(groupId);
  }, [key, groupId]);
}

export function activeLedgers(ledgers: Ledger[]): Ledger[] {
  return ledgers.filter((l) => !l.deleted).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export function activeCategories(categories: Category[]): Category[] {
  return categories.filter((c) => !c.deleted).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'zh-CN'));
}

export function categoryLookup(categories: Category[]): Map<string, Category> {
  const map = new Map<string, Category>();
  for (const c of categories) map.set(c.id, c);
  return map;
}

export function categoryLabel(categories: Category[], id: string): string {
  const c = categories.find((x) => x.id === id);
  if (!c) return '未分类';
  return c.deleted ? `${c.name}（已停用）` : c.name;
}

/** Resolve a scope key ('total' or ledger id) into the ledger ids it covers (null = all). */
export function scopeLedgerIds(scope: string, ledgers: Ledger[]): string[] | null {
  if (scope === 'total') return null;
  const exists = ledgers.some((l) => l.id === scope && !l.deleted);
  return exists ? [scope] : [];
}

export function memberName(members: { id: string; display_name: string; username?: string }[], id: string): string {
  const m = members.find((x) => x.id === id);
  if (m) return m.display_name || m.username || '成员';
  return id === getAppContext().userId ? '我' : '未知成员';
}
