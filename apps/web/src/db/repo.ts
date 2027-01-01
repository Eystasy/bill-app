import { moveMsToDay } from '../core/date';
import { newId } from '../core/id';
import { getAppContext, isDemoMode } from '../core/session';
import { splitCents, splitSum } from '../core/split';
import type { Category, Kind, Ledger, Member, MerchantRule, Txn } from '../core/types';
import { scheduleSync } from '../sync/engine';
import { getDb, tableFor } from './db';
import { upsertRow } from './outbox';

function now(): number {
  return Date.now();
}

function scheduleSoon(): void {
  if (!isDemoMode()) scheduleSync(300);
}

export function validateSplit(
  kind: Kind,
  amountCents: number,
  split: Record<string, number> | null | undefined,
): void {
  if (!split) return;
  if (kind !== 'expense') throw new Error('只有支出可以平摊');
  const ids = Object.keys(split);
  if (ids.length === 0) throw new Error('平摊至少需要一位参与人');
  for (const id of ids) {
    const v = split[id];
    if (!Number.isInteger(v) || v < 0) throw new Error('平摊份额必须是非负整数分');
  }
  if (splitSum(split) !== amountCents) throw new Error('平摊份额之和必须等于账单金额');
}

function assertAmount(cents: number): void {
  if (!Number.isInteger(cents) || cents <= 0) throw new Error('金额必须大于 0');
  if (cents > 999_999_999_99) throw new Error('金额过大');
}

export async function ownLedgers(): Promise<Ledger[]> {
  const { userId } = getAppContext();
  return getDb().ledgers.where('owner_id').equals(userId).filter((l) => !l.deleted).toArray();
}

export async function ownLedger(): Promise<Ledger | undefined> {
  const list = await ownLedgers();
  return list.sort((a, b) => a.name.localeCompare(b.name))[0];
}

async function assertOwnLedger(ledgerId: string): Promise<Ledger> {
  const { userId } = getAppContext();
  const ledger = await getDb().ledgers.get(ledgerId);
  if (!ledger || ledger.deleted) throw new Error('账本不存在');
  if (ledger.owner_id !== userId) throw new Error('只能在自己的账本中操作');
  return ledger;
}

export interface TxnInput {
  id?: string;
  ledger_id: string;
  kind: Kind;
  amount_cents: number;
  category_id: string;
  note?: string;
  day: string;
  occurred_at: number;
  source?: Txn['source'];
  split?: Record<string, number> | null;
}

export async function createTxn(input: TxnInput): Promise<Txn> {
  const ctx = getAppContext();
  assertAmount(input.amount_cents);
  await assertOwnLedger(input.ledger_id);
  const split = input.kind === 'expense' ? input.split ?? null : null;
  validateSplit(input.kind, input.amount_cents, split);
  const txn: Txn = {
    id: input.id ?? newId(),
    group_id: ctx.groupId,
    ledger_id: input.ledger_id,
    kind: input.kind,
    amount_cents: input.amount_cents,
    category_id: input.category_id,
    note: (input.note ?? '').trim().slice(0, 500),
    occurred_at: input.occurred_at,
    day: input.day,
    source: input.source ?? 'manual',
    split,
    rev: 0,
    seq: 0,
    deleted: 0,
  };
  const saved = await upsertRow('txns', txn as unknown as Record<string, unknown>);
  scheduleSoon();
  return saved as unknown as Txn;
}

export interface TxnPatch {
  kind?: Kind;
  amount_cents?: number;
  category_id?: string;
  note?: string;
  day?: string;
  occurred_at?: number;
  split?: Record<string, number> | null;
}

export async function updateTxn(id: string, patch: TxnPatch): Promise<Txn> {
  const db = getDb();
  const existing = await db.txns.get(id);
  if (!existing || existing.deleted) throw new Error('账单不存在或已删除');
  await assertOwnLedger(existing.ledger_id);
  const next: Txn = { ...existing };
  if (patch.kind !== undefined) next.kind = patch.kind;
  if (patch.amount_cents !== undefined) {
    assertAmount(patch.amount_cents);
    next.amount_cents = patch.amount_cents;
  }
  if (patch.category_id !== undefined) next.category_id = patch.category_id;
  if (patch.note !== undefined) next.note = patch.note.trim().slice(0, 500);
  if (patch.day !== undefined) next.day = patch.day;
  if (patch.occurred_at !== undefined) next.occurred_at = patch.occurred_at;
  else if (patch.day !== undefined && patch.day !== existing.day) {
    next.occurred_at = moveMsToDay(existing.occurred_at, patch.day);
  }

  // Split rules: editing amount re-splits among the original participants
  // unless the caller supplied an explicit new split. Income never splits.
  if (next.kind !== 'expense') {
    next.split = null;
  } else if (patch.split !== undefined) {
    next.split = patch.split;
  } else if (existing.split && patch.amount_cents !== undefined && patch.amount_cents !== existing.amount_cents) {
    next.split = splitCents(patch.amount_cents, Object.keys(existing.split));
  } else if (!existing.split) {
    next.split = null;
  }
  validateSplit(next.kind, next.amount_cents, next.split);

  const saved = await upsertRow('txns', next as unknown as Record<string, unknown>);
  scheduleSoon();
  return saved as unknown as Txn;
}

