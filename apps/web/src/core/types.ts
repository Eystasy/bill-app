export type Kind = 'expense' | 'income';
export type TableName = 'txns' | 'categories' | 'ledgers' | 'groups';
export type SyncTable = TableName;

export interface GroupRow {
  id: string;
  name: string;
  avatar: string | null;
  rev: number;
  seq: number;
  deleted: 0;
}

export interface Ledger {
  id: string;
  group_id: string;
  owner_id: string;
  name: string;
  avatar: string | null;
  rev: number;
  seq: number;
  deleted: 0 | 1;
}

export interface Category {
  id: string;
  group_id: string;
  kind: Kind;
  name: string;
  icon: string;
  sort: number;
  is_split: 0 | 1;
  archived: 0 | 1;
  rev: number;
  seq: number;
  deleted: 0 | 1;
}

export interface Txn {
  id: string;
  group_id: string;
  ledger_id: string;
  kind: Kind;
  amount_cents: number;
  category_id: string;
  note: string;
  occurred_at: number;
  day: string;
  source: 'manual' | 'ocr' | 'import' | 'shortcut';
  split: Record<string, number> | null;
  rev: number;
  seq: number;
  /** 0 正常，1 回收站，2 已彻底删除 */
  deleted: 0 | 1 | 2;
  /** 自动彻底删除时间（毫秒），由服务器下发 */
  purge_at?: number | null;
}

export interface Member {
  id: string;
  username: string;
  display_name: string;
  avatar: string | null;
  is_admin: 0 | 1;
  ledger_id: string;
  ledger_name: string;
  ledger_avatar: string | null;
  /** demo only */
  color?: string;
}

export interface SessionUser {
  id: string;
  username: string;
  display_name: string;
  avatar?: string | null;
  is_admin: 0 | 1;
  group_id: string;
  group_name?: string;
  group_avatar?: string | null;
}

/** Fields shared by all syncable rows. */
export interface SyncBase {
  rev: number;
  seq: number;
  deleted: 0 | 1;
}

/** A pending local change waiting to be pushed. */
export interface OutboxOp {
  order?: number;
  op_id: string;
  table: TableName;
  action: 'upsert';
  target: string;
  base_rev: number;
  data: Record<string, unknown>;
  /** Server snapshot before the first local change; used for three-way merge. */
  before: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
  attempts: number;
  /**
   * True while merging subsequent offline edits into this operation is safe.
   * Cleared when the server definitely answered (conflict/validation error).
   */
  mergeable: boolean;
  /** Set while a push request is in flight; edits during flight start a new op. */
  inflight?: boolean;
  last_error?: string;
  batch_id?: string;
}

export interface Conflict {
  id?: number;
  op_order: number;
  op_id: string;
  table: TableName;
  target: string;
  local: Record<string, unknown>;
  server: Record<string, unknown>;
  before: Record<string, unknown> | null;
  created_at: number;
}

export interface MerchantRule {
  merchant: string;
  category_id: string;
  category_name: string;
  updated_at: number;
}

export interface AppSettings {
  openQuickOnLaunch: boolean;
  hapticOnSave: boolean;
  closeToTray: boolean;
  globalShortcutEnabled: boolean;
  includeNotesInAi: boolean;
}

export interface ServerConfig {
  ai_enabled: boolean;
  ocr_enabled: boolean;
  version: string;
  max_upload_bytes: number;
  max_avatar_bytes: number;
}

/** API wire format for a sync record. */
export interface RemoteRecord {
  table: TableName;
  [key: string]: unknown;
}

export interface PushOpPayload {
  op_id: string;
  table: TableName;
  action: 'upsert';
  base_rev: number;
  data: Record<string, unknown>;
}

export type PushResult =
  | { status: 'ok'; rev: number; seq: number }
  | { status: 'conflict'; server: Record<string, unknown> }
  | { status: 'error'; code: string; message: string };

export type Scope = { type: 'total' } | { type: 'ledger'; ledgerId: string };

export type PeriodPreset = 'week' | 'month' | 'year' | 'all' | 'custom';

export interface CustomRange {
  start: string;
  end: string;
}
