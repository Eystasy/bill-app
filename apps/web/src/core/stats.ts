import {
  addDays,
  dayOfMs,
  daysInMonth,
  daysBetweenList,
  formatDot,
  formatMonthDay,
  formatMonthTitle,
  pad2,
  startOfMonth,
  weekdayMonLabel,
  weekdayLabel,
  type PeriodWindow,
} from './date';
import type { Kind, Txn } from './types';

export interface TxnLike {
  id: string;
  ledger_id: string;
  kind: Kind;
  amount_cents: number;
  category_id: string;
  day: string;
  occurred_at?: number;
  note?: string | null;
  split?: Record<string, number> | null;
  deleted?: number;
  merchant?: string | null;
}

export interface Sums {
  expense: number;
  income: number;
  balance: number;
  count: number;
}

export function emptySums(): Sums {
  return { expense: 0, income: 0, balance: 0, count: 0 };
}

export function isActiveTxn(t: { deleted?: number | null }): boolean {
  return !t.deleted;
}

export function inDayRange(day: string, start: string, end: string): boolean {
  return day >= start && day <= end;
}

export function selectByScope<T extends { ledger_id: string; deleted?: number }>(
  txns: T[],
  ledgerIds: string[] | null,
): T[] {
  const set = ledgerIds ? new Set(ledgerIds) : null;
  return txns.filter((t) => !t.deleted && (!set || set.has(t.ledger_id)));
}

export function totalsOf(txns: TxnLike[]): Sums {
  const out = emptySums();
  for (const t of txns) {
    if (t.deleted) continue;
    out.count++;
    if (t.kind === 'expense') out.expense += t.amount_cents;
    else out.income += t.amount_cents;
  }
  out.balance = out.income - out.expense;
  return out;
}

export function totalsInRange(txns: TxnLike[], start: string, end: string): Sums {
  return totalsOf(txns.filter((t) => inDayRange(t.day, start, end)));
}

export function categoryMap(txns: TxnLike[], kind: Kind): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of txns) {
    if (t.deleted || t.kind !== kind) continue;
    map.set(t.category_id, (map.get(t.category_id) ?? 0) + t.amount_cents);
  }
  return map;
}

export type CompareStatus = 'up' | 'down' | 'new' | 'gone' | 'flat';

export interface CategoryCompare {
  id: string;
  cur: number;
  prev: number;
  delta: number;
  pct: number | null;
  status: CompareStatus;
}

/** Port of the doc's compare(): union of categories, sorted by current amount. */
export function compare(cur: Map<string, number>, prev: Map<string, number>): CategoryCompare[] {
  const ids = new Set<string>([...cur.keys(), ...prev.keys()]);
  return [...ids]
    .map((id) => {
      const c = cur.get(id) ?? 0;
      const p = prev.get(id) ?? 0;
      const delta = c - p;
      let status: CompareStatus;
      if (c === 0 && p === 0) status = 'flat';
      else if (p === 0) status = 'new';
      else if (c === 0) status = 'gone';
      else if (delta > 0) status = 'up';
      else if (delta < 0) status = 'down';
      else status = 'flat';
      return { id, cur: c, prev: p, delta, pct: p ? (c - p) / p : null, status };
    })
    .sort((a, b) => b.cur - a.cur || b.prev - a.prev || a.id.localeCompare(b.id));
}

/** Color meaning for a category change: expense up is "bad" (red), income up is "good" (green). */
export function compareTone(kind: Kind, status: CompareStatus): 'bad' | 'good' | 'orange' | 'muted' {
  if (status === 'new') return 'orange';
  if (status === 'gone' || status === 'flat') return 'muted';
  if (status === 'up') return kind === 'expense' ? 'bad' : 'good';
  return kind === 'expense' ? 'good' : 'bad';
}

