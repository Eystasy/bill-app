import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { formatYuan } from '../core/money';
import type { Conflict } from '../core/types';
import { getDb, hasDb } from '../db/db';
import { useAppStore } from '../store/appStore';
import { resolveConflictKeepCloud, resolveConflictUseLocal } from '../sync/engine';
import { Overlay } from './Ui';
import { useCategories, useDbKey } from '../hooks/useCore';

const TABLE_LABEL: Record<string, string> = {
  txns: '账单',
  categories: '分类',
  ledgers: '账本',
  groups: '总账本',
};

const FIELD_LABEL: Record<string, string> = {
  amount_cents: '金额',
  split: '平摊份额',
  kind: '收支类型',
  category_id: '分类',
  note: '备注',
  day: '记账日期',
  occurred_at: '时间',
  deleted: '删除状态',
  ledger_id: '所属账本',
  source: '来源',
  name: '名称',
  icon: '图标',
  sort: '排序',
  is_split: '默认平摊',
  archived: '停用',
  avatar: '头像',
  owner_id: '所有者',
  id: 'ID',
};

const SHOW_FIELDS = [
  'amount_cents',
  'split',
  'kind',
  'category_id',
  'note',
  'day',
  'occurred_at',
  'deleted',
  'name',
  'icon',
  'sort',
  'is_split',
  'archived',
  'avatar',
];

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return (a ?? null) === (b ?? null);
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
  }
  return false;
}

function normalize(v: unknown): unknown {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    return Object.keys(o)
      .sort()
      .map((k) => [k, o[k]]);
  }
  return v;
}

function displayValue(field: string, value: unknown, ctx: DisplayCtx): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (field) {
    case 'amount_cents':
      return formatYuan(Number(value));
    case 'split': {
      if (!value || typeof value !== 'object') return '不平摊';
      const entries = Object.entries(value as Record<string, number>);
      if (entries.length === 0) return '不平摊';
      return entries.map(([id, cents]) => `${ctx.member(id)} ${formatYuan(cents)}`).join('，');
    }
    case 'category_id':
      return ctx.category(String(value));
    case 'ledger_id':
      return ctx.ledger(String(value));
    case 'deleted':
      return value ? '已删除' : '正常';
    case 'is_split':
      return value ? '开启' : '关闭';
    case 'archived':
      return value ? '已停用' : '使用中';
    case 'kind':
      return value === 'income' ? '收入' : '支出';
    case 'occurred_at': {
      const d = new Date(Number(value));
      return Number.isNaN(d.getTime()) ? String(value) : `${d.toLocaleDateString('zh-CN')} ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    }
    case 'avatar':
      return typeof value === 'string' && value.startsWith('data:') ? '（图片头像）' : String(value);
    case 'note':
      return String(value);
    default:
      return String(value);
  }
}

interface DisplayCtx {
  member: (id: string) => string;
  category: (id: string) => string;
  ledger: (id: string) => string;
}

export function ConflictDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const key = useDbKey();
  const conflicts =
    useLiveQuery(async () => {
      if (!hasDb()) return [] as Conflict[];
      return getDb().conflicts.orderBy('id').toArray();
    }, [key]) ?? [];
  const categories = useCategories();
  const members = useAppStore((s) => s.members);
  const ledgers = useLiveQuery(async () => (hasDb() ? getDb().ledgers.toArray() : []), [key]) ?? [];
  const pushToast = useAppStore((s) => s.pushToast);
  const [showDiff, setShowDiff] = useState(false);
  const [busy, setBusy] = useState(false);

  const conflict = conflicts[0];
  useEffect(() => {
    setShowDiff(false);
  }, [conflict?.id]);

  const ctx: DisplayCtx = useMemo(
    () => ({
      member: (id) => members.find((m) => m.id === id)?.display_name ?? '未知成员',
      category: (id) => categories.find((c) => c.id === id)?.name ?? '未知分类',
      ledger: (id) => ledgers.find((l) => l.id === id)?.name ?? '未知账本',
    }),
    [members, categories, ledgers],
  );

  if (!conflict) return null;

  const rows = SHOW_FIELDS.filter((f) => f in conflict.local || f in conflict.server).map((field) => ({
    field,
    label: FIELD_LABEL[field] ?? field,
    local: conflict.local[field],
    server: conflict.server[field],
    before: conflict.before ? conflict.before[field] : undefined,
    differs: !sameValue(conflict.local[field], conflict.server[field]),
  }));

  const run = async (fn: () => Promise<void>, message: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      pushToast(message, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '处理失败，请重试', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay open={open} onClose={onClose} variant="dialog" className="conflict-dialog">
      <div className="dialog-head">
        <div>
          <div className="dialog-eyebrow">同步冲突</div>
          <h3 className="dialog-title">
            {TABLE_LABEL[conflict.table] ?? '记录'} · {String(conflict.local.name ?? conflict.local.note ?? conflict.local.id ?? '').slice(0, 18) || '修改冲突'}
          </h3>
        </div>
        <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
          ✕
        </button>
      </div>
      <p className="conflict-lead">
        这台设备和云端分别修改了同一笔内容，且改到了同一处。请选择保留哪一边；其余设备会同步你的选择。
      </p>
      {conflicts.length > 1 && <div className="conflict-count">还有 {conflicts.length - 1} 处冲突待处理</div>}

      {!showDiff ? (
        <div className="conflict-grid">
          <section className="conflict-col">
            <h4>本机版本</h4>
            <dl>
              {rows
                .filter((r) => r.field !== 'deleted' || r.local)
                .map((r) => (
                  <div key={r.field} className="conflict-row">
                    <dt>{r.label}</dt>
                    <dd>{displayValue(r.field, r.local, ctx)}</dd>
                  </div>
                ))}
            </dl>
          </section>
          <section className="conflict-col is-server">
            <h4>云端版本</h4>
            <dl>
              {rows
                .filter((r) => r.field !== 'deleted' || r.server)
                .map((r) => (
                  <div key={r.field} className="conflict-row">
                    <dt>{r.label}</dt>
                    <dd>{displayValue(r.field, r.server, ctx)}</dd>
                  </div>
                ))}
            </dl>
          </section>
        </div>
      ) : (
        <div className="conflict-diff">
          <div className="diff-head">
            <span>字段</span>
            <span>本机</span>
            <span>云端</span>
          </div>
          {rows.map((r) => (
            <div key={r.field} className={`diff-row ${r.differs ? 'is-diff' : ''}`}>
              <span className="diff-field">{r.label}</span>
              <span className="diff-local">{displayValue(r.field, r.local, ctx)}</span>
              <span className="diff-server">{displayValue(r.field, r.server, ctx)}</span>
            </div>
          ))}
          {rows.every((r) => !r.differs) && <div className="diff-empty">两个版本的内容完全一致。</div>}
        </div>
      )}

      <div className="conflict-actions">
        <button type="button" className="btn btn-ghost" onClick={() => setShowDiff((v) => !v)} disabled={busy}>
          {showDiff ? '收起差异' : '查看差异'}
        </button>
        <div className="conflict-actions-right">
          <button
            type="button"
            className="btn btn-outline"
            disabled={busy}
            onClick={() =>
              conflict.id !== undefined &&
              void run(async () => {
                await resolveConflictKeepCloud(conflict.id!);
                pushToast('已保留云端版本', 'success');
              }, '已保留云端版本')
            }
          >
            保留云端
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() =>
              conflict.id !== undefined && void run(() => resolveConflictUseLocal(conflict.id!), '已使用本机版本')
            }
          >
            使用本机
          </button>
        </div>
      </div>
    </Overlay>
  );
}
