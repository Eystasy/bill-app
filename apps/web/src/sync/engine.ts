import {
  ApiError,
  apiUrl,
  errorText,
  fetchMembers,
  getWsAccessToken,
  isNetworkError,
  refreshSession,
  syncChecksum,
  syncHead,
  syncPull,
  syncPush,
  wsUrl,
} from '../core/api';
import { newId } from '../core/id';
import { isNativeClient } from '../core/platform';
import { currentToday, getAppContext, hasAppContext, isDemoMode } from '../core/session';
import type {
  Category,
  Conflict,
  GroupRow,
  Ledger,
  Member,
  OutboxOp,
  PushOpPayload,
  PushResult,
  RemoteRecord,
  TableName,
  Txn,
} from '../core/types';
import { getDb, getMeta, hasDb, localChecksum, setMeta, useDatabaseForTests } from '../db/db';
import { dataEquals, pickData, valuesEqual } from '../db/outbox';
import { useAppStore } from '../store/appStore';
import { mergeConflict } from './merge';

const SYNC_TABLES: TableName[] = ['txns', 'categories', 'ledgers', 'groups'];
const MAX_OPS_PER_REQUEST = 100;
const MAX_BATCH_OPS = 200;
const PULL_LIMIT = 500;

let generation = 0;
let wanted = false;
let running: Promise<void> | null = null;
let again = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

let socket: WebSocket | null = null;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsPingTimer: ReturnType<typeof setInterval> | null = null;
let wsConnecting = false;
let wsRetry = 0;

let autoMergedInSync = 0;
let healsThisSync = 0;

function isAlive(gen: number): boolean {
  return wanted && gen === generation && hasDb() && hasAppContext() && !isDemoMode();
}

function store() {
  return useAppStore.getState();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

function bindListeners(): void {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('online', () => {
    store().setOnline(true);
    if (!wanted) return;
    connectWs();
    scheduleSync(50);
  });
  window.addEventListener('offline', () => {
    store().setOnline(false);
    closeSocket();
    store().syncSet({ status: 'offline', message: '离线，本机已保存' });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wanted && navigator.onLine) {
      connectWs();
      scheduleSync(80);
    }
  });
}

export async function startSyncEngine(): Promise<void> {
  if (isDemoMode() || !hasDb()) return;
  generation++;
  wanted = true;
  running = null;
  again = false;
  autoMergedInSync = 0;
  healsThisSync = 0;
  bindListeners();

  // A previous page session may have closed while a push was in flight.
  await getDb().outbox.toCollection().modify({ inflight: false }).catch(() => undefined);
  await refreshCounts();
  store().setOnline(navigator.onLine);
  if (!navigator.onLine) {
    store().syncSet({ status: 'offline', message: '离线，本机已保存' });
    return;
  }
  store().syncSet({ status: store().sync.conflicts > 0 ? 'error' : 'syncing', message: '' });
  void refreshMembers(true);
  connectWs();
  scheduleSync(50);
}

export function stopSyncEngine(): void {
  wanted = false;
  generation++;
  running = null;
  again = false;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  closeSocket();
  wsRetry = 0;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

/** Test helper. */
export function resetSyncEngineForTests(): void {
  stopSyncEngine();
  useDatabaseForTests(null);
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

export function scheduleSync(delay = 300): void {
  if (isDemoMode() || !wanted || !hasAppContext()) return;
  if (!navigator.onLine) {
    store().setOnline(false);
    store().syncSet({ status: 'offline', message: '离线，本机已保存' });
    void refreshCounts();
    return;
  }
  if (debounceTimer) clearTimeout(debounceTimer);
  const cur = store().sync;
  if (cur.status !== 'error') store().syncSet({ status: 'syncing' });
  void refreshCounts();
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow();
  }, delay);
}

/**
 * Main sync loop (doc §6.4): push outbox → head → pull increments → checksum.
 * Concurrent triggers coalesce into a single extra pass.
 */
