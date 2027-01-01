import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, ReceiptText, Search } from 'lucide-react';
import {
  addMonths,
  formatDayHeader,
  formatMonthDay,
  formatMonthTitle,
  startOfMonth,
  weekdayLabel,
} from '../core/date';
import { formatYuan } from '../core/money';
import { errorText } from '../core/api';
import { groupByDay, totalsOf } from '../core/stats';
import type { Category, Txn } from '../core/types';
import { deleteTxn, restoreTxn } from '../db/repo';
import { useAppStore } from '../store/appStore';
import {
  categoryLookup,
  useCategories,
  useGroup,
  useLedgers,
  useTxns,
} from '../hooks/useCore';
import { Avatar, CategoryIcon } from '../components/Icon';
import { LedgerCapsules } from '../components/LedgerCapsules';
import { TxnDetailContent, TxnDetailPanel } from '../components/DetailPanel';
import { EmptyState, Overlay } from '../components/Ui';

function SwipeRow({
  children,
  onDelete,
  className = '',
}: {
  children: React.ReactNode;
  onDelete: () => void;
  className?: string;
}) {
  const [offset, setOffset] = useState(0);
  const drag = useRef<{ x: number; y: number; active: boolean; moved: boolean } | null>(null);
  const MAX = 88;
  const open = offset < 0;

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    drag.current = { x: e.clientX, y: e.clientY, active: false, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        drag.current = null;
        return;
      }
      if (Math.abs(dx) > 8) d.active = true;
      else return;
    }
    d.moved = true;
    const base = open ? -MAX : 0;
    setOffset(Math.max(-MAX, Math.min(0, base + dx)));
  };
  const finish = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    setOffset((cur) => (cur < -MAX / 2 ? -MAX : 0));
  };

  return (
    <div className={`swipe-row ${className}`}>
      <button type="button" className="swipe-delete" aria-label="删除这笔账单" tabIndex={open ? 0 : -1} onClick={onDelete}>
        删除
      </button>
      <div
        className="swipe-front"
        style={{ transform: `translateX(${offset}px)`, transition: drag.current?.active ? 'none' : 'transform .2s ease' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        onClickCapture={(e) => {
          if (open) {
            e.stopPropagation();
            e.preventDefault();
            setOffset(0);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

function TxnRow({
  txn,
  cat,
  selected,
  onOpen,
  onDelete,
}: {
  txn: Txn;
  cat?: Category;
  selected: boolean;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const isSplit = !!txn.split;
  return (
    <SwipeRow onDelete={onDelete} className={selected ? 'is-selected' : ''}>
      <button type="button" className={`txn-row ${selected ? 'is-selected' : ''}`} onClick={onOpen} data-txn-id={txn.id}>
        <CategoryIcon icon={cat?.icon} name={cat?.name} size={42} tone={txn.kind} active />
        <span className="txn-main">
          <span className="txn-title">
            {cat?.name ?? '未分类'}
            {txn.source === 'ocr' && <span className="txn-tag">图片</span>}
            {txn.source === 'import' && <span className="txn-tag">导入</span>}
            {isSplit && <span className="txn-tag txn-tag-split">平摊</span>}
          </span>
          <span className="txn-sub">{txn.note || (txn.kind === 'expense' ? '支出' : '收入')}</span>
        </span>
        <span className={`txn-amount ${txn.kind}`}>
          {txn.kind === 'expense' ? '-' : '+'}
          {formatYuan(txn.amount_cents)}
        </span>
      </button>
    </SwipeRow>
  );
}

export function Home() {
  const today = useAppStore((s) => s.today);
  const isDesktop = useAppStore((s) => s.isDesktop);
  const user = useAppStore((s) => s.user);
  const homeScope = useAppStore((s) => s.ui.homeScope);
  const homeMonth = useAppStore((s) => s.ui.homeMonth);
  const setHomeScope = useAppStore((s) => s.setHomeScope);
  const setHomeMonth = useAppStore((s) => s.setHomeMonth);
  const detailTxnId = useAppStore((s) => s.ui.detailTxnId);
  const setDetail = useAppStore((s) => s.setDetail);
  const setSearchOpen = useAppStore((s) => s.setSearchOpen);
  const openQuick = useAppStore((s) => s.openQuick);
  const pushToast = useAppStore((s) => s.pushToast);

  const txns = useTxns();
  const categories = useCategories();
  const ledgers = useLedgers();
  const group = useGroup();

  const currentMonth = today.slice(0, 7);
  const monthKey = homeMonth && /^\d{4}-\d{2}$/.test(homeMonth) ? homeMonth : currentMonth;
  const anchor = `${monthKey}-01`;
  const monthTitle = formatMonthTitle(anchor);
  const nextMonth = addMonths(startOfMonth(anchor), 1).slice(0, 7);
  const canGoNext = nextMonth <= currentMonth;

  const catMap = useMemo(() => categoryLookup(categories), [categories]);
  const activeLedgers = ledgers.filter((l) => !l.deleted);
  const scopeLedger = activeLedgers.find((l) => l.id === homeScope);
  const effectiveScope = homeScope === 'total' || scopeLedger ? homeScope : 'total';
  const ownLedgers = activeLedgers.filter((l) => l.owner_id === user?.id);
  const ownLedger = ownLedgers.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))[0];

  const isTotal = effectiveScope === 'total';
  const isMine = !isTotal && scopeLedger?.owner_id === user?.id;
  const readOnly = !isMine;

  const scoped = useMemo(
    () => txns.filter((t) => !t.deleted && (effectiveScope === 'total' || t.ledger_id === effectiveScope)),
    [txns, effectiveScope],
  );
  const monthRows = useMemo(() => scoped.filter((t) => t.day.slice(0, 7) === monthKey), [scoped, monthKey]);
  const groups = useMemo(() => groupByDay(monthRows), [monthRows]);
  const sums = useMemo(() => totalsOf(monthRows), [monthRows]);

  const title = isTotal ? group?.name ?? '总账本' : scopeLedger?.name ?? '账本';
  const displayAvatar = isTotal ? group?.avatar ?? '🏡' : scopeLedger?.avatar ?? '📒';
  const eyebrow = isTotal ? '总账本' : isMine ? '我的账本' : '共享账本';

  const goMonth = (delta: number) => {
    const next = addMonths(startOfMonth(anchor), delta).slice(0, 7);
    setHomeMonth(next === currentMonth ? null : next);
  };

  // Desktop: keep a sensible row selected so the right detail column is useful.
  const firstId = groups[0]?.items[0]?.id ?? null;
  const detailInList = !!detailTxnId && monthRows.some((t) => t.id === detailTxnId);
  useEffect(() => {
    if (!isDesktop) return;
    if (!detailTxnId || !detailInList) {
      if (firstId !== detailTxnId) setDetail(firstId);
    }
  }, [isDesktop, detailTxnId, detailInList, firstId, setDetail, effectiveScope, monthKey]);

  const onSwipeDelete = async (txn: Txn) => {
    try {
      const snapshot = { ...txn };
      await deleteTxn(txn.id);
      if (detailTxnId === txn.id) setDetail(null);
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
    }
  };

  const detailTxn = detailTxnId ? txns.find((t) => t.id === detailTxnId && !t.deleted) : undefined;

  const header = (
    <div className="home-head">
      <div className="home-head-row">
        <div className="home-title-wrap">
          <span className="eyebrow">{eyebrow}</span>
          <h1 className="page-title home-title">
            {title}
            {readOnly && <span className="readonly-tag">只读</span>}
          </h1>
        </div>
        <div className="home-head-actions">
          <button type="button" className="icon-btn home-search-btn" aria-label="搜索账单" onClick={() => setSearchOpen(true)}>
            <Search size={21} />
          </button>
          <Link to="/settings" className="home-avatar-link" aria-label="设置与个人资料">
            <Avatar value={displayAvatar} size={40} fallback="🏡" />
          </Link>
        </div>
      </div>

      <LedgerCapsules value={effectiveScope} onChange={setHomeScope} ledgers={ledgers} group={group} large />

      <button type="button" className="search-pill" onClick={() => setSearchOpen(true)}>
        <Search size={16} />
        <span>搜索账单、备注或分类</span>
        <kbd>/</kbd>
      </button>

      <div className="month-nav">
        <button type="button" className="icon-btn month-arrow" aria-label="上个月" onClick={() => goMonth(-1)}>
          <ChevronLeft size={22} />
        </button>
        <h2 className="month-title">{monthTitle}</h2>
        <button type="button" className="icon-btn month-arrow" aria-label="下个月" onClick={() => goMonth(1)} disabled={!canGoNext}>
          <ChevronRight size={22} />
        </button>
        {monthKey !== currentMonth && (
          <button type="button" className="month-today-btn" onClick={() => setHomeMonth(null)}>
            回到本月
          </button>
        )}
      </div>
    </div>
  );

  const summary = (
    <>
      <section className="summary-card" aria-label="本月收支概览">
        <div className="summary-card-glow summary-card-glow-a" />
        <div className="summary-card-glow summary-card-glow-b" />
        <div className="summary-top">
          <span className="summary-label">总支出</span>
          <span className="summary-count">{sums.count} 笔</span>
        </div>
        <div className="summary-expense">{formatYuan(sums.expense)}</div>
        <div className="summary-split">
          <div className="summary-sub">
            <span className="summary-sub-label">收入</span>
            <strong>{formatYuan(sums.income)}</strong>
          </div>
          <div className="summary-sub">
            <span className="summary-sub-label">结余</span>
            <strong className={sums.balance < 0 ? 'is-neg' : ''}>{formatYuan(sums.balance, { sign: 'always' })}</strong>
          </div>
          <div className="summary-sub summary-sub-right">
            <span className="summary-sub-label">
              {isTotal ? `${activeLedgers.length} 本账本合计` : isMine ? '我的账本' : `${title}`}
            </span>
          </div>
        </div>
      </section>

      {readOnly && (
        <div className="readonly-strip">
          <span>
            {isTotal ? '总账本为只读汇总' : `「${title}」为只读`}，点 ＋ 记一笔会存入
            <strong>{ownLedger ? `「${ownLedger.name}」` : '我的账本'}</strong>。
          </span>
        </div>
      )}
    </>
  );

  const list = (
    <div className="day-list">
      {groups.map((g) => (
        <section key={g.day} className="day-group" aria-label={formatMonthDay(g.day)}>
          <div className="day-head">
            <div className="day-head-left">
              <span className="day-date">{formatMonthDay(g.day)}</span>
              <span className="day-week">{weekdayLabel(g.day)}</span>
              {g.day === today && <span className="day-today">今天</span>}
            </div>
            <div className="day-head-right">
              {g.expense > 0 && <span>支 {formatYuan(g.expense)}</span>}
              {g.income > 0 && <span className="is-income">收 {formatYuan(g.income)}</span>}
            </div>
          </div>
          <div className="day-card">
            {g.items.map((t) => (
              <TxnRow
                key={t.id}
                txn={t}
                cat={catMap.get(t.category_id)}
                selected={detailTxnId === t.id}
                onOpen={() => setDetail(t.id)}
                onDelete={() => void onSwipeDelete(t)}
              />
            ))}
          </div>
        </section>
      ))}
      {groups.length === 0 && (
        <div className="card home-empty-card">
          <EmptyState
            icon={<ReceiptText size={30} strokeWidth={1.6} />}
            title={monthKey === currentMonth ? '这个月还没有账单' : `${monthTitle}没有账单`}
            hint={
              readOnly
                ? `点下方按钮记一笔，会存入${ownLedger ? `「${ownLedger.name}」` : '我的账本'}。`
                : '点下方按钮或右下角 ＋，几秒就能记好一笔。'
            }
            action={
              <button type="button" className="btn btn-primary" onClick={() => openQuick()}>
                <Plus size={18} /> 记一笔
              </button>
            }
          />
        </div>
      )}
      {groups.length > 0 && <div className="list-foot">已显示 {monthTitle} 全部 {groups.length} 天 · {sums.count} 笔</div>}
    </div>
  );

  const detailColumn = (
    <aside className="home-detail" aria-label="账单详情">
      <TxnDetailPanel txnId={detailTxnId} onClose={isDesktop ? undefined : () => setDetail(null)} />
    </aside>
  );

  return (
    <div className={`home ${isDesktop ? 'is-desktop' : 'is-mobile'}`} data-testid="home-page">
      <div className="home-main">
        {header}
        {summary}
        {list}
      </div>
      {isDesktop && detailColumn}

      {!isDesktop && detailTxn && (
        <Overlay open onClose={() => setDetail(null)} variant="sheet" className="detail-sheet">
          <div className="sheet-handle" />
          <div className="detail-sheet-head">
            <span>账单详情</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDetail(null)}>
              关闭
            </button>
          </div>
          <TxnDetailContent txn={detailTxn} compact />
        </Overlay>
      )}
    </div>
  );
}

export { formatDayHeader };
