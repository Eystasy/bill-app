/** Equal split snapshot helpers (integer cents). */

/**
 * Split `cents` equally among `members`. Remainder cents are handed out one by
 * one in sorted member-id order so every device produces the same snapshot.
 */
export function splitCents(cents: number, members: string[]): Record<string, number> {
  const ids = [...new Set(members)].sort();
  const out: Record<string, number> = {};
  if (ids.length === 0) return out;
  const base = Math.floor(cents / ids.length);
  const rest = cents - base * ids.length;
  ids.forEach((id, i) => {
    out[id] = base + (i < rest ? 1 : 0);
  });
  return out;
}

export interface SettleInput {
  payer: string;
  amount: number;
  split: Record<string, number>;
}

export interface Settlement {
  from: string;
  to: string;
  cents: number;
}

export interface Balance {
  id: string;
  paid: number;
  owed: number;
  net: number; // positive = should receive
}

export function splitTotals(txns: SettleInput[]): { paid: Record<string, number>; owed: Record<string, number> } {
  const paid: Record<string, number> = {};
  const owed: Record<string, number> = {};
  for (const t of txns) {
    paid[t.payer] = (paid[t.payer] ?? 0) + t.amount;
    for (const [id, v] of Object.entries(t.split)) {
      owed[id] = (owed[id] ?? 0) + v;
    }
  }
  return { paid, owed };
}

export function balances(txns: SettleInput[], memberIds: string[] = []): Balance[] {
  const { paid, owed } = splitTotals(txns);
  const ids = new Set<string>([...memberIds, ...Object.keys(paid), ...Object.keys(owed)]);
  return [...ids].map((id) => {
    const p = paid[id] ?? 0;
    const o = owed[id] ?? 0;
    return { id, paid: p, owed: o, net: p - o };
  });
}

/**
 * Greedy debt simplification. Positive balance = should receive money;
 * negative = should pay. Returns transfers that settle all balances.
 */
export function settle(txns: SettleInput[]): Settlement[] {
  const bal: Record<string, number> = {};
  for (const t of txns) {
    bal[t.payer] = (bal[t.payer] ?? 0) + t.amount;
    for (const [id, v] of Object.entries(t.split)) bal[id] = (bal[id] ?? 0) - v;
  }
  const from = Object.entries(bal)
    .filter(([, v]) => v < 0)
    .map(([id, v]) => [id, v] as [string, number])
    .sort((a, b) => a[0].localeCompare(b[0]));
  const to = Object.entries(bal)
    .filter(([, v]) => v > 0)
    .map(([id, v]) => [id, v] as [string, number])
    .sort((a, b) => a[0].localeCompare(b[0]));
  const out: Settlement[] = [];
  for (let i = 0, j = 0; i < from.length && j < to.length; ) {
    const c = Math.min(-from[i][1], to[j][1]);
    if (c > 0) out.push({ from: from[i][0], to: to[j][0], cents: c });
    from[i][1] += c;
    to[j][1] -= c;
    if (!from[i][1]) i++;
    if (!to[j][1]) j++;
  }
  return out;
}

export function splitSum(split: Record<string, number> | null | undefined): number {
  if (!split) return 0;
  return Object.values(split).reduce((a, b) => a + b, 0);
}

export function sameSplit(a: Record<string, number> | null, b: Record<string, number> | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => a[k] === b[k]);
}