export function syncNow(): Promise<void> {
  if (isDemoMode() || !wanted || !hasAppContext() || !hasDb()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  const gen = generation;
  running = (async () => {
    autoMergedInSync = 0;
    healsThisSync = 0;
    if (!navigator.onLine) {
      store().setOnline(false);
      store().syncSet({ status: 'offline', message: '离线，本机已保存' });
      await refreshCounts();
      return;
    }
    if (store().sync.conflicts === 0) store().syncSet({ status: 'syncing', message: '' });
    try {
      do {
        again = false;
        await pushOutboxLoop(gen);
        if (!isAlive(gen)) return;
        await pullAndMaybeHeal(gen);
      } while (again && isAlive(gen) && healsThisSync < 2);

      if (!isAlive(gen)) return;
      const counts = await refreshCounts();
      const blocked = await firstBlockedError();
      if (counts && counts.conflicts > 0) {
        store().syncSet({ status: 'error', message: '有冲突待处理，点击查看' });
      } else if (blocked) {
        store().syncSet({ status: 'error', message: blocked });
      } else if (counts && counts.pendingOps > 0) {
        store().syncSet({ status: 'syncing', message: '' });
      } else {
        store().syncSet({ status: 'synced', message: '', lastSyncedAt: Date.now() });
      }
      if (autoMergedInSync > 0) {
        store().pushToast(`已自动合并 ${autoMergedInSync} 处其他设备的修改`, 'info');
      }
    } catch (err) {
      if (!isAlive(gen)) return;
      handleSyncError(err);
    } finally {
      running = null;
    }
  })();
  return running;
}

function handleSyncError(err: unknown): void {
  if (err instanceof DOMException && err.name === 'AbortError') return;
  const s = store();
  if (err instanceof ApiError) {
    if (isNetworkError(err) || err.status >= 500) {
      s.syncSet({ status: 'offline', message: '网络不可用，本机已保存' });
      // 服务器暂时连不上时，30 秒后自动重试。
      retryTimer ??= setTimeout(() => {
        retryTimer = null;
        scheduleSync(0);
      }, 30_000);
      return;
    }
    if (err.status === 401 || err.code === 'UNAUTHENTICATED') {
      s.setAuthExpired(true);
      s.syncSet({ status: 'error', message: '登录已过期，请重新登录' });
      return;
    }
    s.syncSet({ status: 'error', message: err.message || '同步失败，请重试' });
    return;
  }
  s.syncSet({ status: 'offline', message: '同步暂时不可用，本机已保存' });
}

async function refreshCounts(): Promise<{ pendingOps: number; conflicts: number } | undefined> {
  try {
    const db = getDb();
    const [pendingOps, conflicts] = await Promise.all([db.outbox.count(), db.conflicts.count()]);
    store().syncSet({ pendingOps, conflicts });
    return { pendingOps, conflicts };
  } catch {
    return undefined;
  }
}

async function firstBlockedError(): Promise<string | null> {
  try {
    const blocked = await getDb().outbox.filter((o) => !!o.last_error && o.last_error !== 'CONFLICT').first();
    return blocked?.last_error ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

function toPayload(op: OutboxOp): PushOpPayload {
  return { op_id: op.op_id, table: op.table, action: op.action, base_rev: op.base_rev, data: op.data };
}

async function markBlocked(ops: OutboxOp[], message: string): Promise<void> {
  const db = getDb();
  await db.transaction('rw', db.outbox, async () => {
    for (const op of ops) {
      const fresh = await db.outbox.get(op.order!);
      if (!fresh || !fresh.mergeable) continue;
      await db.outbox.update(op.order!, { inflight: false, mergeable: false, last_error: message });
    }
  });
}

async function blockRestOfBatch(batchId: string, message: string): Promise<void> {
  const db = getDb();
  const rest = await db.outbox.where('batch_id').equals(batchId).toArray();
  await db.transaction('rw', db.outbox, async () => {
    for (const op of rest) {
      if (op.last_error) continue;
      await db.outbox.update(op.order!, { inflight: false, mergeable: false, last_error: message });
    }
  });
}

async function pushOutboxLoop(gen: number): Promise<void> {
  let safety = 0;
  while (isAlive(gen) && safety++ < 500) {
    const db = getDb();
    const candidates = await db.outbox
      .orderBy('order')
      .filter((o) => !o.last_error && !o.inflight)
      .limit(400)
      .toArray();
    if (candidates.length === 0) return;

    let batch: OutboxOp[];
    let batchId: string | undefined;
    const first = candidates[0];
    if (first.batch_id) {
      batchId = first.batch_id;
      batch = [];
      for (const op of candidates) {
        if (op.batch_id !== batchId) break;
        if (batch.length >= MAX_BATCH_OPS) break;
        batch.push(op);
      }
    } else {
      batch = candidates.slice(0, MAX_OPS_PER_REQUEST);
    }

    const orders = batch.map((o) => o.order!);
    await db.outbox.where('order').anyOf(orders).modify({ inflight: true });

    let response: { results: PushResult[] };
    try {
      response = await syncPush(batch.map(toPayload), batchId);
    } catch (err) {
      await db.outbox.where('order').anyOf(orders).modify({ inflight: false }).catch(() => undefined);
      // A batch rejected atomically carries per-op results in error.details.
      const details = err instanceof ApiError ? (err.details as { results?: PushResult[] } | undefined) : undefined;
      if (
        batchId &&
        details &&
        Array.isArray(details.results) &&
        details.results.length === batch.length
      ) {
        response = { results: details.results };
      } else if (err instanceof ApiError && (err.status === 401 || isNetworkError(err) || err.status >= 500)) {
        throw err;
      } else if (err instanceof ApiError && (err.status === 400 || err.status === 403 || err.status === 409 || err.status === 413 || err.status === 422)) {
        const msg = err.message || '服务器拒绝了这次修改';
        await markBlocked(batch, msg);
        if (batchId) await blockRestOfBatch(batchId, msg);
        continue;
      } else {
        throw err;
      }
    }
    if (!isAlive(gen)) return;

    const results = response.results;
    if (!Array.isArray(results) || results.length !== batch.length) {
      await db.outbox.where('order').anyOf(orders).modify({ inflight: false }).catch(() => undefined);
      throw new ApiError(500, 'BAD_RESPONSE', '同步响应格式不正确');
    }

    let batchError = '';
    for (let i = 0; i < batch.length; i++) {
      const op = batch[i];
      const result = results[i];
      if (result.status === 'ok') {
        await ackOp(op, result.rev, result.seq);
      } else if (result.status === 'conflict') {
        await handleConflict(op, result.server, gen);
      } else {
        batchError = result.message || '服务器拒绝了这次修改';
        await markBlocked([op], batchError);
      }
    }
    if (batchId && batchError) await blockRestOfBatch(batchId, batchError);
  }
}

async function ackOp(op: OutboxOp, rev: number, seq: number): Promise<void> {
  const db = getDb();
  await db.transaction('rw', [db.txns, db.categories, db.ledgers, db.groups, db.outbox, db.meta], async () => {
    const tbl = db.table(op.table) as unknown as { get(id: string): Promise<Record<string, unknown> | undefined>; put(row: Record<string, unknown>): Promise<unknown> };
    const local = await tbl.get(String(op.data.id));
    if (local) await tbl.put({ ...local, rev, seq });
    // Ops queued while this one was in flight are based on the state after it:
    // once acknowledged, they can safely target the new server revision.
    const later = await db.outbox
      .where('target')
      .equals(op.target)
      .filter((o) => (o.order ?? 0) > (op.order ?? 0) && !o.last_error)
      .toArray();
    for (const next of later) await db.outbox.update(next.order!, { base_rev: rev });
    await db.outbox.delete(op.order!);
  });
}

function applyDelta<T extends Record<string, unknown>>(base: T, before: Record<string, unknown> | null, after: Record<string, unknown>): T {
  const out = { ...base };
  if (!before) return out;
  for (const key of Object.keys(after)) {
    if (!valuesEqual(before[key], after[key])) {
      (out as Record<string, unknown>)[key] = after[key];
    }
  }
  return out;
}

async function handleConflict(op: OutboxOp, serverRaw: Record<string, unknown>, gen: number): Promise<void> {
  if (!isAlive(gen)) return;
  const db = getDb();
  const fresh = await db.outbox.get(op.order!);
  if (!fresh) return;
  const table = fresh.table;
  const target = fresh.target;
  const id = String(fresh.data.id);
  const serverData = pickData(table, serverRaw);
  const serverRev = Number(serverRaw.rev) || 0;
  const serverSeq = Number(serverRaw.seq) || 0;
  // 服务器上已彻底删除、本地也只是删除状态：直接采用服务器版本，不打扰用户
  if (table === 'txns' && serverRaw.deleted === 2 && fresh.data.deleted) {
    await db.transaction('rw', [db.txns, db.outbox, db.conflicts], async () => {
      await db.txns.put(mapRemote(table, serverRaw) as unknown as Txn);
      await db.outbox.where('target').equals(target).delete();
      await db.conflicts.where('target').equals(target).delete();
    });
    return;
  }
  const outcome = mergeConflict(table, fresh.before, fresh.data, serverRaw);

  const tableT = db.table(table) as unknown as {
    get(id: string): Promise<Record<string, unknown> | undefined>;
    put(row: Record<string, unknown>): Promise<unknown>;
  };

  if (outcome.auto && outcome.merged) {
    const merged = outcome.merged;
    const serverSame = dataEquals(table, merged, serverData);
    await db.transaction('rw', [db.txns, db.categories, db.ledgers, db.groups, db.outbox, db.conflicts], async () => {
      const current = await tableT.get(id);
      const laterOps = await db.outbox
        .where('target')
        .equals(target)
        .filter((o) => (o.order ?? 0) > (fresh.order ?? 0) && !o.last_error)
        .toArray();
      laterOps.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

      let latest: Record<string, unknown> = { ...merged };
      for (const later of laterOps) {
        latest = applyDelta(latest, later.before, later.data);
        await db.outbox.delete(later.order!);
      }

      const currentFields = current ? pickData(table, current) : {};
      const nextLocal: Record<string, unknown> = {
        ...(current ?? {}),
        ...currentFields,
        ...latest,
        rev: serverRev,
        seq: serverSeq,
      };
      // Keep the id from parent record, never from merged delta.
      nextLocal.id = id;
      await tableT.put(nextLocal);

      await db.outbox.where('target').equals(target).delete();
      await db.conflicts.where('target').equals(target).delete();

      const latestIsServer = dataEquals(table, latest, serverData);
      if (!latestIsServer) {
        const nextOp: OutboxOp = {
          op_id: newId(),
          table,
          action: 'upsert',
          target,
          base_rev: serverRev,
          data: pickData(table, latest),
          before: pickData(table, serverData),
          created_at: Date.now(),
          updated_at: Date.now(),
          attempts: fresh.attempts + 1,
          mergeable: true,
        };
        await db.outbox.add(nextOp);
      }
    });
    autoMergedInSync++;
    return;
  }

  // Manual conflict: keep the local row, store both versions and stop retrying this op.
  const current = await tableT.get(id);
  const localSnapshot = current ? pickData(table, current) : pickData(table, fresh.data);
  await db.transaction('rw', [db.outbox, db.conflicts], async () => {
    const existing = await db.conflicts.where('op_id').equals(fresh.op_id).first();
    const conflict: Conflict = {
      ...(existing?.id ? { id: existing.id } : {}),
      op_order: fresh.order!,
      op_id: fresh.op_id,
      table,
      target,
      local: localSnapshot,
      server: { ...serverData, rev: serverRev, seq: serverSeq },
      before: fresh.before,
      created_at: existing?.created_at ?? Date.now(),
    };
    await db.conflicts.put(conflict);
    // Consolidate any newer pending edits for the same row into the conflict.
    const others = await db.outbox.where('target').equals(target).filter((o) => o.order !== fresh.order).toArray();
    for (const other of others) await db.outbox.delete(other.order!);
    const patch: Partial<OutboxOp> = {
      inflight: false,
      mergeable: false,
      last_error: 'CONFLICT',
      data: pickData(table, localSnapshot),
      updated_at: Date.now(),
    };
    await db.outbox.update(fresh.order!, patch);
  });
}

// ---------------------------------------------------------------------------
// Pull & self-heal
// ---------------------------------------------------------------------------

function mapRemote(table: TableName, raw: Record<string, unknown>): Record<string, unknown> {
  const rev = Number(raw.rev) || 0;
  const seq = Number(raw.seq) || 0;
  const deleted = raw.deleted ? 1 : 0;
  if (table === 'txns') {
    let split: Record<string, number> | null = null;
    if (raw.split) {
      if (typeof raw.split === 'string') {
        try {
          split = JSON.parse(raw.split) as Record<string, number>;
        } catch {
          split = null;
        }
      } else if (typeof raw.split === 'object') {
        split = raw.split as Record<string, number>;
      }
    }
    const t: Txn = {
      id: String(raw.id),
      group_id: String(raw.group_id || ''),
      ledger_id: String(raw.ledger_id),
      kind: raw.kind === 'income' ? 'income' : 'expense',
      amount_cents: Number(raw.amount_cents),
      category_id: String(raw.category_id),
      note: String(raw.note ?? ''),
      occurred_at: Number(raw.occurred_at),
      day: String(raw.day),
      source: (raw.source as Txn['source']) || 'manual',
      split,
      rev,
      seq,
      deleted: raw.deleted === 2 ? 2 : (deleted as 0 | 1),
      purge_at: Number(raw.purge_at) || null,
    };
    return t as unknown as Record<string, unknown>;
  }
  if (table === 'categories') {
    const c: Category = {
      id: String(raw.id),
      group_id: String(raw.group_id || ''),
      kind: raw.kind === 'income' ? 'income' : 'expense',
      name: String(raw.name ?? ''),
      icon: String(raw.icon ?? 'other'),
      sort: Number(raw.sort) || 0,
      is_split: raw.is_split ? 1 : 0,
      archived: raw.archived ? 1 : 0,
      rev,
      seq,
      deleted: deleted as 0 | 1,
    };
    return c as unknown as Record<string, unknown>;
  }
  if (table === 'ledgers') {
    const l: Ledger = {
      id: String(raw.id),
      group_id: String(raw.group_id || ''),
      owner_id: String(raw.owner_id),
      name: String(raw.name ?? ''),
      avatar: (raw.avatar as string | null) ?? null,
      rev,
      seq,
      deleted: deleted as 0 | 1,
    };
    return l as unknown as Record<string, unknown>;
  }
  const g: GroupRow = {
    id: String(raw.id),
    name: String(raw.name ?? ''),
    avatar: (raw.avatar as string | null) ?? null,
    rev,
    seq,
    deleted: 0,
  };
  return g as unknown as Record<string, unknown>;
}

function remoteToLocal(table: TableName, server: Record<string, unknown>): Record<string, unknown> {
  const ctx = getAppContext();
  const data = pickData(table, server);
  const rev = Number(server.rev) || 0;
  const seq = Number(server.seq) || 0;
  if (table === 'groups') {
    return { id: String(data.id), name: String(data.name ?? ''), avatar: (data.avatar as string | null) ?? null, rev, seq, deleted: 0 };
  }
  return { ...data, group_id: ctx.groupId, rev, seq };
}

async function applyPage(
  page: { records: RemoteRecord[]; next: number },
  gen: number,
): Promise<boolean> {
  const db = getDb();
  const ctx = getAppContext();
  let membersTouched = false;
  await db.transaction('rw', [db.groups, db.ledgers, db.categories, db.txns, db.outbox, db.meta], async () => {
    if (!isAlive(gen)) throw new DOMException('Aborted', 'AbortError');
    for (const rec of page.records) {
      const table = rec.table as TableName;
      if (!SYNC_TABLES.includes(table)) continue;
      const raw = rec as Record<string, unknown>;
      const mapped = mapRemote(table, raw) as Record<string, unknown>;
      // Old servers may omit group_id in pull rows for groups; not needed there.
      if (table !== 'groups' && !mapped.group_id) mapped.group_id = ctx.groupId;
      const target = `${table}:${String(mapped.id)}`;
      const hasPending = (await db.outbox.where('target').equals(target).count()) > 0;
      if (!hasPending) {
        await (db.table(table) as unknown as { put(row: Record<string, unknown>): Promise<unknown> }).put(mapped);
      }
      if (table === 'ledgers' || table === 'groups') membersTouched = true;
    }
    await db.meta.put({ key: 'cursor', value: page.next });
  });
  return membersTouched;
}

async function pullAndMaybeHeal(gen: number): Promise<void> {
  const db = getDb();
  let cursor = await getMeta<number>('cursor', 0);
  const cachedEtag = await getMeta<string | null>('etag', null);
  const head = await syncHead(cursor > 0 ? cachedEtag : null);
  if (!isAlive(gen)) return;
  const serverSeq = head.notModified ? cursor : head.seq ?? cursor;

  if (serverSeq < cursor) {
    // The server database was restored or rolled back; rebuild from its history.
    await rebuildFromServer(gen, '服务器版本低于本机游标');
    return;
  }

  let membersTouched = false;
  while (cursor < serverSeq) {
    const page = await syncPull(cursor, PULL_LIMIT);
    if (!isAlive(gen)) return;
    if (page.records.length === 0 && page.next <= cursor) {
      if (page.seq <= cursor) break;
      throw new ApiError(500, 'BAD_RESPONSE', '同步游标无法前进');
    }
    membersTouched = (await applyPage(page, gen)) || membersTouched;
    const prev = cursor;
    cursor = Math.max(cursor, page.next);
    if (cursor === prev && page.records.length === 0) break;
    if (!page.has_more && cursor >= serverSeq) break;
  }
  if (!isAlive(gen)) return;
  if (!head.notModified && head.etag) await setMeta('etag', head.etag);
  if (membersTouched) await refreshMembers(true);

  // Integrity checksum: at most once per local day, only when caught up & outbox empty.
  const pending = await db.outbox.count();
  if (cursor >= serverSeq && pending === 0) {
    const today = currentToday();
    const lastDay = await getMeta<string>('checksumDay', '');
    if (lastDay !== today) {
      let remote;
      try {
        remote = await syncChecksum();
      } catch (err) {
        if (isNetworkError(err)) throw err;
        return;
      }
      if (!isAlive(gen)) return;
      if (remote.seq !== cursor) {
        // Another device wrote while we were syncing: pull again before comparing.
        again = true;
        return;
      }
      const local = await localChecksum(db);
      if (local === remote.checksum) {
        await setMeta('checksumDay', today);
      } else if (healsThisSync < 1) {
        await rebuildFromServer(gen, '完整性校验不一致');
      } else {
        // Already rebuilt this pass; try again on the next day instead of looping.
        await setMeta('checksumDay', today);
      }
    }
  }
}

async function rebuildFromServer(gen: number, reason: string): Promise<void> {
  if (!isAlive(gen)) return;
  const db = getDb();
  if ((await db.outbox.count()) > 0) return; // never drop pending local changes
  healsThisSync++;
  await db.transaction('rw', [db.groups, db.ledgers, db.categories, db.txns, db.meta, db.conflicts], async () => {
    await Promise.all([db.groups.clear(), db.ledgers.clear(), db.categories.clear(), db.txns.clear(), db.conflicts.clear()]);
    await db.meta.bulkDelete(['cursor', 'etag', 'checksumDay']);
  });
  store().pushToast('本地缓存已按云端重建，未上传的账单不受影响', 'warn');
  void reason;
  again = true;
}

async function refreshMembers(force = false): Promise<void> {
  try {
    if (!hasDb()) return;
    const members = await fetchMembers();
    if (!hasDb() || !wanted) return;
    store().setMembers(members);
    await setMeta('members', members);
  } catch {
    // A members refresh failure must never block accounting or sync retries.
    if (!force) return;
  }
}

// ---------------------------------------------------------------------------
// WebSocket notifications (server only sends {type:'seq', seq})
// ---------------------------------------------------------------------------

function stopPing(): void {
  if (wsPingTimer) {
    clearInterval(wsPingTimer);
    wsPingTimer = null;
  }
}

function startPing(ws: WebSocket): void {
  stopPing();
  wsPingTimer = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        /* ignore */
      }
    }
  }, 25_000);
}