export async function deleteTxn(id: string): Promise<void> {
  const existing = await getDb().txns.get(id);
  if (!existing || existing.deleted) return;
  await assertOwnLedger(existing.ledger_id);
  await upsertRow('txns', { ...existing, deleted: 1, purge_at: null } as unknown as Record<string, unknown>);
  scheduleSoon();
}

export async function restoreTxn(id: string): Promise<void> {
  const existing = await getDb().txns.get(id);
  if (!existing) throw new Error('账单不存在');
  await assertOwnLedger(existing.ledger_id);
  if (existing.deleted !== 1) return;
  await upsertRow('txns', { ...existing, deleted: 0, purge_at: null } as unknown as Record<string, unknown>);
  scheduleSoon();
}

/** 彻底删除回收站中的账单（不可恢复）。他人账本和不在回收站的记录会被拒绝或跳过。 */
export async function purgeTxns(ids: string[]): Promise<void> {
  for (const id of ids) {
    const existing = await getDb().txns.get(id);
    if (!existing || existing.deleted !== 1) continue;
    await assertOwnLedger(existing.ledger_id);
    await upsertRow('txns', { ...existing, deleted: 2, note: '', split: null, purge_at: null } as unknown as Record<string, unknown>);
  }
  scheduleSoon();
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export interface CategoryInput {
  kind: Kind;
  name: string;
  icon: string;
}

export async function createCategory(input: CategoryInput): Promise<Category> {
  const ctx = getAppContext();
  const db = getDb();
  const name = input.name.trim();
  if (!name) throw new Error('请输入分类名称');
  if (name.length > 12) throw new Error('分类名称最多 12 个字');
  const all = await db.categories.where('kind').equals(input.kind).toArray();
  const sort = all.reduce((m, c) => Math.max(m, c.sort), -1) + 1;
  const cat: Category = {
    id: newId(),
    group_id: ctx.groupId,
    kind: input.kind,
    name,
    icon: input.icon || (input.kind === 'expense' ? 'other' : 'salary'),
    sort,
    is_split: 0,
    archived: 0,
    rev: 0,
    seq: 0,
    deleted: 0,
  };
  const saved = await upsertRow('categories', cat as unknown as Record<string, unknown>);
  scheduleSoon();
  return saved as unknown as Category;
}

export interface CategoryPatch {
  name?: string;
  icon?: string;
  is_split?: 0 | 1;
  sort?: number;
  archived?: 0 | 1;
}

export async function updateCategory(id: string, patch: CategoryPatch): Promise<Category> {
  const existing = await getDb().categories.get(id);
  if (!existing) throw new Error('分类不存在');
  const next: Category = { ...existing };
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new Error('分类名称不能为空');
    if (name.length > 12) throw new Error('分类名称最多 12 个字');
    next.name = name;
  }
  if (patch.icon !== undefined) next.icon = patch.icon;
  if (patch.is_split !== undefined) next.is_split = patch.is_split ? 1 : 0;
  if (patch.archived !== undefined) next.archived = patch.archived ? 1 : 0;
  if (patch.sort !== undefined) next.sort = patch.sort;
  next.deleted = 0;
  const saved = await upsertRow('categories', next as unknown as Record<string, unknown>);
  scheduleSoon();
  return saved as unknown as Category;
}

/** Move a category up/down in display order (swap sort values with neighbour). */
export async function moveCategory(id: string, delta: -1 | 1): Promise<void> {
  const db = getDb();
  const existing = await db.categories.get(id);
  if (!existing) return;
  const list = await db.categories
    .where('kind')
    .equals(existing.kind)
    .filter((c) => !c.archived)
    .toArray();
  list.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const idx = list.findIndex((c) => c.id === id);
  const swapIdx = idx + delta;
  if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return;
  const batch = newId();
  await db.transaction('rw', db.categories, db.outbox, async () => {
    const a = list[idx];
    const b = list[swapIdx];
    const sa = a.sort;
    const sb = b.sort === sa ? sa + delta : b.sort;
    await upsertRow('categories', { ...a, sort: swapIdx } as unknown as Record<string, unknown>, { batch_id: batch, now: now() });
    await upsertRow('categories', { ...b, sort: idx } as unknown as Record<string, unknown>, { batch_id: batch, now: now() });
  });
  // normalize all sorts to 0..n-1
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const newSort = i;
    if (item.sort !== newSort) {
      await upsertRow('categories', { ...item, sort: newSort } as unknown as Record<string, unknown>, { batch_id: batch, now: now() });
    }
  }
  scheduleSoon();
}

/**
 * Turn on/off a category's default split. When turning on the user may apply
 * it to their existing non-split expenses in that category (own ledger only).
 */
