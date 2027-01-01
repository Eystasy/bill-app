import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { RotateCcw, Trash } from 'lucide-react';
import { errorText } from '../core/api';
import { formatMonthDay, weekdayLabel } from '../core/date';
import { formatYuan } from '../core/money';
import type { Txn } from '../core/types';
import { purgeTxns, restoreTxn } from '../db/repo';
import { useAppStore } from '../store/appStore';
import { categoryLookup, useCategories, useLedgers, useTxns } from '../hooks/useCore';
import { CategoryIcon, Spinner } from '../components/Icon';
import { ConfirmDialog, EmptyState } from '../components/Ui';

export function TrashPage() {
  const txns = useTxns();
  const categories = useCategories();
  const ledgers = useLedgers();
  const user = useAppStore((s) => s.user);
  const today = useAppStore((s) => s.today);
  const pushToast = useAppStore((s) => s.pushToast);
  const [busyId, setBusyId] = useState<string | null>(null);

  /** 待确认彻底删除的账单 id */
  const [purging, setPurging] = useState<string[] | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);

  const catMap = useMemo(() => categoryLookup(categories), [categories]);
  const deleted = useMemo(
    () =>
      txns
        .filter((t) => t.deleted === 1)
        .sort((a, b) => b.day.localeCompare(a.day) || b.occurred_at - a.occurred_at),
    [txns],
  );
  const ownLedgerIds = useMemo(
    () => new Set(ledgers.filter((l) => l.owner_id === user?.id && !l.deleted).map((l) => l.id)),
    [ledgers, user?.id],
  );
  const ledgerName = (id: string) => ledgers.find((l) => l.id === id)?.name ?? '账本';

  const restore = async (t: Txn) => {
    if (busyId) return;
    setBusyId(t.id);
    try {
      await restoreTxn(t.id);
      pushToast(`已恢复：${catMap.get(t.category_id)?.name ?? '账单'} ${formatYuan(t.amount_cents)}`, 'success');
    } catch (err) {
      pushToast(errorText(err, '恢复失败，请重试'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const mineIds = deleted.filter((t) => ownLedgerIds.has(t.ledger_id)).map((t) => t.id);

  const purge = async () => {
    if (!purging || purgeBusy) return;
    setPurgeBusy(true);
    try {
      await purgeTxns(purging);
      pushToast(`已彻底删除 ${purging.length} 笔账单`, 'success');
      setPurging(null);
    } catch (err) {
      pushToast(errorText(err, '删除失败，请重试'), 'error');
    } finally {
      setPurgeBusy(false);
    }
  };

  const expiry = (t: Txn) => {
    if (!t.purge_at) return '';
    const hours = Math.ceil((t.purge_at - Date.now()) / 3_600_000);
    return hours > 0 ? ` · ${hours} 小时后自动删除` : ' · 即将自动删除';
  };

  return (
    <div className="page trash-page" data-testid="trash-page">
      <div className="home-head">
        <div className="home-head-row">
          <div className="home-title-wrap">
            <span className="eyebrow">删除的账单不会立刻消失</span>
            <h1 className="page-title">回收站</h1>
          </div>
        </div>
        <p className="page-lead">
          删除的账单默认在这里保留 72 小时，期间可以恢复到原来的账本和日期，之后自动彻底删除。彻底删除的账单无法恢复。
        </p>
      </div>

      {deleted.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Trash size={28} strokeWidth={1.6} />}
            title="回收站是空的"
            hint="在账单列表左滑删除，或在账单详情里点“删除”，都可以在这里找回。"
            action={
              <Link to="/" className="btn btn-outline">
                回到账单
              </Link>
            }
          />
        </div>
      ) : (
        <div className="card trash-card">
          <div className="trash-head">
            <span>共 {deleted.length} 笔已删除账单</span>
            <span>仅本人账本的账单可以操作</span>
            {mineIds.length > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPurging(mineIds)}>
                清空回收站
              </button>
            )}
          </div>
          <ul className="trash-list">
            {deleted.map((t) => {
              const cat = catMap.get(t.category_id);
              const mine = ownLedgerIds.has(t.ledger_id);
              return (
                <li key={t.id} className="trash-row">
                  <CategoryIcon icon={cat?.icon} name={cat?.name} size={42} tone={t.kind} />
                  <div className="trash-main">
                    <strong>
                      {cat?.name ?? '未分类'}
                      {t.note ? <em> · {t.note}</em> : null}
                    </strong>
                    <span>
                      {formatMonthDay(t.day)} {weekdayLabel(t.day)}
                      {t.day === today ? '（今天）' : ''} · {ledgerName(t.ledger_id)}
                      {!mine ? ' · 只读' : ''}
                      {expiry(t)}
                    </span>
                  </div>
                  <div className={`trash-amount ${t.kind}`}>
                    {t.kind === 'expense' ? '-' : '+'}
                    {formatYuan(t.amount_cents)}
                  </div>
                  {mine ? (
                    <div className="trash-actions">
                    <button
                      type="button"
                      className="btn btn-outline btn-sm trash-restore"
                      disabled={busyId === t.id}
                      onClick={() => void restore(t)}
                    >
                      {busyId === t.id ? <Spinner size={14} /> : <RotateCcw size={15} />} 恢复
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPurging([t.id])}>
                      彻底删除
                    </button>
                    </div>
                  ) : (
                    <span className="trash-readonly">他人账本</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <ConfirmDialog
        open={purging !== null}
        title="彻底删除账单？"
        message={`将彻底删除 ${purging?.length ?? 0} 笔账单，删除后无法恢复。`}
        confirmLabel="彻底删除"
        danger
        busy={purgeBusy}
        onConfirm={() => void purge()}
        onCancel={() => setPurging(null)}
      />
    </div>
  );
}

export default TrashPage;