/** Text shown in category rows: "▲ ¥120 (+25%)" etc. Never color alone. */
export function compareBadge(c: CategoryCompare): { arrow: string; text: string } {
  if (c.status === 'new') return { arrow: '＋', text: '新增' };
  if (c.status === 'gone') return { arrow: '', text: '本期无' };
  if (c.status === 'flat') return { arrow: '', text: '—' };
  const arrow = c.delta > 0 ? '▲' : '▼';
  const abs = Math.abs(c.delta);
  const yuan = `¥${(abs % 100 === 0 ? String(abs / 100) : (abs / 100).toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  const pct = c.pct === null ? '' : ` (${c.pct > 0 ? '+' : '−'}${Math.round(Math.abs(c.pct) * 100)}%)`;
  return { arrow, text: `${yuan}${pct}` };
}

export interface NamedCompare extends CategoryCompare {
  name: string;
}

export function topMovers(
  rows: CategoryCompare[],
  keyOf: (id: string) => string,
): { up: NamedCompare[]; down: NamedCompare[] } {
  const keyed: NamedCompare[] = rows.map((r) => ({ ...r, name: keyOf(r.id) }));
  const up = keyed
    .filter((r) => (r.status === 'up' || r.status === 'new') && r.delta > 0)
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 3);
  const down = keyed
    .filter((r) => (r.status === 'down' || r.status === 'gone') && r.delta < 0)
    .sort((a, b) => a.delta - b.delta)
    .slice(0, 3);
  return { up, down };
}

export type BucketMode = 'day' | 'week' | 'month';

export interface StatBucket {
  key: string;
  label: string;
  fullLabel: string;
  start: string;
  end: string;
  expense: number;
  income: number;
  balance: number;
  count: number;
  mode: BucketMode;
}

function emptyBucket(key: string, label: string, fullLabel: string, start: string, end: string, mode: BucketMode): StatBucket {
  return { key, label, fullLabel, start, end, expense: 0, income: 0, balance: 0, count: 0, mode };
}

function monthKey(day: string): string {
  return day.slice(0, 7);
}

function monthBounds(key: string): { start: string; end: string } {
  const [y, m] = key.split('-').map(Number);
  return { start: `${key}-01`, end: `${key}-${pad2(daysInMonth(y, m))}` };
}

function buildMonthBuckets(fromKey: string, toKey: string, withYear: boolean): StatBucket[] {
  const out: StatBucket[] = [];
  let [y, m] = fromKey.split('-').map(Number);
  const [ey, em] = toKey.split('-').map(Number);
  let guard = 0;
  while ((y < ey || (y === ey && m <= em)) && guard++ < 240) {
    const key = `${y}-${pad2(m)}`;
    const { start, end } = monthBounds(key);
    const label = withYear ? `${String(y).slice(2)}年${m}月` : `${m}月`;
    out.push(emptyBucket(key, label, `${y}年${m}月`, start, end, 'month'));
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/**
 * Build chart/table buckets for a period. Data is expected to be already
 * restricted to the effective window (curStart..curEnd) by the caller; buckets
 * themselves still cover the whole natural period so future days show empty.
 */
export function buildBuckets(win: PeriodWindow, kind: 'expense' | 'income' | 'all' = 'all', allTxns: TxnLike[] = []): StatBucket[] {
  let buckets: StatBucket[] = [];

  if (win.preset === 'all') {
    // For "all" the bucket range is derived from the actual transactions.
    const days = allTxns.filter((t) => !t.deleted).map((t) => t.day).sort();
    if (days.length === 0) return [];
    const fromKey = monthKey(days[0]);
    const toKey = monthKey(days[days.length - 1]);
    buckets = buildMonthBuckets(fromKey, toKey, true);
  } else if (win.preset === 'year' || (win.preset === 'custom' && win.totalDays > 180)) {
    buckets = buildMonthBuckets(monthKey(win.fullStart), monthKey(win.fullEnd), win.preset === 'custom');
  } else if (win.preset === 'custom' && win.totalDays > 45) {
    let cursor = win.fullStart;
    let idx = 0;
    while (cursor <= win.fullEnd) {
      const end = minDayStr(addDays(cursor, 6), win.fullEnd);
      const startLabel = `${Number(cursor.slice(5, 7))}/${Number(cursor.slice(8, 10))}`;
      const endLabel = `${Number(end.slice(5, 7))}/${Number(end.slice(8, 10))}`;
      buckets.push(
        emptyBucket(`w${idx}`, `${startLabel}–${endLabel}`, `${formatMonthDay(cursor)}–${formatMonthDay(end)}`, cursor, end, 'week'),
      );
      cursor = addDays(end, 1);
      idx++;
    }
  } else if (win.preset === 'week') {
    buckets = daysBetweenList(win.fullStart, win.fullEnd).map((day) =>
      emptyBucket(day, weekdayMonLabel(day), `${formatMonthDay(day)} ${weekdayLabel(day)}`, day, day, 'day'),
    );
  } else if (win.preset === 'custom' || win.preset === 'month') {
    buckets = daysBetweenList(win.fullStart, win.fullEnd).map((day) => {
      const dayNum = day.slice(8, 10).replace(/^0/, '');
      const m = Number(day.slice(5, 7));
      const d = Number(day.slice(8, 10));
      const label = win.preset === 'month' ? dayNum : `${m}/${d}`;
      return emptyBucket(day, label, `${formatMonthDay(day)} ${weekdayLabel(day)}`, day, day, 'day');
    });
  }

  for (const t of allTxns) {
    if (t.deleted) continue;
    if (win.preset !== 'all' && (t.day < win.curStart || t.day > win.curEnd)) continue;
    // Buckets are chronological; for most periods a simple scan is fine (< 400).
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      if (t.day >= b.start && t.day <= b.end) {
        b.count++;
        if (t.kind === 'expense') b.expense += t.amount_cents;
        else b.income += t.amount_cents;
        b.balance = b.income - b.expense;
        break;
      }
    }
  }
  return buckets;
}

function minDayStr(a: string, b: string): string {
  return a <= b ? a : b;
}

/** Number of buckets that have already started relative to the effective window. */
export function effectiveBucketCount(win: PeriodWindow, buckets: StatBucket[]): number {
  if (win.preset === 'all') return buckets.length;
  return buckets.filter((b) => b.start <= win.curEnd && b.end >= win.curStart).length;
}

export function bucketForDay(buckets: StatBucket[], day: string): StatBucket | undefined {
  return buckets.find((b) => day >= b.start && day <= b.end);
}

/** Daily average expense/income over elapsed days (0 when nothing elapsed). */
export function dailyAverage(win: PeriodWindow, total: number): number {
  if (win.preset === 'all') return total;
  if (!win.elapsedDays) return 0;
  return Math.round(total / win.elapsedDays);
}

export function txnPayer(t: { ledger_id: string }, ownerByLedger: Map<string, string>): string {
  return ownerByLedger.get(t.ledger_id) ?? '';
}

export interface MemberStat {
  id: string;
  paid: number;
  owed: number;
  net: number;
}

/**
 * Member comparison for expense txns: `paid` is what the member's ledger paid
 * (the payer), `owed` is their consumption share (split snapshot, or the full
 * amount for non-split txns paid by themselves).
 */
export function memberStats(
  txns: TxnLike[],
  memberIds: string[],
  ownerByLedger: Map<string, string>,
): MemberStat[] {
  const paid: Record<string, number> = {};
  const owed: Record<string, number> = {};
  for (const t of txns) {
    if (t.deleted || t.kind !== 'expense') continue;
    const payer = ownerByLedger.get(t.ledger_id);
    if (!payer) continue;
    paid[payer] = (paid[payer] ?? 0) + t.amount_cents;
    if (t.split && Object.keys(t.split).length > 0) {
      for (const [id, v] of Object.entries(t.split)) owed[id] = (owed[id] ?? 0) + v;
    } else {
      owed[payer] = (owed[payer] ?? 0) + t.amount_cents;
    }
  }
  return memberIds.map((id) => {
    const p = paid[id] ?? 0;
    const o = owed[id] ?? 0;
    return { id, paid: p, owed: o, net: p - o };
  });
}

export interface SplitTxnView {
  txn: TxnLike;
  payer: string;
  shares: { memberId: string; cents: number }[];
}

export function splitViews(
  txns: TxnLike[],
  ownerByLedger: Map<string, string>,
  memberOrder: string[],
): SplitTxnView[] {
  const order = new Map(memberOrder.map((id, i) => [id, i]));
  return txns
    .filter((t) => !t.deleted && t.kind === 'expense' && t.split && Object.keys(t.split).length > 0)
    .map((txn) => {
      const payer = ownerByLedger.get(txn.ledger_id) ?? '';
      const shares = Object.entries(txn.split!)
        .map(([memberId, cents]) => ({ memberId, cents }))
        .sort((a, b) => (order.get(a.memberId) ?? 99) - (order.get(b.memberId) ?? 99));
      return { txn, payer, shares };
    })
    .sort((a, b) => b.txn.day.localeCompare(a.txn.day));
}

/** Group transactions by day (descending), totalling each day's expense/income. */
export interface DayGroup<T extends TxnLike = Txn> {
  day: string;
  expense: number;
  income: number;
  count: number;
  items: T[];
}

export function groupByDay<T extends TxnLike>(txns: T[]): DayGroup<T>[] {
  const map = new Map<string, DayGroup<T>>();
  for (const t of txns) {
    if (t.deleted) continue;
    let g = map.get(t.day);
    if (!g) {
      g = { day: t.day, expense: 0, income: 0, count: 0, items: [] };
      map.set(t.day, g);
    }
    g.count++;
    if (t.kind === 'expense') g.expense += t.amount_cents;
    else g.income += t.amount_cents;
    g.items.push(t);
  }
  return [...map.values()]
    .sort((a, b) => b.day.localeCompare(a.day))
    .map((g) => ({
      ...g,
      items: g.items.sort((a, b) => (b.occurred_at ?? 0) - (a.occurred_at ?? 0) || b.id.localeCompare(a.id)),
    }));
}

/** Total spend of the given kind across the current window, plus previous window. */
export function periodCompareTotals(
  txns: TxnLike[],
  win: PeriodWindow,
): { cur: Sums; prev: Sums | null; curRows: TxnLike[]; prevRows: TxnLike[] } {
  const curRows = win.preset === 'all' ? txns.filter((t) => !t.deleted) : txns.filter((t) => !t.deleted && inDayRange(t.day, win.curStart, win.curEnd));
  const prevRows =
    win.prevStart && win.prevEnd ? txns.filter((t) => !t.deleted && inDayRange(t.day, win.prevStart!, win.prevEnd!)) : [];
  return {
    cur: totalsOf(curRows),
    prev: win.prevStart ? totalsOf(prevRows) : null,
    curRows,
    prevRows,
  };
}

export const dateFns = {
  dayOfMs,
  formatDot,
  formatMonthTitle,
  startOfMonth,
};