export async function setCategoryDefaultSplit(
  id: string,
  enabled: boolean,
  applyToExisting: boolean,
  memberIds: string[],
): Promise<{ updatedTxns: number }> {
  const db = getDb();
  const ctx = getAppContext();
  const category = await db.categories.get(id);
  if (!category) throw new Error('分类不存在');
  const batch = newId();
  let count = 0;
  await db.transaction('rw', db.categories, db.txns, db.outbox, async () => {
    await upsertRow(
      'categories',
      { ...category, is_split: enabled ? 1 : 0 } as unknown as Record<string, unknown>,
      { batch_id: batch, now: now() },
    );
    if (enabled && applyToExisting && memberIds.length > 0) {
      const candidates = await db.txns.where('category_id').equals(id).toArray();
      const ledgers = await db.ledgers.where('owner_id').equals(ctx.userId).toArray();
      const own = new Set(ledgers.filter((l) => !l.deleted).map((l) => l.id));
      for (const t of candidates) {
        if (t.deleted || t.kind !== 'expense' || t.split || !own.has(t.ledger_id)) continue;
        await upsertRow(
          'txns',
          { ...t, split: splitCents(t.amount_cents, memberIds) } as unknown as Record<string, unknown>,
          { batch_id: batch, now: now() },
        );
        count++;
      }
    }
  });
  scheduleSoon();
  return { updatedTxns: count };
}

// ---------------------------------------------------------------------------
// Ledgers & group profile
// ---------------------------------------------------------------------------

export interface ProfilePatch {
  name?: string;
  avatar?: string | null;
}

function validateAvatar(avatar: string | null | undefined): void {
  if (avatar === null || avatar === undefined) return;
  if (avatar.length > 160_000) throw new Error('头像文件过大');
  if (!/^(data:image\/(png|jpeg|webp);base64,|[^\s]{1,8}$)/.test(avatar)) {
    throw new Error('头像格式无效');
  }
}

export async function updateLedger(id: string, patch: ProfilePatch): Promise<Ledger> {
  const ctx = getAppContext();
  const existing = await getDb().ledgers.get(id);
  if (!existing || existing.deleted) throw new Error('账本不存在');
  if (existing.owner_id !== ctx.userId) throw new Error('只能修改自己的账本');
  const next: Ledger = { ...existing };
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new Error('账本名称不能为空');
    if (name.length > 20) throw new Error('账本名称最多 20 个字');
    next.name = name;
  }
  if (patch.avatar !== undefined) {
    validateAvatar(patch.avatar);
    next.avatar = patch.avatar;
  }
  next.deleted = 0;
  const saved = await upsertRow('ledgers', next as unknown as Record<string, unknown>);
  scheduleSoon();
  return saved as unknown as Ledger;
}

export async function updateGroupProfile(patch: ProfilePatch): Promise<void> {
  const ctx = getAppContext();
  const existing = await getDb().groups.get(ctx.groupId);
  if (!existing) throw new Error('群组不存在');
  const next = { ...existing };
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new Error('总账本名称不能为空');
    if (name.length > 20) throw new Error('总账本名称最多 20 个字');
    next.name = name;
  }
  if (patch.avatar !== undefined) {
    validateAvatar(patch.avatar);
    next.avatar = patch.avatar;
  }
  next.deleted = 0;
  await upsertRow('groups', next as unknown as Record<string, unknown>);
  scheduleSoon();
}

// ---------------------------------------------------------------------------
// Import batch (atomic locally; one batch_id on the wire)
// ---------------------------------------------------------------------------

export async function applyImportedBatch(categories: Category[], txns: Txn[], batchId: string): Promise<void> {
  const db = getDb();
  await db.transaction('rw', db.categories, db.txns, db.outbox, async () => {
    let t = now();
    for (const cat of categories) {
      await upsertRow('categories', cat as unknown as Record<string, unknown>, { batch_id: batchId, now: t++ });
    }
    for (const txn of txns) {
      await upsertRow('txns', txn as unknown as Record<string, unknown>, { batch_id: batchId, now: t++ });
    }
  });
  scheduleSoon();
}

// ---------------------------------------------------------------------------
// OCR merchant learning (local only)
// ---------------------------------------------------------------------------

export async function learnMerchant(
  merchant: string,
  category: { id: string; name: string },
): Promise<void> {
  const key = merchant.trim().slice(0, 40);
  if (key.length < 2) return;
  const rule: MerchantRule = {
    merchant: key,
    category_id: category.id,
    category_name: category.name,
    updated_at: Date.now(),
  };
  await getDb().merchantRules.put(rule);
}

export async function learnedCategoryMap(): Promise<Record<string, string>> {
  const rules = await getDb().merchantRules.toArray();
  rules.sort((a, b) => b.updated_at - a.updated_at);
  const out: Record<string, string> = {};
  for (const r of rules) out[r.merchant] = r.category_name;
  return out;
}

export async function memberListFromDb(): Promise<Member[]> {
  return (await tableFor<{ key: string; value: unknown }>(getDb(), 'meta').get('members'))?.value as Member[] ?? [];
}
