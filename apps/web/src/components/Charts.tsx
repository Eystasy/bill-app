import { useEffect, useRef, useState } from 'react';
import type { StatBucket } from '../core/stats';
import { formatYuan } from '../core/money';

/** Width of an element, tracked with ResizeObserver (Safari 15 compatible). */
function useElementWidth<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return [ref, width];
}

export const DONUT_COLORS = [
  '#ee5037',
  '#E56A64',
  '#F6B244',
  '#2BB6A3',
  '#f0bc6f',
  '#eec27f',
  '#6FBF4A',
  '#e8634f',
  '#B9825B',
  '#a3827d',
];

export function compactYuan(cents: number): string {
  const yuan = cents / 100;
  if (yuan === 0) return '0';
  if (yuan >= 10000) {
    const w = yuan / 10000;
    return `${w >= 100 ? Math.round(w) : Number(w.toFixed(1))}万`;
  }
  if (yuan >= 100) return String(Math.round(yuan));
  return Number(yuan.toFixed(2)).toString();
}

function niceMax(maxValue: number): number {
  if (maxValue <= 0) return 10000; // ¥100.00 baseline
  const exp = Math.floor(Math.log10(maxValue));
  const mag = 10 ** exp;
  const frac = maxValue / mag;
  const step = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
  return step * mag;
}

export interface BarChartProps {
  buckets: StatBucket[];
  kind: 'expense' | 'income';
  average: number;
  activeKey: string | null;
  onSelect: (key: string | null) => void;
  effectiveEnd: string;
  effectiveStart: string;
}

/** Hand-drawn SVG bar chart (no chart library, safe on Safari 15). */
export function BarChart({ buckets, kind, average, activeKey, onSelect, effectiveEnd, effectiveStart }: BarChartProps) {
  // Draw at the real pixel width so text and bars keep their intended size on desktop.
  const [chartRef, measuredW] = useElementWidth<HTMLDivElement>(360);
  const W = Math.max(280, measuredW);
  const H = 216;
  const padL = 44;
  const padR = 10;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const values = buckets.map((b) => (kind === 'expense' ? b.expense : b.income));
  const maxValue = Math.max(0, ...values);
  const top = niceMax(maxValue);
  const n = buckets.length;
  const slot = n > 0 ? plotW / n : plotW;
  const barW = Math.min(26, Math.max(3, slot * 0.56));
  const labelStep = Math.max(1, Math.ceil(n / Math.max(6, Math.floor(plotW / 44))));
  const gradId = kind === 'expense' ? 'barGradExpense' : 'barGradIncome';
  const avgY = padT + plotH - (Math.min(average, top) / top) * plotH;
  const hasAny = maxValue > 0;
  const active = buckets.find((b) => b.key === activeKey);

  return (
    <div className="bar-chart" ref={chartRef}>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={kind === 'expense' ? '支出柱状图' : '收入柱状图'} preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="barGradExpense" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F08A7E" />
            <stop offset="100%" stopColor="#E25C58" />
          </linearGradient>
          <linearGradient id="barGradIncome" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#5FCB86" />
            <stop offset="100%" stopColor="#2FA45E" />
          </linearGradient>
        </defs>

        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + plotH - t * plotH;
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="currentColor" className="chart-grid" strokeDasharray={t === 0 ? undefined : '3 4'} />
              <text x={padL - 7} y={y + 3.5} textAnchor="end" className="chart-axis">
                {t === 0 ? '0' : `¥${compactYuan(top * t)}`}
              </text>
            </g>
          );
        })}

        {average > 0 && (
          <g className="chart-avg">
            <line x1={padL} y1={avgY} x2={W - padR} y2={avgY} stroke="#ee5037" strokeWidth="1.2" strokeDasharray="5 4" />
            <rect x={W - padR - 80} y={avgY - 15} width="80" height="14" rx="7" fill="#fbf5f1" />
            <text x={W - padR - 40} y={avgY - 5} textAnchor="middle" fill="#d8462f" fontSize="9" fontWeight="600">
              日均 ¥{compactYuan(average)}
            </text>
          </g>
        )}

        {buckets.map((b, i) => {
          const value = kind === 'expense' ? b.expense : b.income;
          const h = value > 0 ? Math.max(2, (value / top) * plotH) : 0;
          const x = padL + slot * i + (slot - barW) / 2;
          const y = padT + plotH - h;
          const isActive = activeKey === b.key;
          const dim = activeKey !== null && !isActive;
          const inRange = b.end >= effectiveStart && b.start <= effectiveEnd;
          const showLabel = i % labelStep === 0 || i === n - 1;
          return (
            <g key={b.key}>
              {h > 0 && (
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={Math.min(3, barW / 2)}
                  fill={`url(#${gradId})`}
                  opacity={dim ? 0.32 : inRange ? 1 : 0.45}
                />
              )}
              {isActive && (
                <rect x={x - 2} y={y - 3} width={barW + 4} height={h + 3} rx={Math.min(4, barW / 2 + 1)} fill="none" stroke="#ee5037" strokeWidth="1.5" />
              )}
              {showLabel && (
                <text
                  x={padL + slot * i + slot / 2}
                  y={H - 10}
                  textAnchor="middle"
                  className={`chart-axis ${isActive ? 'is-active' : ''}`}
                >
                  {b.mode === 'month' ? b.label : b.mode === 'week' ? b.label.split('–')[0] : b.label}
                </text>
              )}
              <rect
                x={padL + slot * i}
                y={padT}
                width={slot}
                height={plotH}
                fill="transparent"
                className="chart-hit"
                role="button"
                tabIndex={0}
                aria-label={`${b.fullLabel} ${kind === 'expense' ? '支出' : '收入'} ${formatYuan(value)}`}
                onClick={() => onSelect(isActive ? null : b.key)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(isActive ? null : b.key);
                  }
                }}
              >
                <title>{`${b.fullLabel}：${formatYuan(value)}（${b.count} 笔）`}</title>
              </rect>
            </g>
          );
        })}
      </svg>
      {!hasAny && <div className="chart-empty">这个周期还没有{kind === 'expense' ? '支出' : '收入'}记录</div>}
      {active && (
        <button type="button" className="chart-active-pill" onClick={() => onSelect(null)}>
          <span>
            {active.fullLabel} · {formatYuan(kind === 'expense' ? active.expense : active.income)} · {active.count} 笔
          </span>
          <span className="chart-active-x">查看明细 ›</span>
        </button>
      )}
    </div>
  );
}

