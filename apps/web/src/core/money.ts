/** Integer-cent money helpers. Never use floating point for stored amounts. */

export function parseDecimalToCents(input: string, allowNegative = false): number | null {
  let text = String(input).trim().replace(/,/g, '').replace(/[¥￥\s]/g, '');
  let sign = 1;
  if (allowNegative && (text.startsWith('-') || text.startsWith('−'))) {
    sign = -1;
    text = text.slice(1);
  }
  if (!/^\d{1,10}(\.\d{0,2})?$/.test(text) || text === '' || text === '.') return null;
  const [intPart, fracPart = ''] = text.split('.');
  const cents = Number(intPart) * 100 + Number((fracPart + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return sign * cents;
}

export function parseYuanToCents(input: string): number | null {
  return parseDecimalToCents(input, false);
}

export function centsToPlain(cents: number, signed = false): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const text = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  return neg ? `-${text}` : signed && cents > 0 ? `+${text}` : text;
}

/** "¥3,280.00" / "-¥3.00" */
export function formatYuan(
  cents: number,
  opts: { symbol?: boolean; sign?: 'auto' | 'always' | 'never'; grouping?: boolean } = {},
): string {
  const { symbol = true, sign = 'auto', grouping = true } = opts;
  const neg = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const int = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const intText = grouping ? int.toLocaleString('en-US') : String(int);
  let prefix = '';
  if (neg) prefix = '-';
  else if (sign === 'always' && cents > 0) prefix = '+';
  return `${prefix}${symbol ? '¥' : ''}${intText}.${frac}`;
}

/** Amount input prefill: 3580 -> "35.80". */
export function centsToInput(cents: number): string {
  return centsToPlain(cents);
}

/** Round a percentage for display; null when there is no baseline. */
export function percentChange(cur: number, prev: number): number | null {
  if (!prev) return null;
  return (cur - prev) / prev;
}

export function formatPercent(pct: number | null, digits = 0): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  const v = pct * 100;
  const rounded = Math.abs(v) >= 100 ? Math.round(v) : Number(v.toFixed(digits));
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}