function closeSocket(): void {
  stopPing();
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  wsConnecting = false;
  if (socket) {
    const s = socket;
    socket = null;
    s.onopen = null;
    s.onmessage = null;
    s.onerror = null;
    s.onclose = null;
    try {
      s.close();
    } catch {
      /* ignore */
    }
  }
}

function scheduleWsReconnect(): void {
  if (!wanted || wsReconnectTimer) return;
  const delay = Math.min(30_000, 1000 * 2 ** wsRetry) + Math.floor(Math.random() * 400);
  wsRetry = Math.min(wsRetry + 1, 5);
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    connectWs();
  }, delay);
}

async function connectWs(): Promise<void> {
  if (!wanted || !navigator.onLine || socket || wsConnecting) return;
  const gen = generation;
  wsConnecting = true;
  let token: string | null = null;
  try {
    token = await getWsAccessToken();
  } catch {
    token = null;
  }
  if (!isAlive(gen) || !wanted) {
    wsConnecting = false;
    return;
  }
  if (isNativeClient() && !token) {
    wsConnecting = false;
    scheduleWsReconnect();
    return;
  }
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl());
  } catch {
    wsConnecting = false;
    scheduleWsReconnect();
    return;
  }
  socket = ws;
  ws.onopen = () => {
    if (socket !== ws) return;
    try {
      ws.send(JSON.stringify(token ? { type: 'auth', token } : { type: 'auth' }));
    } catch {
      /* ignore */
    }
  };
  ws.onmessage = (ev) => {
    if (socket !== ws) return;
    try {
      const msg = JSON.parse(String(ev.data)) as { type?: string; seq?: number };
      if (msg.type === 'ready') {
        wsConnecting = false;
        wsRetry = 0;
        startPing(ws);
        scheduleSync(30);
      } else if (msg.type === 'seq') {
        scheduleSync(80);
      } else if (msg.type === 'auth_error') {
        ws.close();
      }
    } catch {
      /* ignore malformed frames */
    }
  };
  ws.onerror = () => {
    /* onclose always follows */
  };
  ws.onclose = (ev) => {
    if (socket === ws) socket = null;
    stopPing();
    wsConnecting = false;
    if (!wanted) return;
    if (ev.code === 4401) {
      // Expired cookie / access token: refresh before the next attempt.
      void refreshSession().catch(() => undefined);
    }
    scheduleWsReconnect();
  };
}

