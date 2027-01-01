import { newId } from '../core/id';
import { getAppContext, isDemoMode } from '../core/session';
import type { OutboxOp, TableName } from '../core/types';
import { getDb, tableFor } from './db';

/** Client-controlled fields per table. group_id, rev and seq are never trusted from clients. */
const DATA_FIELDS: Record<TableName, string[]> = {
  txns: ['id', 'ledger_id', 'kind', 'amount_cents', 'category_id', 'note', 'occurred_at', 'day', 'source', 'split', 'deleted'],
  categories: ['id', 'kind', 'name', 'icon', 'sort', 'is_split', 'archived', 'deleted'],
  ledgers: ['id', 'owner_id', 'name', 'avatar', 'deleted'],
  groups: ['id', 'name', 'avatar', 'deleted'],
};

export function pickData(table: TableName, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of DATA_FIELDS[table]) {
    const value = row[key];
    out[key] = value === undefined ? null : value;
  }
  if (table === 'txns') {
    // notes are always strings, never null
    out.note = typeof out.note === 'string' ? out.note : '';
    out.split = out.split ?? null;
  }
  if (table !== 'txns' && table !== 'categories' && table !== 'ledgers' && table !== 'groups') {
    throw new Error(`不支持的同步表：${table}`);
  }
  return out;
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === 'object' || typeof b === 'object') {
    return stableStringify(a) === stableStringify(b);
  }
  return false;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

export function dataEquals(table: TableName, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const da = pickData(table, a);
  const db = pickData(table, b);
  return DATA_FIELDS[table].every((key) => valuesEqual(da[key], db[key]));
}

export function dataOf(table: TableName, row: Record<string, unknown>): Record<string, unknown> {
  return pickData(table, row);
}

export interface UpsertOptions {
  batch_id?: string;
  /** For tests only */
  now?: number;
}

/**
 * Queue a local change while immediately updating the local table.
 *
 * Consecutive offline edits to the same row are merged into one outbox op. The
 * op keeps the original `base_rev` and the original `before` snapshot, which is
 * what allows three-way field-level merging on conflict.
 */
export async function upsertRow<T extends Record<string, unknown>>(
  table: TableName,
  row: T,
  opts: UpsertOptions = {},
): Promise<T & { rev: number; seq: number }> {
  const ctx = getAppContext();
  const db = getDb();
  const tbl = tableFor<Record<string, unknown>>(db, table);
  const id = String(row.id);
  const existing = (await tbl.get(id)) as Record<string, unknown> | undefined;
  const time = opts.now ?? Date.now();

  // Demo mode: everything stays local, no outbox, no network.
  if (isDemoMode()) {
    const local = {
      ...row,
      rev: (Number(existing?.rev) || 0) + 1,
      seq: Number(existing?.seq) || 0,
    };
    await tbl.put(local);
    return local as T & { rev: number; seq: number };
  }

  const target = `${table}:${id}`;
  const data = pickData(table, row);
  const newLocal = {
    ...row,
    rev: Number(existing?.rev) || 0,
    seq: Number(existing?.seq) || 0,
  };

  if (existing && dataEquals(table, existing, row)) {
    // Nothing actually changed: no outbox op.
    return existing as T & { rev: number; seq: number };
  }

  const pending = await db.outbox.where('target').equals(target).toArray();
  const mergeable = pending.find((o) => o.mergeable && !o.inflight);

  if (mergeable) {
    // Content returned to the original server state → drop the pending op.
    if (mergeable.before && dataEquals(table, mergeable.before, row) && Number(existing?.rev) === mergeable.base_rev) {
      await db.outbox.delete(mergeable.order!);
      await tbl.put(newLocal);
      return newLocal as T & { rev: number; seq: number };
    }
    await db.outbox.update(mergeable.order!, {
      data,
      updated_at: time,
      batch_id: opts.batch_id ?? mergeable.batch_id,
    });
  } else {
    const op: Omit<OutboxOp, 'order'> = {
      op_id: newId(),
      table,
      action: 'upsert',
      target,
      base_rev: Number(existing?.rev) || 0,
      data,
      before: existing ? pickData(table, existing) : null,
      created_at: time,
      updated_at: time,
      attempts: 0,
      mergeable: true,
      batch_id: opts.batch_id,
    };
    await db.outbox.add(op as OutboxOp);
  }

  await tbl.put(newLocal);
  return newLocal as T & { rev: number; seq: number };
}
