import type { TableName } from '../core/types';
import { pickData, valuesEqual } from '../db/outbox';

/** Fields in the same group are treated as one editable unit (amount + split). */
const FIELD_GROUPS: Record<TableName, string[][]> = {
  txns: [
    ['amount_cents', 'split'],
    ['kind'],
    ['category_id'],
    ['note'],
    ['occurred_at', 'day'],
    ['deleted'],
    ['ledger_id'],
    ['source'],
  ],
  categories: [['name'], ['icon'], ['kind'], ['sort'], ['is_split'], ['archived'], ['deleted']],
  ledgers: [['owner_id'], ['name'], ['avatar'], ['deleted']],
  groups: [['name'], ['avatar'], ['deleted']],
};

export interface MergeOutcome {
  auto: boolean;
  /** Valid only when auto === true. Includes id and server rev untouched (rev handled by caller). */
  merged: Record<string, unknown> | null;
  /** Names of groups changed locally / on server, for diagnostics and the diff view. */
  localGroups: string[];
  serverGroups: string[];
  overlappingGroups: string[];
}

function groupKey(group: string[]): string {
  return group.join('+');
}

function groupChanged(a: Record<string, unknown>, b: Record<string, unknown>, group: string[]): boolean {
  return group.some((field) => !valuesEqual(a[field], b[field]));
}

function groupEqual(a: Record<string, unknown>, b: Record<string, unknown>, group: string[]): boolean {
  return group.every((field) => valuesEqual(a[field], b[field]));
}

/**
 * Three-way field-level merge.
 *
 * `before` is the local snapshot before the first pending edit, `local` is the
 * pending local record and `server` is the conflicting server row. Different
 * fields merge automatically; the same field (or delete-vs-edit) needs a human.
 */
export function mergeConflict(
  table: TableName,
  beforeRaw: Record<string, unknown> | null,
  localRaw: Record<string, unknown>,
  serverRaw: Record<string, unknown>,
): MergeOutcome {
  const groups = FIELD_GROUPS[table];
  const local = pickData(table, localRaw);
  const server = pickData(table, serverRaw);

  if (!beforeRaw) {
    // No common ancestor: never guess.
    return {
      auto: false,
      merged: null,
      localGroups: groups.map(groupKey),
      serverGroups: groups.map(groupKey),
      overlappingGroups: groups.map(groupKey),
    };
  }
  const before = pickData(table, beforeRaw);

  const localChanged = groups.filter((g) => groupChanged(before, local, g));
  const serverChanged = groups.filter((g) => groupChanged(before, server, g));
  const localKeys = new Set(localChanged.map(groupKey));
  const serverKeys = new Set(serverChanged.map(groupKey));

  const overlap: string[][] = [];
  for (const g of localChanged) {
    if (!serverKeys.has(groupKey(g))) continue;
    // Both sides made the exact same edit → not a real conflict for this group.
    if (groupEqual(local, server, g)) continue;
    overlap.push(g);
  }

  // Deleting on one side while the other edits content is a conflict.
  const localDelete = localKeys.has('deleted');
  const serverDelete = serverKeys.has('deleted');
  const localContent = localChanged.some((g) => groupKey(g) !== 'deleted');
  const serverContent = serverChanged.some((g) => groupKey(g) !== 'deleted');
  if ((localDelete && serverContent) || (serverDelete && localContent)) {
    const g = ['deleted'];
    if (!overlap.some((x) => groupKey(x) === 'deleted')) overlap.push(g);
  }

  if (overlap.length > 0) {
    return {
      auto: false,
      merged: null,
      localGroups: localChanged.map(groupKey),
      serverGroups: serverChanged.map(groupKey),
      overlappingGroups: overlap.map(groupKey),
    };
  }

  const merged: Record<string, unknown> = { ...server };
  for (const g of localChanged) {
    for (const field of g) merged[field] = local[field];
  }

  return {
    auto: true,
    merged,
    localGroups: localChanged.map(groupKey),
    serverGroups: serverChanged.map(groupKey),
    overlappingGroups: [],
  };
}

export function mergeUnchanged(merged: Record<string, unknown>, serverRaw: Record<string, unknown>): boolean {
  // Generic helper for callers that want to know if the merged data equals the server row.
  const keys = Object.keys(merged);
  return keys.every((k) => valuesEqual(merged[k], serverRaw[k]));
}

export const GROUP_LABELS: Record<string, string> = {
  'amount_cents+split': '金额与平摊',
  amount_cents: '金额',
  split: '平摊',
  kind: '收支类型',
  category_id: '分类',
  note: '备注',
  'occurred_at+day': '日期时间',
  deleted: '删除状态',
  ledger_id: '所属账本',
  source: '来源',
  name: '名称',
  icon: '图标',
  sort: '排序',
  is_split: '默认平摊',
  archived: '停用状态',
  owner_id: '所有者',
  avatar: '头像',
};
