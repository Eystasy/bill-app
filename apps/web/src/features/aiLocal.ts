import { addMonths, startOfMonth, type PeriodWindow } from '../core/date';
import { formatYuan } from '../core/money';
import { settle, splitSum, type SettleInput } from '../core/split';
import {
  categoryMap,
  compare,
  memberStats,
  totalsInRange,
  totalsOf,
  type TxnLike,
} from '../core/stats';
import type { Category, Ledger, Member, Txn } from '../core/types';

const FIXED_NAMES = ['房贷', '水电煤', '话费'];

function yuan(cents: number): number {
  return Math.round(cents) / 100;
}

export interface CategorySummaryRow {
  name: string;
  current: number;
  previous: number;
  delta: number;
  pct: number | null;
  status: string;
}

export interface LocalSummary {
  scope: string;
  scope_type: 'total' | 'ledger';
  period: Record<string, unknown>;
  currency: 'CNY';
  current: { expense: number; income: number; balance: number; count: number; daily_avg_expense: number };
  previous: { expense: number; income: number; balance: number; count: number } | null;
  top_movers: { up: Array<{ name: string; delta: number; pct: number | null }>; down: Array<{ name: string; delta: number; pct: number | null }> };
  categories: { expense: CategorySummaryRow[]; income: CategorySummaryRow[] };
  top_expenses: Array<{ day: string; category: string; amount: number; note?: string }>;
  members?: Array<{ name: string; paid: number; owed: number; net: number }>;
  splits?: {
    total: number;
    count: number;
    categories: Array<{ name: string; amount: number }>;
    settlements: Array<{ from: string; to: string; amount: number }>;
  };
  trend_12m?: Array<{ month: string; expense: number; income: number }>;
  forecast?: {
    sufficient: boolean;
    days_elapsed: number;
    total_days: number;
    projected_expense?: number;
    fixed?: number;
    variable_projected?: number;
    note?: string;
  };
}

export interface LocalSummaryInput {
  scopeKey: string;
  scopeName: string;
  win: PeriodWindow;
  today: string;
  txns: Txn[];
  categories: Category[];
  ledgers: Ledger[];
  members: Member[];
  includeNotes: boolean;
}

function catName(categories: Category[], id: string): string {
  return categories.find((c) => c.id === id)?.name ?? '未分类';
}

function compareRows(
  rows: TxnLike[],
  kind: 'expense' | 'income',
  categories: Category[],
): CategorySummaryRow[] {
  // categoryMap + compare need two separate windows; callers pass pre-split sets via buildRows.
  void rows;
  void kind;
  void categories;
  return [];
}

