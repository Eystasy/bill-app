import Dexie, { type Table } from 'dexie';
import type {
  Category,
  Conflict,
  GroupRow,
  Ledger,
  Member,
  MerchantRule,
  OutboxOp,
  Txn,
} from '../core/types';

export interface MetaRow {
  key: string;
  value: unknown;
}

/**
 * Local database. Same tables for all three platforms (IndexedDB via Dexie).
 * The transaction/outbox design is described in sync/engine.ts.
 */
export class BillDB extends Dexie {
  groups!: Table<GroupRow, string>;
  ledgers!: Table<Ledger, string>;
  categories!: Table<Category, string>;
  txns!: Table<Txn, string>;
  outbox!: Table<OutboxOp, number>;
  meta!: Table<MetaRow, string>;
  merchantRules!: Table<MerchantRule, string>;
  conflicts!: Table<Conflict, number>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      groups: 'id, rev',
      ledgers: 'id, owner_id, group_id, rev, seq',
      categories: 'id, kind, sort, group_id, rev, seq',
      txns: 'id, ledger_id, day, category_id, kind, occurred_at, rev, seq, [ledger_id+day]',
      outbox: '++order, &op_id, target, table, batch_id, created_at',
      meta: 'key',
      merchantRules: 'merchant, updated_at',
      conflicts: '++id, target, op_id',
    });
  }
}

let current: BillDB | null = null;

export function newBillDb(name: string): BillDB {
  return new BillDB(name);
}

export function getDb(): BillDB {
  if (!current) throw new Error('本地数据库尚未打开');
  return current;
}

export function hasDb(): boolean {
  return current !== null;
}

export async function openDatabase(name: string): Promise<BillDB> {
  if (current) {
    current.close();
    current = null;
  }
  const db = new BillDB(name);
  await db.open();
  current = db;
  return db;
}

export function closeDatabase(): void {
  if (current) {
    current.close();
    current = null;
  }
}

/** Test helper: use a pre-constructed database as the active one. */
export function useDatabaseForTests(db: BillDB | null): void {
  current = db;
}

function asTable<T>(db: BillDB, name: string): Table<T, string> {
  return db.table(name) as Table<T, string>;
}

export function tableFor<T = Record<string, unknown>>(db: BillDB, name: string): Table<T, string> {
  return asTable<T>(db, name);
}

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const row = await getDb().meta.get(key);
  return row === undefined ? fallback : (row.value as T);
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await getDb().meta.put({ key, value });
}

export async function getMetaFromDb<T>(db: BillDB, key: string, fallback: T): Promise<T> {
  const row = await db.meta.get(key);
  return row === undefined ? fallback : (row.value as T);
}

export async function getMembers(): Promise<Member[]> {
  return getMeta<Member[]>('members', []);
}

export async function setMembers(members: Member[]): Promise<void> {
  await setMeta('members', members);
}

export async function pendingCount(): Promise<number> {
  return getDb().outbox.count();
}

export async function conflictCount(): Promise<number> {
  return getDb().conflicts.count();
}

/** SHA-256 over sorted `id:rev` lines; must match server sync/checksum. */
export async function localChecksum(db: BillDB = getDb()): Promise<string> {
  const [groups, ledgers, categories, txns] = await Promise.all([
    db.groups.toArray(),
    db.ledgers.toArray(),
    db.categories.toArray(),
    db.txns.toArray(),
  ]);
  const rows: { id: string; rev: number }[] = [];
  for (const g of groups) rows.push({ id: g.id, rev: g.rev });
  for (const l of ledgers) rows.push({ id: l.id, rev: l.rev });
  for (const c of categories) rows.push({ id: c.id, rev: c.rev });
  for (const t of txns) rows.push({ id: t.id, rev: t.rev });
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const text = rows.map((r) => `${r.id}:${r.rev}`).join('\n');
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