export interface DonutSlice {
  id: string;
  label: string;
  value: number;
  color: string;
}

export function DonutChart({
  slices,
  total,
  centerLabel,
  activeId,
  onSelect,
}: {
  slices: DonutSlice[];
  total: number;
  centerLabel: string;
  activeId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const R = 64;
  const C = 2 * Math.PI * R;
  const gap = slices.length > 1 ? 2.5 : 0;
  let acc = 0;
  const text = formatYuan(total);
  const fontSize = text.length > 10 ? 13.5 : text.length > 8 ? 15 : 17.5;
  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 200 200" role="img" aria-label={`${centerLabel}分类环形图`} className="donut-svg">
        <circle cx="100" cy="100" r={R} fill="none" stroke="currentColor" className="donut-track" strokeWidth="24" />
        {slices.map((s) => {
          const fraction = total > 0 ? s.value / total : 0;
          const len = Math.max(0, fraction * C - gap);
          const dash = `${len} ${C - len}`;
          const offset = -acc * C;
          acc += fraction;
          const active = activeId === s.id;
          const dim = activeId !== null && !active;
          return (
            <circle
              key={s.id}
              cx="100"
              cy="100"
              r={R}
              fill="none"
              stroke={s.color}
              strokeWidth={active ? 31 : 24}
              strokeDasharray={dash}
              strokeDashoffset={offset}
              transform="rotate(-90 100 100)"
              opacity={dim ? 0.35 : 1}
              className="donut-slice"
              role="button"
              tabIndex={0}
              aria-label={`${s.label} ${formatYuan(s.value)}`}
              onClick={() => onSelect(active ? null : s.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(active ? null : s.id);
                }
              }}
            >
              <title>{`${s.label}：${formatYuan(s.value)}（${(fraction * 100).toFixed(1)}%）`}</title>
            </circle>
          );
        })}
      </svg>
      <div className="donut-center">
        <span>{centerLabel}</span>
        <strong style={{ fontSize }}>{text}</strong>
      </div>
    </div>
  );
}