export function buildLocalSummary(input: LocalSummaryInput): LocalSummary {
  const { scopeKey, scopeName, win, today, txns, categories, ledgers, members, includeNotes } = input;
  const isTotal = scopeKey === 'total';
  const scoped = txns.filter((t) => !t.deleted && (isTotal || t.ledger_id === scopeKey));
  const inWin = (t: TxnLike, start: string, end: string) => t.day >= start && t.day <= end;
  const curRows = win.preset === 'all' ? scoped.filter((t) => !t.deleted) : scoped.filter((t) => inWin(t, win.curStart, win.curEnd));
  const prevRows = win.prevStart && win.prevEnd ? scoped.filter((t) => inWin(t, win.prevStart!, win.prevEnd!)) : [];

  const cur = totalsOf(curRows);
  const prev = win.prevStart ? totalsOf(prevRows) : null;

  const buildCat = (kind: 'expense' | 'income'): CategorySummaryRow[] => {
    const rows =
      win.prevStart && win.prevEnd
        ? compare(categoryMap(curRows, kind), categoryMap(prevRows, kind))
        : compare(categoryMap(curRows, kind), new Map());
    return rows
      .filter((r) => r.cur > 0 || r.prev > 0)
      .map((r) => ({
        name: catName(categories, r.id),
        current: yuan(r.cur),
        previous: yuan(r.prev),
        delta: yuan(r.delta),
        pct: r.pct === null ? null : Math.round(r.pct * 1000) / 10,
        status: r.status,
      }));
  };
  const expenseCats = buildCat('expense');
  const incomeCats = buildCat('income');

  const up = expenseCats
    .filter((r) => r.delta > 0)
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 3)
    .map((r) => ({ name: r.name, delta: r.delta, pct: r.pct }));
  const down = expenseCats
    .filter((r) => r.delta < 0)
    .sort((a, b) => a.delta - b.delta)
    .slice(0, 3)
    .map((r) => ({ name: r.name, delta: r.delta, pct: r.pct }));

  const top_expenses = curRows
    .filter((t) => t.kind === 'expense')
    .sort((a, b) => b.amount_cents - a.amount_cents)
    .slice(0, 10)
    .map((t) => ({
      day: t.day,
      category: catName(categories, t.category_id),
      amount: yuan(t.amount_cents),
      ...(includeNotes && t.note ? { note: t.note.slice(0, 40) } : {}),
    }));

  const summary: LocalSummary = {
    scope: scopeName,
    scope_type: isTotal ? 'total' : 'ledger',
    period: {
      preset: win.preset,
      label: win.label,
      start: win.curStart,
      end: win.curEnd,
      compare_label: win.prevLabel,
      compare_start: win.prevStart,
      compare_end: win.prevEnd,
      is_ongoing: win.isOngoing,
      elapsed_days: win.elapsedDays,
      total_days: win.totalDays,
      today,
    },
    currency: 'CNY',
    current: {
      expense: yuan(cur.expense),
      income: yuan(cur.income),
      balance: yuan(cur.balance),
      count: cur.count,
      daily_avg_expense: yuan(win.elapsedDays > 0 && win.preset !== 'all' ? Math.round(cur.expense / win.elapsedDays) : cur.expense),
    },
    previous: prev
      ? { expense: yuan(prev.expense), income: yuan(prev.income), balance: yuan(prev.balance), count: prev.count }
      : null,
    top_movers: { up, down },
    categories: { expense: expenseCats, income: incomeCats },
    top_expenses,
  };

  if (isTotal) {
    const ownerByLedger = new Map(ledgers.map((l) => [l.id, l.owner_id]));
    const stats = memberStats(curRows, members.map((m) => m.id), ownerByLedger);
    const mid = (id: string) => members.find((m) => m.id === id)?.display_name ?? '成员';
    summary.members = stats.map((s) => ({ name: mid(s.id), paid: yuan(s.paid), owed: yuan(s.owed), net: yuan(s.net) }));
    const splitInputs: SettleInput[] = curRows
      .filter((t) => t.kind === 'expense' && t.split && Object.keys(t.split).length > 0)
      .map((t) => ({ payer: ownerByLedger.get(t.ledger_id) ?? '', amount: t.amount_cents, split: t.split as Record<string, number> }));
    const splitByCat = new Map<string, number>();
    let splitTotal = 0;
    for (const t of curRows) {
      if (t.kind !== 'expense' || !t.split || Object.keys(t.split).length === 0) continue;
      splitTotal += t.amount_cents;
      const name = catName(categories, t.category_id);
      splitByCat.set(name, (splitByCat.get(name) ?? 0) + t.amount_cents);
    }
    summary.splits = {
      total: yuan(splitTotal),
      count: splitInputs.length,
      categories: [...splitByCat.entries()].map(([name, cents]) => ({ name, amount: yuan(cents) })).sort((a, b) => b.amount - a.amount),
      settlements: settle(splitInputs).map((s) => ({ from: mid(s.from), to: mid(s.to), amount: yuan(s.cents) })),
    };
  }

  if (win.preset === 'all') {
    const trend: Array<{ month: string; expense: number; income: number }> = [];
    for (let i = 11; i >= 0; i--) {
      const key = addMonths(startOfMonth(today), -i).slice(0, 7);
      const rows = scoped.filter((t) => !t.deleted && t.day.slice(0, 7) === key);
      const sums = totalsOf(rows);
      trend.push({ month: key, expense: yuan(sums.expense), income: yuan(sums.income) });
    }
    summary.trend_12m = trend;
  } else if (win.isOngoing && prev && win.elapsedDays > 0) {
    if (win.elapsedDays < 5) {
      summary.forecast = {
        sufficient: false,
        days_elapsed: win.elapsedDays,
        total_days: win.totalDays,
        note: '本期进行天数少于 5 天，样本不足，暂不预测。',
      };
    } else {
      // Previous FULL period (not the same-days comparison window).
      let prevFullStart: string;
      let prevFullEnd: string;
      if (win.preset === 'custom') {
        prevFullStart = win.prevStart!;
        prevFullEnd = win.prevEnd!;
      } else {
        prevFullStart =
          win.preset === 'month'
            ? addMonths(startOfMonth(win.fullStart), -1)
            : win.preset === 'week'
              ? addDaysStr(win.fullStart, -7)
              : `${Number(win.fullStart.slice(0, 4)) - 1}${win.fullStart.slice(4)}`;
        prevFullEnd =
          win.preset === 'month'
            ? addMonths(startOfMonth(win.fullStart), 0)
            : win.preset === 'week'
              ? addDaysStr(win.fullStart, -1)
              : `${Number(win.fullStart.slice(0, 4)) - 1}${win.fullStart.slice(4)}`;
        // Last day of previous month / year is exclusive boundary above → step back one day.
        prevFullEnd = addDaysStr(prevFullEnd, -1);
      }
      const prevFullRows = scoped.filter((t) => inWin(t, prevFullStart, prevFullEnd));
      const fixedCats = new Set(categories.filter((c) => FIXED_NAMES.includes(c.name)).map((c) => c.id));
      let fixedCents = 0;
      let variableCur = 0;
      for (const t of prevFullRows) {
        if (t.kind === 'expense' && fixedCats.has(t.category_id)) fixedCents += t.amount_cents;
      }
      for (const t of curRows) {
        if (t.kind === 'expense' && !fixedCats.has(t.category_id)) variableCur += t.amount_cents;
      }
      const variableProjected = Math.round((variableCur / win.elapsedDays) * win.totalDays);
      summary.forecast = {
        sufficient: true,
        days_elapsed: win.elapsedDays,
        total_days: win.totalDays,
        projected_expense: yuan(fixedCents + variableProjected),
        fixed: yuan(fixedCents),
        variable_projected: yuan(variableProjected),
      };
    }
  }

  return summary;
}

