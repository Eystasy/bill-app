import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Sparkles } from 'lucide-react';
import {
  diffDays,
  formatMonthDay,
  isValidDay,
  periodWindow,
  shiftAnchor,
  type PeriodWindow,
} from '../core/date';
import { formatYuan } from '../core/money';
import {
  buildBuckets,
  categoryMap,
  compare,
  compareBadge,
  compareTone,
  dailyAverage,
  memberStats,
  splitViews,
  totalsInRange,
  totalsOf,
  type CompareStatus,
} from '../core/stats';
import { settle } from '../core/split';
import type { Category, CustomRange, Ledger, Member, PeriodPreset, Txn } from '../core/types';
import { useAppStore } from '../store/appStore';
import { categoryLookup, useCategories, useLedgers, useGroup, useTxns } from '../hooks/useCore';
import { Avatar, CategoryIcon } from '../components/Icon';
import { LedgerCapsules } from '../components/LedgerCapsules';
import { Segmented } from '../components/Ui';
import { DatePicker } from '../components/DatePicker';
import { PeriodSheet } from '../components/PeriodSheet';
import { BarChart, DONUT_COLORS, DonutChart, compactYuan } from '../components/Charts';
import { AiPanel } from '../components/AiPanel';

type Preset = PeriodPreset;
const PRESET_OPTIONS: { value: Preset; label: string }[] = [
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'year', label: '年' },
  { value: 'all', label: '全部' },
  { value: 'custom', label: '范围' },
];

function pctLabel(cur: number, prev: number): string | null {
  if (prev === 0) return null;
  const p = ((cur - prev) / prev) * 100;
  return `${p > 0 ? '+' : ''}${Math.round(p)}%`;
}

function deltaLine(cur: number, prev: number | undefined, prevLabel: string | null | undefined, noun: string): string {
  if (prev === undefined) return '暂无可比周期';
  const d = cur - prev;
  const base = prevLabel ? `较${prevLabel}` : '较上期同期';
  if (d === 0) return `${base}持平`;
  const pct = pctLabel(cur, prev);
  return `${base}${d > 0 ? '多' : '少'} ${formatYuan(Math.abs(d))}${pct ? `（${pct}）` : ''}${noun ? ` ${noun}` : ''}`;
}

function bucketDetailLabel(win: PeriodWindow, key: string): string {
  void win;
  return key;
}

