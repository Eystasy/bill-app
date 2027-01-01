import { parseDecimalToCents } from './money';

/**
 * A small expression-based keypad (left-to-right calculator, like a till).
 * State is just the expression string, e.g. "12+3.5-2".
 */
export interface KeypadState {
  expr: string;
}

const MAX_INT_DIGITS = 9;
const MAX_EXPR_LEN = 48;
const OPS = new Set(['+', '-']);

export function emptyKeypad(): KeypadState {
  return { expr: '' };
}

function currentOperand(expr: string): string {
  const parts = expr.split(/[+-]/);
  return parts[parts.length - 1] ?? '';
}

export function keypadDigit(state: KeypadState, digit: string): KeypadState {
  if (!/^\d$/.test(digit)) return state;
  const expr = state.expr;
  if (expr.length >= MAX_EXPR_LEN) return state;
  const op = currentOperand(expr);
  if (op === '0') {
    if (digit === '0') return state;
    return { expr: expr.slice(0, -1) + digit };
  }
  const intPart = op.split('.')[0];
  if (!op.includes('.') && intPart.length >= MAX_INT_DIGITS) return state;
  return { expr: expr + digit };
}

export function keypadDot(state: KeypadState): KeypadState {
  const expr = state.expr;
  if (expr.length >= MAX_EXPR_LEN) return state;
  if (expr === '') return { expr: '0.' };
  const last = expr[expr.length - 1];
  if (OPS.has(last)) return { expr: `${expr}0.` };
  if (currentOperand(expr).includes('.')) return state;
  return { expr: `${expr}.` };
}

export function keypadOp(state: KeypadState, op: '+' | '-'): KeypadState {
  let expr = state.expr;
  if (expr === '') return state;
  const last = expr[expr.length - 1];
  if (OPS.has(last)) {
    if (expr.length === 1) return state;
    return { expr: expr.slice(0, -1) + op };
  }
  if (expr.endsWith('.')) expr = expr.slice(0, -1);
  if (expr.length >= MAX_EXPR_LEN) return state;
  return { expr: expr + op };
}

export function keypadBackspace(state: KeypadState): KeypadState {
  if (!state.expr) return state;
  return { expr: state.expr.slice(0, -1) };
}

/**
 * Evaluate left-to-right using integer cents. Returns null for incomplete or
 * malformed expressions; otherwise the signed result in cents.
 */
export function evaluateKeypad(state: KeypadState): number | null {
  const expr = state.expr;
  if (!expr) return null;
  if (OPS.has(expr[expr.length - 1])) return null;
  const tokens = expr.match(/\d+(?:\.\d{0,2})?|[+-]/g);
  if (!tokens || tokens.join('') !== expr) return null;
  if (tokens.length % 2 === 0) return null;

  let total: number | null = null;
  let pending: '+' | '-' = '+';
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (i % 2 === 0) {
      const cents = parseDecimalToCents(token, false);
      if (cents === null) return null;
      total = total === null ? cents : pending === '+' ? total + cents : total - cents;
    } else {
      if (token !== '+' && token !== '-') return null;
      pending = token;
    }
  }
  return total;
}

function groupNumber(text: string): string {
  const [int, frac] = text.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac === undefined ? grouped : `${grouped}.${frac}`;
}

/** Format the expression for the big amount display. */
export function keypadDisplay(state: KeypadState): string {
  if (!state.expr) return '0.00';
  return state.expr
    .replace(/\d+(?:\.\d*)?/g, (m) => groupNumber(m))
    .replace(/-/g, ' − ')
    .replace(/\+/g, ' + ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Plain expression without spaces, used when prefilling an edit. */
export function keypadFromCents(cents: number): KeypadState {
  if (!Number.isFinite(cents) || cents <= 0) return emptyKeypad();
  const [int, frac] = (Math.round(cents) / 100).toFixed(2).split('.');
  return { expr: frac === '00' ? int : `${int}.${frac}` };
}