function addDaysStr(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Canned analysis for the offline demo (never used for real accounts)
// ---------------------------------------------------------------------------

export const PRESET_LABELS: Record<string, string> = {
  overview: '帮我分析',
  save: '怎么更省钱',
  where: '钱花哪了',
  anomaly: '异常开支',
  budget: '下期预算',
  settle: '平摊对账',
  forecast: '预计花多少',
};

export const PRESET_PROMPTS: Record<string, string> = {
  overview: '请对本期收支做总览分析：结论、主要变化、做得好与需注意、建议。',
  save: '对比两期，找出最值得压缩的 3 个可变支出分类，给出具体做法和预计节省金额。',
  where: '本期钱主要花在哪里？列出前 5 大支出分类、金额和占比，并说明变化。',
  anomaly: '本期有哪些异常开支？找出突增的分类和金额较大的单笔支出。',
  budget: '根据历史数据，为下一个周期的各分类给出建议预算额度（元），并说明依据。',
  settle: '根据平摊记录，说明每个人已付多少、应摊多少，以及谁应该给谁多少钱。',
  forecast: '按当前进度估算本周期结束时的总支出，并说明固定支出和可变支出各占多少。',
};

export function historyText(): string {
  void 0;
  return '';
}

function money(n: number): string {
  return `¥${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function pctText(pct: number | null): string {
  if (pct === null) return '';
  return `（${pct > 0 ? '+' : ''}${Math.round(pct)}%）`;
}

function signedMoney(delta: number): string {
  return `${delta > 0 ? '+' : delta < 0 ? '−' : ''}¥${Math.abs(delta).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function overviewText(s: LocalSummary): string {
  const c = s.current;
  const lines: string[] = [];
  let head = `本期（${String(s.period.label)}）共支出 ${money(c.expense)}，收入 ${money(c.income)}，结余 ${c.balance < 0 ? '−' : ''}${money(Math.abs(c.balance))}。`;
  if (s.previous && s.previous.count + c.count > 0) {
    const prev = s.previous;
    const dExp = c.expense - prev.expense;
    const pct = prev.expense > 0 ? Math.round((dExp / prev.expense) * 100) : null;
    head +=
      dExp === 0
        ? '支出与上期同期持平。'
        : `支出比${String(s.period.compare_label ?? '上期同期')}${dExp > 0 ? '增加' : '减少'} ${money(Math.abs(dExp))}${pctText(pct)}。`;
  }
  lines.push(`结论\n${head}`);

  const movers: string[] = [];
  if (s.top_movers.up.length) {
    movers.push(`涨得最多：${s.top_movers.up.map((m) => `${m.name} ${signedMoney(m.delta)}`).join('、')}。`);
  }
  if (s.top_movers.down.length) {
    movers.push(`降得最多：${s.top_movers.down.map((m) => `${m.name} ${signedMoney(m.delta)}`).join('、')}。`);
  }
  const topCats = s.categories.expense.slice(0, 3).filter((r) => r.current > 0);
  if (topCats.length) {
    const total = c.expense || 1;
    movers.push(
      `花得最多：${topCats.map((r) => `${r.name} ${money(r.current)}（${Math.round((r.current / total) * 100)}%）`).join('、')}。`,
    );
  }
  if (movers.length) lines.push(`\n变化\n${movers.map((m) => `• ${m}`).join('\n')}`);

  const fixed = s.categories.expense.filter((r) => FIXED_NAMES.includes(r.name)).reduce((a, r) => a + r.current, 0);
  const fixedShare = c.expense > 0 ? Math.round((fixed / c.expense) * 100) : 0;
  const note =
    fixedShare >= 40
      ? `房贷、水电煤、话费等固定支出占 ${fixedShare}%，这部分较难压缩；做得好的是可变支出仍有调整空间，需注意的是别把省下的钱随手花掉。`
      : `固定支出占 ${fixedShare}%，整体结构还算灵活；做得好的是没有明显的冲动消费集中出现，需注意的是小额高频支出容易积少成多。`;
  lines.push(`\n做得好与需注意\n${note}`);

  const saveCandidates = s.categories.expense
    .filter((r) => !FIXED_NAMES.includes(r.name) && r.current >= 50)
    .slice(0, 2);
  const tips: string[] = [];
  for (const r of saveCandidates) {
    const cut = Math.round(r.current * 0.15);
    tips.push(`「${r.name}」本期 ${money(r.current)}，下期试着压缩 15%，大约能省 ${money(cut)}（按近几笔减少 1–2 次估算）。`);
  }
  if (tips.length === 0) tips.push('先坚持记满一个完整周期，再根据分类占比设定可执行的小目标，例如每周少点 1 次外卖。');
  tips.push('发工资当天先转出固定储蓄，再安排消费；固定支出变化不大时，优先盯住可变支出。');
  lines.push(`\n建议\n${tips.map((t, i) => `${i + 1}. ${t}`).join('\n')}`);
  return lines.join('\n');
}

function saveText(s: LocalSummary): string {
  const c = s.current;
  const variable = s.categories.expense.filter((r) => !FIXED_NAMES.includes(r.name) && r.current > 0).sort((a, b) => b.current - a.current);
  const lines: string[] = [];
  lines.push(`结论\n本期可变支出（剔除房贷、水电煤、话费）合计约 ${money(variable.reduce((a, r) => a + r.current, 0))}，下面 3 个分类最值得先动手压缩。`);
  const top = variable.slice(0, 3);
  const body: string[] = [];
  let total = 0;
  top.forEach((r, i) => {
    const ratio = i === 0 ? 0.15 : i === 1 ? 0.12 : 0.1;
    const cut = Math.round(r.current * ratio);
    total += cut;
    const how = /外卖|大餐|小吃|零食/.test(r.name)
      ? '每周固定 1–2 天自带午餐或在家做饭，点单前先看有没有满减'
      : /网购|服饰|美妆|日用/.test(r.name)
        ? '把想买的先放购物车 48 小时，只买清单内的东西，取消不常用的会员'
        : /打车|汽车|停车费/.test(r.name)
          ? '优先公共交通或拼车，合并出行安排，固定一个更划算的停车场'
          : '设定每周上限，超过就停到下周一';
    body.push(`${i + 1}. 「${r.name}」本期 ${money(r.current)}：${how}，按压缩 ${Math.round(ratio * 100)}% 估算大约能省 ${money(cut)}。`);
  });
  if (top.length === 0) body.push('本期可变支出很少，暂时没有可压缩的大项，保持现在的节奏即可。');
  lines.push(`\n可压缩分类\n${body.join('\n')}`);
  lines.push(
    `\n建议\n1. 先挑上面 1–2 项执行一个月，预计合计可省约 ${money(total)}；不必一次全改，能坚持比省得多更重要。\n2. 房贷、水电煤、话费属于相对固定支出，不建议用降低生活质量的方式硬压。`,
  );
  return lines.join('\n');
}

function whereText(s: LocalSummary): string {
  const c = s.current;
  const top = s.categories.expense.filter((r) => r.current > 0).slice(0, 5);
  if (top.length === 0) return '结论\n本期还没有支出记录，暂时看不出钱花在哪里。记几笔后再来看看。';
  const lines = [`结论\n本期（${String(s.period.label)}）支出 ${money(c.expense)}，前 ${top.length} 大分类占 ${Math.round((top.reduce((a, r) => a + r.current, 0) / (c.expense || 1)) * 100)}%。`];
  const body = top.map((r, i) => {
    const share = c.expense > 0 ? ((r.current / c.expense) * 100).toFixed(1) : '0.0';
    const change = r.previous > 0 ? `，较上期同期 ${signedMoney(r.delta)}${pctText(r.pct)}` : '，上期同期没有这笔';
    return `${i + 1}. ${r.name}：${money(r.current)}，占 ${share}%${change}`;
  });
  lines.push(`\n前 ${top.length} 大支出\n${body.join('\n')}`);
  const first = top[0];
  lines.push(`\n建议\n「${first.name}」是本期最大头，如果下期在这里少花 10%，大约能省 ${money(Math.round(first.current * 0.1))}。`);
  return lines.join('\n');
}

function anomalyText(s: LocalSummary): string {
  const spikes = s.categories.expense
    .filter((r) => (r.status === 'new' && r.current >= 100) || ((r.pct ?? 0) >= 30 && r.delta >= 100))
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 4);
  const lines: string[] = [];
  lines.push('结论\n' + (spikes.length ? `本期有 ${spikes.length} 个分类出现明显突增，建议逐笔核对是否必要。` : '本期没有发现明显的分类突增，整体比较平稳。'));
  if (spikes.length) {
    lines.push(
      '\n突增分类\n' +
        spikes
          .map((r) => {
            if (r.previous === 0) return `• ${r.name}：本期新增 ${money(r.current)}（上期同期为 0）`;
            return `• ${r.name}：${money(r.previous)} → ${money(r.current)}，增加 ${money(r.delta)}${pctText(r.pct)}`;
          })
          .join('\n'),
    );
  }
  const big = s.top_expenses.slice(0, 3);
  if (big.length) {
    lines.push('\n金额较大的单笔\n' + big.map((t, i) => `${i + 1}. ${t.day} ${t.category} ${money(t.amount)}${t.note ? `（${t.note}）` : ''}`).join('\n'));
  }
  lines.push('\n建议\n1. 先核对突增分类里是否有可以取消或推迟的支出。\n2. 金额较大的单笔如果不是每月固定发生，不必把它当作常态，下期预算按正常月份安排即可。');
  return lines.join('\n');
}

function budgetText(s: LocalSummary): string {
  const rows: string[] = [];
  for (const r of s.categories.expense) {
    if (r.current <= 0 && !FIXED_NAMES.includes(r.name)) continue;
    let suggest: number;
    if (FIXED_NAMES.includes(r.name)) suggest = r.current > 0 ? r.current : Math.round(r.previous);
    else {
      const base = r.current > 0 ? r.current : r.previous;
      const factor = r.previous > 0 && r.current > r.previous * 1.15 ? 0.95 : 0.9;
      suggest = Math.max(10, Math.round((base * factor) / 10) * 10);
    }
    rows.push(`• ${r.name}：建议 ${money(suggest)}（本期 ${money(r.current)}${r.previous > 0 ? `，上期同期 ${money(r.previous)}` : ''}）`);
    if (rows.length >= 8) break;
  }
  const total = s.categories.expense
    .filter((r) => r.current > 0 || FIXED_NAMES.includes(r.name))
    .slice(0, 8)
    .reduce((acc, r) => {
      if (FIXED_NAMES.includes(r.name)) return acc + (r.current > 0 ? r.current : Math.round(r.previous));
      const base = r.current > 0 ? r.current : r.previous;
      const factor = r.previous > 0 && r.current > r.previous * 1.15 ? 0.95 : 0.9;
      return acc + Math.max(10, Math.round((base * factor) / 10) * 10);
    }, 0);
  return [
    '结论\n下期预算按“固定支出照旧、可变支出在上期基础上留出 5%–10% 的压缩空间”来安排，前 8 项建议如下。',
    '\n建议额度\n' + (rows.length ? rows.join('\n') : '• 目前记录还太少，先记满一个周期再定预算。'),
    `\n建议\n1. 以上前 8 项合计约 ${money(total)}，可作为下期总预算的参考上限。\n2. 预算不是越低越好，先执行两周再按实际情况微调 10% 左右。`,
  ].join('\n');
}

function settleText(s: LocalSummary): string {
  const sp = s.splits;
  if (!sp || sp.count === 0) return '结论\n本期总账本里还没有开启平摊的支出，所以暂时不需要结算。';
  const lines: string[] = [`结论\n本期共 ${sp.count} 笔平摊支出，合计 ${money(sp.total)}；按各自份额计算后，结算建议如下。`];
  lines.push('\n结算建议\n' + (sp.settlements.length ? sp.settlements.map((x) => `• ${x.from} 应给 ${x.to} ${money(x.amount)}`).join('\n') : '• 大家已付和应摊正好相等，无需结算。'));
  if (s.members) {
    lines.push('\n每人已付与应摊\n' + s.members.map((m) => `• ${m.name}：已付 ${money(m.paid)}，应摊 ${money(m.owed)}，差额 ${m.net >= 0 ? '应收' : '应付'} ${money(Math.abs(m.net))}`).join('\n'));
  }
  if (sp.categories.length) {
    lines.push('\n平摊分类\n' + sp.categories.map((c) => `• ${c.name}：${money(c.amount)}`).join('\n'));
  }
  lines.push('\n建议\n1. 结算只需按上面的建议转账，不必逐笔算；历史平摊快照不会因成员变化而改变。\n2. 原始支出只在总支出中计一次，平摊份额不重复累加。');
  return lines.join('\n');
}

function forecastText(s: LocalSummary): string {
  const f = s.forecast;
  if (!f) return '结论\n当前选择的周期没有可用的预测区间。请选择正在进行的周、月、年或自定义区间。';
  if (!f.sufficient) return `结论\n本期才过 ${f.days_elapsed} 天（少于 5 天），样本不足，暂时不做预测。等过了 5 天再来看看会更准。`;
  const c = s.current;
  const elapsed = Math.max(1, f.days_elapsed);
  const remainDays = Math.max(1, f.total_days - f.days_elapsed);
  const paceTotal = (c.expense / elapsed) * f.total_days;
  const roundedTarget = Math.round(paceTotal / 10) * 10;
  const remainPerDay = Math.max(0, (paceTotal - c.expense) / remainDays);
  const head = `结论\n按当前进度（已过 ${f.days_elapsed}/${f.total_days} 天），预计本周期总支出约 ${money(f.projected_expense ?? 0)}；目前已支出 ${money(c.expense)}。`;
  const basis = `\n估算依据\n• 固定支出（房贷、水电煤、话费）按上期完整周期计：${money(f.fixed ?? 0)}\n• 其余可变支出按日均外推：已支出 ÷ ${f.days_elapsed} 天 × ${f.total_days} 天 = ${money(f.variable_projected ?? 0)}`;
  const advice = `\n建议\n1. 如果希望期末不超过 ${money(roundedTarget)}，剩下 ${f.total_days - f.days_elapsed} 天平均每天还能花约 ${money(remainPerDay)}。\n2. 固定支出占比越高，预测越可靠；大额一次性支出会让预测偏高，可结合“异常开支”一起看。`;
  return [head, basis, advice].join('\n');
}

function overviewForChat(s: LocalSummary, question: string): string {
  const q = question.trim();
  if (/省|压缩|节约|少花/.test(q)) return saveText(s);
  if (/哪|花在|去向|最多/.test(q)) return whereText(s);
  if (/异常|突增|奇怪|多花/.test(q)) return anomalyText(s);
  if (/预算/.test(q)) return budgetText(s);
  if (/平摊|结算|应给|对账/.test(q)) return s.scope_type === 'total' ? settleText(s) : '当前分析的是单个账本，平摊对账只在总账本下可用。切到“总账本”再问我一次吧。';
  if (/预计|预测|月底|期末|花多少/.test(q)) return forecastText(s);
  return `结论\n${overviewText(s).split('\n').slice(1, 2).join('') || '本期数据已统计。'}\n\n补充说明\n这是演示模式下的本地示例回答，正式环境会由服务端汇总数据后交给大模型生成分析。你的问题是：“${q.slice(0, 60)}”。\n\n建议\n你可以试试上面的快捷条目：“怎么更省钱”“钱花哪了”“异常开支”“下期预算”。`;
}

export function localAnalyze(preset: string, summary: LocalSummary, question?: string): string {
  switch (preset) {
    case 'save':
      return saveText(summary);
    case 'where':
      return whereText(summary);
    case 'anomaly':
      return anomalyText(summary);
    case 'budget':
      return budgetText(summary);
    case 'settle':
      return settleText(summary);
    case 'forecast':
      return forecastText(summary);
    case 'chat':
      return overviewForChat(summary, question ?? '');
    case 'overview':
    default:
      return overviewText(summary);
  }
}

export { compareRows, splitSum, totalsInRange };