export function Stats() {
  const today = useAppStore((s) => s.today);
  const user = useAppStore((s) => s.user);
  const members = useAppStore((s) => s.members);
  const aiEnabled = useAppStore((s) => s.aiEnabled);
  const statsScope = useAppStore((s) => s.ui.statsScope);
  const setStatsScope = useAppStore((s) => s.setStatsScope);
  const aiOpen = useAppStore((s) => s.ui.aiOpen);
  const setAiOpen = useAppStore((s) => s.setAiOpen);

  const txns = useTxns();
  const categories = useCategories();
  const ledgers = useLedgers();
  const group = useGroup();

  const [preset, setPreset] = useState<Preset>('month');
  const [anchor, setAnchor] = useState<string>(today);
  const [custom, setCustom] = useState<CustomRange>(() => ({ start: today, end: today }));
  const [picking, setPicking] = useState<'none' | 'period' | 'start' | 'end'>('none');
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const [activeBucket, setActiveBucket] = useState<string | null>(null);
  const [activeCat, setActiveCat] = useState<string | null>(null);

  useEffect(() => {
    setAnchor(today);
    setCustom((c) => (c.start === c.end && c.start !== today ? { start: today, end: today } : c));
  }, [today]);

  const activeLedgers = useMemo(() => ledgers.filter((l) => !l.deleted), [ledgers]);
  const scopeLedger = activeLedgers.find((l) => l.id === statsScope);
  const scope = statsScope === 'total' || scopeLedger ? statsScope : 'total';
  const isTotal = scope === 'total';
  const isMine = !isTotal && scopeLedger?.owner_id === user?.id;
  const readOnly = !isMine;
  const scopeName = isTotal ? group?.name ?? '总账本' : scopeLedger?.name ?? '账本';

  const win = useMemo<PeriodWindow>(() => periodWindow(preset, anchor, today, preset === 'custom' ? custom : undefined), [preset, anchor, today, custom]);

  const catMap = useMemo(() => categoryLookup(categories), [categories]);
  const activeCats = useMemo(() => categories.filter((c) => !c.deleted), [categories]);

  const scoped = useMemo(
    () => txns.filter((t) => !t.deleted && (isTotal || t.ledger_id === scope)),
    [txns, isTotal, scope],
  );

  const curRows = useMemo(() => {
    if (preset === 'all') return scoped;
    return scoped.filter((t) => t.day >= win.curStart && t.day <= win.curEnd);
  }, [scoped, preset, win.curStart, win.curEnd]);

  const inPrev = (t: Txn) => !!win.prevStart && !!win.prevEnd && t.day >= win.prevStart && t.day <= win.prevEnd;
  const prevRows = useMemo(
    () => (win.prevStart && win.prevEnd ? (preset === 'all' ? [] : scoped.filter(inPrev)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scoped, win.prevStart, win.prevEnd, preset],
  );

  const sums = useMemo(() => totalsOf(curRows), [curRows]);
  const prevSums = win.prevStart ? totalsOf(prevRows) : null;

  const buckets = useMemo(() => {
    const source = preset === 'all' ? scoped : curRows;
    return buildBuckets(win, kind, source);
  }, [win, kind, scoped, curRows, preset]);

  const selectedBucket = activeBucket ? buckets.find((b) => b.key === activeBucket) ?? null : null;
  const bucketTxns = useMemo(() => {
    if (!selectedBucket) return [];
    return curRows
      .filter((t) => t.kind === kind && t.day >= selectedBucket.start && t.day <= selectedBucket.end)
      .sort((a, b) => b.occurred_at - a.occurred_at);
  }, [curRows, selectedBucket, kind]);

  const avg = dailyAverage(win, kind === 'expense' ? sums.expense : sums.income);

  const expenseCompare = useMemo(
    () => compare(categoryMap(curRows, 'expense'), categoryMap(prevRows, 'expense')).filter((r) => r.cur > 0 || r.prev > 0),
    [curRows, prevRows],
  );
  const incomeCompare = useMemo(
    () => compare(categoryMap(curRows, 'income'), categoryMap(prevRows, 'income')).filter((r) => r.cur > 0 || r.prev > 0),
    [curRows, prevRows],
  );
  const compareRows = kind === 'expense' ? expenseCompare : incomeCompare;

  const donutSlices = useMemo(() => {
    const rows = compareRows.filter((r) => r.cur > 0).slice(0, 8);
    const totalTop = rows.reduce((a, r) => a + r.cur, 0);
    const total = sums[kind];
    const slices = rows.map((r, i) => ({
      id: r.id,
      label: catMap.get(r.id)?.name ?? '未分类',
      value: r.cur,
      color: DONUT_COLORS[i % DONUT_COLORS.length],
    }));
    if (total > totalTop) {
      slices.push({ id: '__other', label: '其他', value: total - totalTop, color: '#dbcac7' });
    }
    return slices;
  }, [compareRows, sums, kind, catMap]);

  const donutActive = activeCat && donutSlices.some((s) => s.id === activeCat) ? activeCat : null;

  // ---- total-ledger-only: member comparison + split settlement ----
  const ownerByLedger = useMemo(() => new Map(activeLedgers.map((l) => [l.id, l.owner_id])), [activeLedgers]);
  const memberIds = useMemo(() => (members.length ? members.map((m) => m.id) : user ? [user.id] : []), [members, user]);
  const mStats = useMemo(() => memberStats(curRows, memberIds, ownerByLedger), [curRows, memberIds, ownerByLedger]);
  const nameOf = (id: string) => members.find((m) => m.id === id)?.display_name ?? (id === user?.id ? '我' : '成员');
  const avatarOf = (id: string) => members.find((m) => m.id === id)?.avatar ?? null;
  const splitData = useMemo(() => {
    const period = txns.filter((t) => !t.deleted && (preset === 'all' || (t.day >= win.curStart && t.day <= win.curEnd)));
    const rows = period.filter((t) => t.kind === 'expense' && t.split && Object.keys(t.split).length > 0);
    const views = splitViews(period, ownerByLedger, memberIds);
    const settlements = settle(
      rows.map((t) => ({ payer: ownerByLedger.get(t.ledger_id) ?? '', amount: t.amount_cents, split: t.split as Record<string, number> })),
    );
    return { rows, views, settlements };
  }, [txns, preset, win.curStart, win.curEnd, ownerByLedger, memberIds]);

  const periodIsNow = (() => {
    if (preset === 'custom') return win.isOngoing || win.isFuture;
    if (preset === 'all') return true;
    return win.isOngoing;
  })();

  const step = (dir: -1 | 1) => {
    if (preset === 'all') return;
    if (preset === 'custom') {
      const len = Math.max(1, diffDays(custom.start, custom.end) + 1);
      const ns = shiftDay(custom.start, dir * len);
      const ne = shiftDay(custom.end, dir * len);
      setCustom({ start: ns, end: ne });
      return;
    }
    setAnchor((a) => shiftAnchor(preset, a, dir));
  };

  const backToNow = () => {
    setAnchor(today);
    if (preset === 'custom') setCustom({ start: today, end: today });
  };

  const changePreset = (p: Preset) => {
    setPreset(p);
    setActiveBucket(null);
    setActiveCat(null);
  };

  const changeScope = (s: string) => {
    setStatsScope(s);
    setActiveBucket(null);
    setActiveCat(null);
  };

  const openAi = () => {
    if (!aiEnabled) return;
    setAiOpen(true, { preset: 'overview' });
  };

  const maxMember = Math.max(1, ...mStats.flatMap((m) => [m.paid, m.owed]));

  return (
    <div className="page stats-page" data-testid="stats-page">
      <div className="home-head stats-head">
        <div className="home-head-row">
          <div className="home-title-wrap">
            <span className="eyebrow">统计 · {isTotal ? '总账本' : isMine ? '我的账本' : '共享账本'}</span>
            <h1 className="page-title">
              收支统计
              {readOnly && <span className="readonly-tag">只读</span>}
            </h1>
          </div>
          {aiEnabled && (
            <button type="button" className="btn btn-ai-soft stats-ai-btn" onClick={openAi}>
              <Sparkles size={16} /> AI 分析
            </button>
          )}
        </div>
        <LedgerCapsules value={scope} onChange={changeScope} ledgers={ledgers} group={group} />
      </div>

      <section className="stats-controls card">
        <Segmented value={preset} options={PRESET_OPTIONS} onChange={changePreset} className="stats-presets" size="sm" />
        <div className="period-nav">
          <button type="button" className="icon-btn" aria-label="上一周期" onClick={() => step(-1)} disabled={preset === 'all'}>
            <ChevronLeft size={20} />
          </button>
          <div className="period-label">
            <button type="button" className="period-label-btn" disabled={preset === 'all' || preset === 'custom'} onClick={() => setPicking('period')}>
              <strong>{win.label}{preset !== 'all' && preset !== 'custom' ? ' ▾' : ''}</strong>
            </button>
            <span>
              {preset === 'all'
                ? '统计全部账单'
                : win.isFuture
                  ? '未来周期 · 暂无数据'
                  : win.isOngoing
                    ? `进行中 · 已过 ${win.elapsedDays}/${win.totalDays} 天`
                    : `${formatMonthDay(win.fullStart, win.fullStart.slice(0, 4) !== today.slice(0, 4))} – ${formatMonthDay(win.fullEnd, win.fullEnd.slice(0, 4) !== today.slice(0, 4))} · 已结束`}
            </span>
          </div>
          <button type="button" className="icon-btn" aria-label="下一周期" onClick={() => step(1)} disabled={preset === 'all'}>
            <ChevronRight size={20} />
          </button>
          {!periodIsNow && preset !== 'all' && (
            <button type="button" className="btn btn-ghost btn-sm period-now" onClick={backToNow}>
              回到当前
            </button>
          )}
        </div>
        {(preset === 'custom' || preset === 'all') && (() => {
          const first = scoped.reduce((a, t) => (t.day < a ? t.day : a), today);
          const range = preset === 'custom' ? custom : { start: first, end: today };
          const open = (which: 'start' | 'end') => {
            if (preset === 'all') {
              setCustom(range);
              changePreset('custom');
            }
            setPicking(which);
          };
          return (
            <div className="range-btns">
              <button type="button" onClick={() => open('start')}>{range.start.replace(/-/g, '/')} ▾</button>
              <span>~</span>
              <button type="button" onClick={() => open('end')}>{range.end.replace(/-/g, '/')} ▾</button>
            </div>
          );
        })()}
        {picking === 'period' && (preset === 'month' || preset === 'year') && (
          <PeriodSheet
            mode={preset}
            anchor={anchor}
            today={today}
            firstDay={scoped.reduce((a, t) => (t.day < a ? t.day : a), today)}
            onClose={() => setPicking('none')}
            onPick={(d) => {
              setAnchor(d);
              setPicking('none');
            }}
          />
        )}
        {(picking === 'start' || picking === 'end' || (picking === 'period' && preset === 'week')) && (
          <DatePicker
            day={picking === 'start' ? custom.start : picking === 'end' ? custom.end : anchor}
            onClose={() => setPicking('none')}
            onConfirm={(v) => {
              if (picking === 'start') setCustom((c) => ({ start: v, end: v > c.end ? v : c.end }));
              else if (picking === 'end') setCustom((c) => ({ start: v < c.start ? v : c.start, end: v }));
              else setAnchor(v);
              setPicking('none');
            }}
          />
        )}
        {win.prevStart && win.prevEnd && (
          <div className="stats-compare-note">
            对比周期：<strong>{win.prevLabel ?? `${formatMonthDay(win.prevStart)}–${formatMonthDay(win.prevEnd)}`}</strong>
            <span>
              （{formatMonthDay(win.prevStart)} – {formatMonthDay(win.prevEnd)}）
            </span>
            {win.isOngoing && <em>进行中的周期只和上期相同天数比较</em>}
          </div>
        )}
      </section>

          <section className="card settle-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">本期平摊</h2>
                <p className="card-sub">全部账本合计</p>
              </div>
              <span className="card-side-note">
                <b className="split-total">{formatYuan(splitData.rows.reduce((a, t) => a + t.amount_cents, 0))}</b> 共 {splitData.rows.length} 笔
              </span>
            </div>
            {splitData.rows.length === 0 ? (
              <div className="chart-empty-block">本期没有开启平摊的支出。记账时点“平摊”或选择默认平摊的分类即可。</div>
            ) : (
              <>
                <div className="settle-box">
                  <h3 className="settle-subtitle">结算建议</h3>
                  {splitData.settlements.length === 0 ? (
                    <div className="settle-even">大家已付和应摊正好相等，本期无需互相转账。</div>
                  ) : (
                    <ul className="settle-list">
                      {splitData.settlements.map((s) => (
                        <li key={`${s.from}-${s.to}`}>
                          <Avatar value={avatarOf(s.from)} size={28} fallback={nameOf(s.from).slice(0, 1)} />
                          <strong>{nameOf(s.from)}</strong>
                          <span className="settle-arrow">应给</span>
                          <Avatar value={avatarOf(s.to)} size={28} fallback={nameOf(s.to).slice(0, 1)} />
                          <strong>{nameOf(s.to)}</strong>
                          <b>{formatYuan(s.cents)}</b>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <details className="split-details">
                <summary>查看平摊明细</summary>
                <ul className="split-views">
                  {splitData.views.map((v) => {
                    const cat = catMap.get(v.txn.category_id);
                    return (
                      <li key={v.txn.id}>
                        <div className="split-view-head">
                          <CategoryIcon icon={cat?.icon} name={cat?.name} size={34} tone="expense" />
                          <div className="split-view-title">
                            <strong>
                              {cat?.name ?? '未分类'}
                              {v.txn.note ? <em> · {v.txn.note}</em> : null}
                            </strong>
                            <span>
                              {formatMonthDay(v.txn.day)} · {nameOf(v.payer)} 付款 · {formatYuan(v.txn.amount_cents)}
                            </span>
                          </div>
                        </div>
                        <div className="split-view-shares">
                          {v.shares.map((s) => (
                            <span key={s.memberId} className="share-pill">
                              {nameOf(s.memberId)} {formatYuan(s.cents)}
                            </span>
                          ))}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                </details>
              </>
            )}
          </section>

      <section className="stats-summary" aria-label="周期汇总">
        <div className="stat-card stat-card-expense">
          <span className="stat-label">支出</span>
          <strong className="stat-value">{formatYuan(sums.expense)}</strong>
          <span className="stat-sub">{deltaLine(sums.expense, prevSums?.expense, win.prevLabel, '')}</span>
        </div>
        <div className="stat-card stat-card-income">
          <span className="stat-label">收入</span>
          <strong className="stat-value">{formatYuan(sums.income)}</strong>
          <span className="stat-sub">{deltaLine(sums.income, prevSums?.income, win.prevLabel, '')}</span>
        </div>
        <div className="stat-card stat-card-balance">
          <span className="stat-label">结余</span>
          <strong className={`stat-value ${sums.balance < 0 ? 'is-neg' : ''}`}>{formatYuan(sums.balance, { sign: 'always' })}</strong>
          <span className="stat-sub">
            {sums.count} 笔 · {preset === 'all' ? '全部账单' : `日均支出 ${formatYuan(avg)}`}
          </span>
        </div>
      </section>

      <section className="card chart-card">
        <div className="card-head">
          <div>
            <h2 className="card-title">{kind === 'expense' ? '支出' : '收入'}趋势</h2>
            <p className="card-sub">
              {preset === 'all'
                ? '按自然月汇总'
                : preset === 'year' || (preset === 'custom' && win.totalDays > 180)
                  ? '按自然月汇总，点击柱子看明细'
                  : preset === 'week' || preset === 'month'
                    ? '按天汇总，点击柱子看当天明细'
                    : win.totalDays > 45
                      ? '按 7 天一段汇总'
                      : '按天汇总'}
            </p>
          </div>
          <Segmented
            value={kind}
            onChange={(k) => {
              setKind(k);
              setActiveBucket(null);
              setActiveCat(null);
            }}
            size="sm"
            options={[
              { value: 'expense', label: '支出' },
              { value: 'income', label: '收入' },
            ]}
          />
        </div>
        <BarChart
          buckets={buckets}
          kind={kind}
          average={preset === 'all' || win.elapsedDays === 0 ? 0 : avg}
          activeKey={activeBucket}
          onSelect={(k) => setActiveBucket(k)}
          effectiveEnd={win.curEnd}
          effectiveStart={win.curStart}
        />
        {selectedBucket && (
          <div className="bucket-detail">
            <div className="bucket-detail-head">
              <div>
                <strong>{selectedBucket.fullLabel}</strong>
                <span>
                  {kind === 'expense' ? '支出' : '收入'} {formatYuan(kind === 'expense' ? selectedBucket.expense : selectedBucket.income)} ·{' '}
                  {bucketTxns.length} 笔
                </span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setActiveBucket(null)}>
                收起
              </button>
            </div>
            {bucketTxns.length === 0 ? (
              <div className="bucket-empty">这个区间还没有{kind === 'expense' ? '支出' : '收入'}记录</div>
            ) : (
              <ul className="bucket-list">
                {bucketTxns.slice(0, 12).map((t) => {
                  const cat = catMap.get(t.category_id);
                  return (
                    <li key={t.id}>
                      <CategoryIcon icon={cat?.icon} name={cat?.name} size={30} tone={t.kind} />
                      <span className="bucket-item-main">
                        <strong>{cat?.name ?? '未分类'}</strong>
                        <em>
                          {formatMonthDay(t.day)}
                          {t.note ? ` · ${t.note}` : ''}
                        </em>
                      </span>
                      <b>
                        {t.kind === 'expense' ? '-' : '+'}
                        {formatYuan(t.amount_cents)}
                      </b>
                    </li>
                  );
                })}
              </ul>
            )}
            {bucketTxns.length > 12 && <div className="bucket-more">仅显示前 12 笔，共 {bucketTxns.length} 笔</div>}
          </div>
        )}
      </section>

      <section className="card donut-card">
        <div className="card-head">
          <div>
            <h2 className="card-title">{kind === 'expense' ? '支出' : '收入'}构成</h2>
            <p className="card-sub">按分类占比 · 点环形图或下方分类可高亮</p>
          </div>
          <span className="card-side-note">共 {compareRows.filter((r) => r.cur > 0).length} 个分类</span>
        </div>
        {sums[kind] === 0 ? (
          <div className="chart-empty-block">这个周期还没有{kind === 'expense' ? '支出' : '收入'}记录</div>
        ) : (
          <div className="donut-layout">
            <DonutChart
              slices={donutSlices}
              total={sums[kind]}
              centerLabel={kind === 'expense' ? '总支出' : '总收入'}
              activeId={donutActive}
              onSelect={(id) => setActiveCat(id)}
            />
            <div className="donut-legend">
              {donutSlices.map((s) => {
                const pct = sums[kind] > 0 ? (s.value / sums[kind]) * 100 : 0;
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`legend-row ${donutActive === s.id ? 'is-active' : ''}`}
                    onClick={() => setActiveCat(donutActive === s.id ? null : s.id)}
                  >
                    <span className="legend-dot" style={{ background: s.color }} />
                    <span className="legend-name">{s.label}</span>
                    <span className="legend-bar">
                      <i style={{ width: `${Math.max(2, pct)}%`, background: s.color }} />
                    </span>
                    <span className="legend-pct">{pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%</span>
                    <span className="legend-val">{formatYuan(s.value)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <section className="card compare-card">
        <div className="card-head">
          <div>
            <h2 className="card-title">分类对比</h2>
            <p className="card-sub">
              {prevSums
                ? `本期与 ${win.prevLabel ?? '上期同期'} 逐项比较，金额按 元 展示`
                : '没有对比周期，仅展示本期各分类金额'}
            </p>
          </div>
        </div>
        {compareRows.length === 0 ? (
          <div className="chart-empty-block">暂无可对比的分类数据</div>
        ) : (
          <div className="compare-list">
            <div className="compare-row compare-row-head">
              <span>分类</span>
              <span>本期</span>
              <span>上期同期</span>
              <span>变化</span>
            </div>
            {compareRows.map((r) => {
              const cat = catMap.get(r.id);
              const badge = compareBadge(r);
              const tone = compareTone(kind, r.status as CompareStatus);
              const active = activeCat === r.id;
              return (
                <div key={r.id} className={`compare-row ${active ? 'is-active' : ''}`} onMouseEnter={() => setActiveCat(r.cur > 0 ? r.id : null)}>
                  <span className="compare-cat">
                    <CategoryIcon icon={cat?.icon} name={cat?.name} size={34} tone={kind} />
                    <span className="compare-cat-text">
                      <strong>{cat?.name ?? '未分类'}</strong>
                      <em>
                        占本期 {sums[kind] > 0 ? ((r.cur / sums[kind]) * 100).toFixed(1) : '0.0'}%
                        {cat?.deleted ? ' · 已停用' : ''}
                      </em>
                    </span>
                  </span>
                  <span className="compare-cur">{formatYuan(r.cur)}</span>
                  <span className="compare-prev">{r.prev > 0 ? formatYuan(r.prev) : '—'}</span>
                  <span className={`compare-badge tone-${tone}`}>
                    {badge.arrow && <i aria-hidden="true">{badge.arrow}</i>}
                    {badge.text}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {isTotal && (
        <>
          <section className="card members-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">成员对比</h2>
                <p className="card-sub">已付 = 从自己账本付出的支出；应摊 = 按平摊快照计算的消费份额</p>
              </div>
            </div>
            {curRows.length === 0 ? (
              <div className="chart-empty-block">本期还没有支出，暂时无法比较</div>
            ) : (
              <div className="member-bars">
                {mStats.map((m) => (
                  <div key={m.id} className="member-bar-row">
                    <div className="member-bar-head">
                      <Avatar value={avatarOf(m.id)} size={30} fallback={nameOf(m.id).slice(0, 1)} />
                      <strong>{nameOf(m.id)}</strong>
                      <span className={`member-net ${m.net > 0 ? 'is-pos' : m.net < 0 ? 'is-neg' : ''}`}>
                        {m.net > 0 ? `应收 ${formatYuan(m.net)}` : m.net < 0 ? `应付 ${formatYuan(-m.net)}` : '已结清'}
                      </span>
                    </div>
                    <div className="member-bar-line">
                      <span className="mb-label">已付</span>
                      <span className="mb-track">
                        <i className="mb-paid" style={{ width: `${(m.paid / maxMember) * 100}%` }} />
                      </span>
                      <b>{formatYuan(m.paid)}</b>
                    </div>
                    <div className="member-bar-line">
                      <span className="mb-label">应摊</span>
                      <span className="mb-track">
                        <i className="mb-owed" style={{ width: `${(m.owed / maxMember) * 100}%` }} />
                      </span>
                      <b>{formatYuan(m.owed)}</b>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

        </>
      )}

      {!isTotal && !readOnly && curRows.length === 0 && (
        <div className="stats-empty-note">
          本周期「{scopeName}」还没有记录，<Link to="/">去记一笔</Link>。
        </div>
      )}

      {aiEnabled && (
        <button type="button" className="fab fab-ai" aria-label="AI 分析" onClick={openAi} data-testid="ai-fab">
          <Sparkles size={25} strokeWidth={2.1} />
        </button>
      )}

      <AiPanel
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        scopeKey={scope}
        scopeName={scopeName}
        win={win}
        preset={preset}
        anchor={anchor}
        custom={custom}
      />
    </div>
  );
}

function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Helper kept for potential debugging of bucket keys.
export { bucketDetailLabel, compactYuan, totalsInRange };
export type { Category, Ledger, Member };
