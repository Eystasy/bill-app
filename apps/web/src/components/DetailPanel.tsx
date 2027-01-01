import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Pencil, ReceiptText, Trash } from 'lucide-react';
import { weekdayLabel as formatWeekday, formatTime } from '../core/date';
import { formatYuan } from '../core/money';
import type { Txn } from '../core/types';
import { deleteTxn, restoreTxn } from '../db/repo';
import { errorText } from '../core/api';
import { useAppStore } from '../store/appStore';
import { useCategories, useLedgers, useTxns } from '../hooks/useCore';
import { Avatar, CategoryIcon } from './Icon';
import { ConfirmDialog } from './Ui';

const SOURCE_LABEL: Record<Txn['source'], string> = {
  manual: '手动记账',
  ocr: '图片识别',
  import: '表格导入',
  shortcut: '快捷指令',
};

function fullDate(day: string): string {
  return `${Number(day.slice(0, 4))}年${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日 ${formatWeekday(day)}`;
}

export function TxnDetailContent({ txn, compact = false }: { txn: Txn; compact?: boolean }) {
  const categories = useCategories();
  const ledgers = useLedgers();
  const members = useAppStore((s) => s.members);
  const openQuick = useAppStore((s) => s.openQuick);
  const setDetail = useAppStore((s) => s.setDetail);
  const setAiOpen = useAppStore((s) => s.setAiOpen);
  const pushToast = useAppStore((s) => s.pushToast);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const cat = categories.find((c) => c.id === txn.category_id);
  const ledger = ledgers.find((l) => l.id === txn.ledger_id);
  const splitEntries = txn.split ? Object.entries(txn.split).sort((a, b) => b[1] - a[1]) : [];
  const memberName = (id: string) => members.find((m) => m.id === id)?.display_name ?? '成员';

  const onDelete = async () => {
    setBusy(true);
    try {
      const snapshot = { ...txn };
      await deleteTxn(txn.id);
      setConfirm(false);
      setDetail(null);
      pushToast('已移入回收站', 'info', {
        label: '撤销',
        onAction: () => {
          void restoreTxn(snapshot.id)
            .then(() => pushToast('已恢复这笔账单', 'success'))
            .catch((err) => pushToast(errorText(err, '恢复失败'), 'error'));
        },
      });
    } catch (err) {
      pushToast(errorText(err, '删除失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`detail-content ${compact ? 'is-compact' : ''}`} data-testid="txn-detail">
      <div className="detail-hero">
        <CategoryIcon icon={cat?.icon} name={cat?.name} size={58} tone={txn.kind} active />
        <div className="detail-hero-main">
          <div className="detail-cat">{cat ? cat.name : '未分类'}</div>
          <div className={`detail-amount ${txn.kind}`}>
            {txn.kind === 'expense' ? '-' : '+'}
            {formatYuan(txn.amount_cents)}
          </div>
        </div>
      </div>
      {txn.note && <div className="detail-note">{txn.note}</div>}

      <dl className="detail-rows">
        <div className="detail-row">
          <dt>类型</dt>
          <dd>
            <span className={`pill pill-${txn.kind}`}>{txn.kind === 'expense' ? '支出' : '收入'}</span>
          </dd>
        </div>
        <div className="detail-row">
          <dt>账本</dt>
          <dd>
            <span className="inline-avatar">
              <Avatar value={ledger?.avatar} size={22} fallback="📒" /> {ledger?.name ?? '已删除的账本'}
            </span>
          </dd>
        </div>
        <div className="detail-row">
          <dt>日期</dt>
          <dd>
            {fullDate(txn.day)}
            <span className="detail-sub"> · {formatTime(txn.occurred_at)}</span>
          </dd>
        </div>
        <div className="detail-row">
          <dt>来源</dt>
          <dd>{SOURCE_LABEL[txn.source] ?? '手动记账'}{txn.source === 'ocr' ? '（已人工确认）' : ''}</dd>
        </div>
        {txn.split && splitEntries.length > 0 && (
          <div className="detail-row detail-row-col">
            <dt>平摊</dt>
            <dd>
              <div className="detail-split">
                {splitEntries.map(([id, cents]) => (
                  <div key={id} className="detail-split-row">
                    <span>{memberName(id)}</span>
                    <strong>{formatYuan(cents)}</strong>
                  </div>
                ))}
                <div className="detail-split-sum">
                  <span>合计（= 账单金额）</span>
                  <strong>{formatYuan(splitEntries.reduce((a, [, v]) => a + v, 0))}</strong>
                </div>
              </div>
            </dd>
          </div>
        )}
      </dl>

      <div className="detail-actions">
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => {
            setDetail(null);
            navigate('/stats');
            setAiOpen(true, { preset: 'overview' });
          }}
          title="打开统计页的 AI 分析"
        >
          ✦ 去分析
        </button>
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => {
            setDetail(null);
            openQuick({ editId: txn.id });
          }}
        >
          <Pencil size={15} /> 编辑
        </button>
        <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirm(true)}>
          <Trash size={15} /> 删除
        </button>
      </div>

      <ConfirmDialog
        open={confirm}
        title="删除这笔账单？"
        message={
          <>
            将把 <strong>{cat?.name ?? '未分类'} {formatYuan(txn.amount_cents)}</strong> 移入回收站，可在“回收站”中恢复。其他设备也会同步删除。
          </>
        }
        confirmLabel="删除"
        danger
        busy={busy}
        onCancel={() => setConfirm(false)}
        onConfirm={() => void onDelete()}
      />
    </div>
  );
}

export function TxnDetailPanel({ txnId, onClose }: { txnId: string | null; onClose?: () => void }) {
  const txns = useTxns();
  const txn = txnId ? txns.find((t) => t.id === txnId) : undefined;

  if (!txn) {
    return (
      <div className="detail-empty">
        <div className="detail-empty-icon">
          <ReceiptText size={30} strokeWidth={1.6} />
        </div>
        <strong>选择一笔账单</strong>
        <p>点击左侧任意一笔账单，在这里查看金额、分类、平摊份额与记账时间。</p>
        <div className="detail-empty-tips">
          <span>小提示</span>
          <ul>
            <li>按 <kbd>N</kbd> 随时记一笔</li>
            <li>按 <kbd>/</kbd> 搜索备注、分类或金额</li>
            <li>左滑账单可快速删除</li>
          </ul>
          <Link to="/stats" className="detail-empty-link">
            查看本月统计 →
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="detail-panel-body">
      <div className="detail-head">
        <span>账单详情</span>
        {onClose && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            关闭
          </button>
        )}
      </div>
      <TxnDetailContent txn={txn} />
    </div>
  );
}

export { formatWeekday };