// ---------------------------------------------------------------------------
// Manual conflict resolution (called by the conflict dialog)
// ---------------------------------------------------------------------------

export async function resolveConflictKeepCloud(conflictId: number): Promise<void> {
  const db = getDb();
  const conflict = await db.conflicts.get(conflictId);
  if (!conflict) return;
  await db.transaction('rw', [db.txns, db.categories, db.ledgers, db.groups, db.outbox, db.conflicts], async () => {
    const local = remoteToLocal(conflict.table, conflict.server);
    await (db.table(conflict.table) as unknown as { put(row: Record<string, unknown>): Promise<unknown> }).put(local);
    await db.outbox.where('target').equals(conflict.target).delete();
    await db.conflicts.where('target').equals(conflict.target).delete();
  });
  await refreshCounts();
  scheduleSync(60);
}

export async function resolveConflictUseLocal(conflictId: number): Promise<void> {
  const db = getDb();
  const conflict = await db.conflicts.get(conflictId);
  if (!conflict) return;
  const data = pickData(conflict.table, conflict.local);
  const serverData = pickData(conflict.table, conflict.server);
  const now = Date.now();
  await db.transaction('rw', [db.txns, db.categories, db.ledgers, db.groups, db.outbox, db.conflicts], async () => {
    await db.outbox.where('target').equals(conflict.target).delete();
    await db.conflicts.where('target').equals(conflict.target).delete();
    const nextOp: OutboxOp = {
      op_id: newId(),
      table: conflict.table,
      action: 'upsert',
      target: conflict.target,
      base_rev: Number(conflict.server.rev) || 0,
      data,
      before: serverData,
      created_at: now,
      updated_at: now,
      attempts: 1,
      mergeable: true,
    };
    await db.outbox.add(nextOp);
    const tableT = db.table(conflict.table) as unknown as {
      get(id: string): Promise<Record<string, unknown> | undefined>;
      put(row: Record<string, unknown>): Promise<unknown>;
    };
    const current = await tableT.get(String(data.id));
    await tableT.put({
      ...(current ?? {}),
      ...data,
      rev: Number(conflict.server.rev) || 0,
      seq: Number(conflict.server.seq) || Number(current?.seq) || 0,
    });
  });
  await refreshCounts();
  scheduleSync(30);
}

/** Visible for unit tests. */
export const __engineInternals = {
  applyDelta,
  mapRemote,
  remoteToLocal,
  apiUrl,
  errorText,
};
