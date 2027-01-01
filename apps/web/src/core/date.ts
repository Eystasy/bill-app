import type { CustomRange, PeriodPreset } from './types';

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const WEEKDAY_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
export const WEEKDAY_MON = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function isValidDay(day: string | null | undefined): day is string {
  if (!day || !DAY_RE.test(day)) return false;
  const [y, m, d] = day.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function dayToUtcMs(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function utcMsToDay(ms: number): string {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function addDays(day: string, n: number): string {
  return utcMsToDay(dayToUtcMs(day) + n * 86_400_000);
}

export function diffDays(from: string, to: string): number {
  return Math.round((dayToUtcMs(to) - dayToUtcMs(from)) / 86_400_000);
}

/** Local calendar day for a Date / timestamp (what the user sees on their device). */
export function localDay(value: Date | number = new Date()): string {
  const dt = typeof value === 'number' ? new Date(value) : value;
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

export function dayOfMs(ms: number): string {
  return localDay(ms);
}

/** UTC timestamp corresponding to a local wall-clock time on `day`. */
export function msAtLocalTime(day: string, hours = 0, minutes = 0, seconds = 0): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, hours, minutes, seconds, 0).getTime();
}

/** Keep the time-of-day of `ms` but move it to `day`. */
export function moveMsToDay(ms: number, day: string): number {
  const src = new Date(ms);
  return msAtLocalTime(day, src.getHours(), src.getMinutes(), src.getSeconds());
}

export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

export function startOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

export function endOfMonth(day: string): string {
  const [y, m] = day.split('-').map(Number);
  return `${y}-${pad2(m)}-${pad2(daysInMonth(y, m))}`;
}

/** Monday-based weekday index: 0 = Monday … 6 = Sunday. */
export function weekdayIndex(day: string): number {
  const dow = new Date(dayToUtcMs(day)).getUTCDay();
  return (dow + 6) % 7;
}

export function startOfWeek(day: string): string {
  return addDays(day, -weekdayIndex(day));
}

export function endOfWeek(day: string): string {
  return addDays(startOfWeek(day), 6);
}

export function startOfYear(day: string): string {
  return `${day.slice(0, 4)}-01-01`;
}

export function endOfYear(day: string): string {
  return `${day.slice(0, 4)}-12-31`;
}

export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${ny}-${pad2(nm)}-${pad2(Math.min(d, daysInMonth(ny, nm)))}`;
}

export function addYears(day: string, n: number): string {
  return addMonths(day, n * 12);
}

export function weekdayLabel(day: string): string {
  return WEEKDAY_SHORT[new Date(dayToUtcMs(day)).getUTCDay()];
}

export function weekdayMonLabel(day: string): string {
  return WEEKDAY_MON[weekdayIndex(day)];
}

export function formatMonthTitle(day: string): string {
  const [y, m] = day.split('-').map(Number);
  return `${y}年${m}月`;
}

export function formatMonthDay(day: string, withYear = false): string {
  const [y, m, d] = day.split('-').map(Number);
  return withYear ? `${y}年${m}月${d}日` : `${m}月${d}日`;
}

export function formatDot(day: string, withYear = false): string {
  const [y, m, d] = day.split('-').map(Number);
  return withYear ? `${y}-${pad2(m)}-${pad2(d)}` : `${pad2(m)}-${pad2(d)}`;
}

export function formatSlash(day: string): string {
  const [, m, d] = day.split('-').map(Number);
  return `${m}/${d}`;
}

/** "12/20 周日" – used for day group headers on the home list. */
export function formatDayHeader(day: string): string {
  return `${formatSlash(day)} ${weekdayLabel(day)}`;
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function daysBetweenList(start: string, end: string): string[] {
  const out: string[] = [];
  if (start > end) return out;
  const n = diffDays(start, end);
  for (let i = 0; i <= n; i++) out.push(addDays(start, i));
  return out;
}

export function minDay(a: string, b: string): string {
  return a <= b ? a : b;
}

export function maxDay(a: string, b: string): string {
  return a >= b ? a : b;
}

export interface PeriodWindow {
  preset: PeriodPreset;
  anchor: string;
  /** Effective range that contributes data (for ongoing periods ends today). */
  curStart: string;
  curEnd: string;
  /** Natural boundaries of the selected period (full month, full week…). */
  fullStart: string;
  fullEnd: string;
  prevStart: string | null;
  prevEnd: string | null;
  /** True when today falls inside the selected period. */
  isOngoing: boolean;
  isFuture: boolean;
  /** Number of elapsed days in the current period (0 when future). */
  elapsedDays: number;
  totalDays: number;
  /** All days of the full period (empty for "all" and long custom ranges). */
  days: string[];
  label: string;
  prevLabel: string | null;
  /** Short scope description used by the AI panel header. */
  scopeText: string;
}

function prevPeriodBounds(preset: 'week' | 'month' | 'year', fullStart: string): { start: string; end: string } {
  if (preset === 'week') {
    return { start: addDays(fullStart, -7), end: addDays(fullStart, -1) };
  }
  if (preset === 'month') {
    const start = addMonths(fullStart, -1);
    return { start, end: endOfMonth(start) };
  }
  const start = addYears(fullStart, -1);
  return { start, end: endOfYear(start) };
}

function shortRange(start: string, end: string, refYear?: string): string {
  const sy = start.slice(0, 4);
  const ey = end.slice(0, 4);
  const useYear = refYear ? sy !== refYear || ey !== refYear : sy !== ey;
  if (start === end) return formatMonthDay(start, useYear);
  if (useYear) {
    return `${formatMonthDay(start, true)}–${formatMonthDay(end, true)}`;
  }
  if (start.slice(0, 7) === end.slice(0, 7)) {
    return `${formatMonthDay(start)}–${Number(end.slice(8, 10))}日`;
  }
  return `${formatMonthDay(start)}–${formatMonthDay(end)}`;
}

/**
 * Build the current and comparison windows used by statistics and AI.
 *
 * Rules implemented here (doc §8):
 *  - an ongoing week/month/year compares only the same number of elapsed days;
 *    when the previous month is shorter the comparison ends on its last day;
 *  - closed periods compare against the full previous period;
 *  - custom ranges compare against the adjacent range of equal length;
 *  - "all" has no comparison.
 */
export function periodWindow(
  preset: PeriodPreset,
  anchor: string,
  today: string,
  custom?: CustomRange,
): PeriodWindow {
  const safeToday = isValidDay(today) ? today : localDay();
  const safeAnchor = isValidDay(anchor) ? anchor : safeToday;
  let fullStart: string;
  let fullEnd: string;

  if (preset === 'all') {
    return {
      preset,
      anchor: safeAnchor,
      curStart: '0000-01-01',
      curEnd: '9999-12-31',
      fullStart: '0000-01-01',
      fullEnd: '9999-12-31',
      prevStart: null,
      prevEnd: null,
      isOngoing: true,
      isFuture: false,
      elapsedDays: 0,
      totalDays: 0,
      days: [],
      label: '全部',
      prevLabel: null,
      scopeText: '全部时间',
    };
  }

  if (preset === 'custom') {
    let start = custom && isValidDay(custom.start) ? custom.start : safeAnchor;
    let end = custom && isValidDay(custom.end) ? custom.end : start;
    if (start > end) [start, end] = [end, start];
    fullStart = start;
    fullEnd = end;
    const length = diffDays(start, end) + 1;
    const prevStart = addDays(start, -length);
    const prevEnd = addDays(start, -1);
    const isFuture = start > safeToday;
    const isOngoing = start <= safeToday && safeToday <= end;
    const curEnd = minDay(end, safeToday);
    const elapsedDays = curEnd >= start ? diffDays(start, curEnd) + 1 : 0;
    const label = shortRange(start, end);
    const prevLabel = shortRange(prevStart, prevEnd, start.slice(0, 4));
    const totalDays = length;
    return {
      preset,
      anchor: safeAnchor,
      curStart: start,
      curEnd,
      fullStart: start,
      fullEnd: end,
      prevStart,
      prevEnd,
      isOngoing,
      isFuture,
      elapsedDays,
      totalDays,
      days: totalDays <= 366 ? daysBetweenList(start, end) : [],
      label,
      prevLabel,
      scopeText: label,
    };
  }

  if (preset === 'week') {
    fullStart = startOfWeek(safeAnchor);
    fullEnd = addDays(fullStart, 6);
  } else if (preset === 'month') {
    fullStart = startOfMonth(safeAnchor);
    fullEnd = endOfMonth(safeAnchor);
  } else {
    fullStart = startOfYear(safeAnchor);
    fullEnd = endOfYear(safeAnchor);
  }

  const totalDays = diffDays(fullStart, fullEnd) + 1;
  const prevFull = prevPeriodBounds(preset, fullStart);
  const isFuture = fullStart > safeToday;
  const isOngoing = fullStart <= safeToday && safeToday <= fullEnd;
  const curEnd = isFuture ? addDays(fullStart, -1) : minDay(fullEnd, safeToday);
  const elapsedDays = isFuture ? 0 : diffDays(fullStart, curEnd) + 1;

  let prevStart: string | null = prevFull.start;
  let prevEnd: string | null = prevFull.end;
  if (isOngoing) {
    // Same elapsed days, clamped to the previous period's last day.
    prevEnd = minDay(addDays(prevStart, elapsedDays - 1), prevFull.end);
  }

  let label: string;
  let prevLabel: string;
  if (preset === 'week') {
    label = `${formatMonthDay(fullStart, true)} – ${formatMonthDay(fullEnd, true)}`;
    prevLabel = shortRange(prevStart, prevEnd!);
  } else if (preset === 'month') {
    label = formatMonthTitle(fullStart);
    const refYear = fullStart.slice(0, 4);
    prevLabel =
      prevStart.slice(0, 7) === prevEnd!.slice(0, 7)
        ? `${shortRange(prevStart, prevEnd!, refYear)}`
        : shortRange(prevStart, prevEnd!, refYear);
  } else {
    label = `${fullStart.slice(0, 4)}年`;
    prevLabel =
      prevStart.slice(0, 4) === prevEnd!.slice(0, 4) && prevStart === prevFull.start && prevEnd === prevFull.end
        ? `${prevStart.slice(0, 4)}年`
        : shortRange(prevStart, prevEnd!, fullStart.slice(0, 4));
  }

  return {
    preset,
    anchor: safeAnchor,
    curStart: fullStart,
    curEnd,
    fullStart,
    fullEnd,
    prevStart,
    prevEnd,
    isOngoing,
    isFuture,
    elapsedDays,
    totalDays,
    days: daysBetweenList(fullStart, fullEnd),
    label,
    prevLabel,
    scopeText: label,
  };
}

/** Navigate one period forward/backward while preserving the anchor date where possible. */
export function shiftAnchor(preset: PeriodPreset, anchor: string, step: number): string {
  if (preset === 'week') return addDays(anchor, 7 * step);
  if (preset === 'month') return addMonths(startOfMonth(anchor), step);
  if (preset === 'year') return addYears(anchor, step);
  return anchor;
}

export function humanListDate(day: string, today: string): string {
  if (day === today) return '今天';
  if (day === addDays(today, -1)) return '昨天';
  if (day === addDays(today, 1)) return '明天';
  const year = day.slice(0, 4) === today.slice(0, 4) ? undefined : day.slice(0, 4);
  return year ? `${year}年${formatMonthDay(day)}` : formatMonthDay(day);
}
