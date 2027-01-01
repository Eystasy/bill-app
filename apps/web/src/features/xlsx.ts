/**
 * xlsx 导入导出（doc §11）：ExcelJS 按需动态加载，离线可用。
 * - 导出：账单 + 平铺说明；总账本导出额外附“平摊”工作表；公式/危险备注按纯文本写入。
 * - 导入：先解析为原始行，再生成预览（新增 / 更新 / 疑似重复 / 错误），确认后整批原子写入。
 */
import type { Workbook, Worksheet, Cell } from 'exceljs';
import { addMonths, isValidDay, startOfMonth, msAtLocalTime, formatMonthDay } from '../core/date';
import { newId } from '../core/id';
import { getAppContext, isNativeClient } from '../core/session';
import type { Category, GroupRow, Kind, Ledger, Member, Txn } from '../core/types';

export const XLSX_COLUMNS = ['记录ID', '账本', '日期', '时间', '类型', '分类', '金额(元)', '备注'] as const;
export const XLSX_MAX_BYTES = 5 * 1024 * 1024;
export const XLSX_MAX_ROWS = 20_000;
export const XLSX_MAX_UNCOMPRESSED = 80 * 1024 * 1024;
export const XLSX_MAX_ENTRIES = 6000;
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

type ExcelJSModule = typeof import('exceljs');

let excelPromise: Promise<ExcelJSModule> | null = null;

/** Load ExcelJS on demand (keeps the main bundle small). */
export function loadExcelJS(): Promise<ExcelJSModule> {
  if (!excelPromise) {
    excelPromise = import('exceljs').then((mod) => {
      const m = mod as unknown as { default?: ExcelJSModule };
      return (m.default ?? (mod as unknown as ExcelJSModule)) as ExcelJSModule;
    });
  }
  return excelPromise;
}

function safeText(value: string): string {
  // ExcelJS writes plain strings; setting the cell format to text keeps "=", "+", "-", "@" literal.
  return value;
}

function setTextCell(cell: Cell, value: string): void {
  cell.value = safeText(value);
  cell.numFmt = '@';
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface ExportInput {
  scope: 'total' | 'ledger';
  ledgerIds: string[];
  ledgerNames: Record<string, string>;
  groupName: string;
  txns: Txn[];
  categories: Category[];
  members: Member[];
  ownerByLedger: Record<string, string>;
  start?: string;
  end?: string;
  now?: Date;
}

export interface BuiltWorkbook {
  buffer: ArrayBuffer;
  fileName: string;
  count: number;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function timeHM(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fileStamp(d: Date): string {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

const SHEET_NOTES = [
  ['拾光记账 · xlsx 导入导出说明'],
  [''],
  ['工作表“账单”的列（第一行是表头，请勿改名或调换顺序）：'],
  ['记录ID｜账本｜日期｜时间｜类型｜分类｜金额(元)｜备注'],
  [''],
  ['填写规则'],
  ['1. 日期必须是 YYYY-MM-DD（例如 2026-12-20）；时间 HH:mm，留空按 12:00 处理。'],
  ['2. 类型只填“支出”或“收入”。'],
  ['3. 金额(元) 最多两位小数，例如 35.80；必须大于 0。不要写 ¥、逗号或公式。'],
  ['4. 备注最长 500 字；导出时以 = + - @ 开头的内容一律按纯文本保存。'],
  ['5. 分类必须与类型一致；遇到不认识的分类，导入预览会让你“映射到已有分类”或“新建分类”。'],
  ['6. 导入只能写入自己的账本：模板里的“账本”列仅供参考，导入时会忽略，统一记入你选择的本人账本。'],
  [''],
  ['记录ID 怎么用'],
  ['• 留空：生成新记录。'],
  ['• 填写本账本里已有的记录ID：更新那一笔（导出后再导入同一份文件不会产生重复）。'],
  ['• 填写的是别人的或别的账本的记录ID：视为新记录，自动生成新 ID，不会越权修改。'],
  ['• 内容与已有账单完全相同但 ID 不同：标记为“疑似重复”，由你决定跳过还是仍然导入。'],
  [''],
  ['安全限制'],
  ['• 只接受 .xlsx 文件，大小不超过 5MB，最多 20000 行。'],
  ['• 含公式的单元格不会被计算，整行按错误处理。'],
  ['• 整批导入要么全部成功，要么全部不写入。'],
];

function styleHeader(ws: Worksheet, widths: number[]): void {
  const header = ws.getRow(1);
  header.height = 22;
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F6BFF' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: widths.length } };
}

function addNotesSheet(wb: Workbook): void {
  const ws = wb.addWorksheet('导入说明');
  ws.getColumn(1).width = 110;
  SHEET_NOTES.forEach((line, i) => {
    const row = ws.getRow(i + 1);
    const cell = row.getCell(1);
    setTextCell(cell, line[0]);
    if (i === 0) cell.font = { bold: true, size: 14, color: { argb: 'FF1C1C1E' } };
    else if (/^(填写规则|记录ID 怎么用|安全限制|工作表)/.test(line[0])) cell.font = { bold: true, size: 11 };
    else cell.font = { size: 10, color: { argb: 'FF3A3A3C' } };
  });
}

export async function buildExportWorkbook(input: ExportInput): Promise<BuiltWorkbook> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = '拾光记账';
  wb.created = input.now ?? new Date();

  const catName = new Map(input.categories.map((c) => [c.id, c.name]));
  const allowed = new Set(input.ledgerIds);
  const rows = input.txns
    .filter((t) => !t.deleted && allowed.has(t.ledger_id))
    .filter((t) => (!input.start || t.day >= input.start) && (!input.end || t.day <= input.end))
    .sort((a, b) => a.day.localeCompare(b.day) || a.occurred_at - b.occurred_at || a.id.localeCompare(b.id));

  const ws = wb.addWorksheet('账单');
  ws.addRow([...XLSX_COLUMNS]);
  styleHeader(ws, [38, 18, 12, 8, 8, 14, 14, 40]);

  for (const t of rows) {
    const row = ws.addRow([]);
    setTextCell(row.getCell(1), t.id);
    setTextCell(row.getCell(2), input.ledgerNames[t.ledger_id] ?? '账本');
    setTextCell(row.getCell(3), t.day);
    setTextCell(row.getCell(4), timeHM(t.occurred_at));
    setTextCell(row.getCell(5), t.kind === 'expense' ? '支出' : '收入');
    setTextCell(row.getCell(6), catName.get(t.category_id) ?? '未分类');
    const amount = row.getCell(7);
    amount.value = Math.round(t.amount_cents) / 100;
    amount.numFmt = '#,##0.00';
    setTextCell(row.getCell(8), t.note ?? '');
    row.getCell(3).alignment = { horizontal: 'left' };
    row.getCell(7).alignment = { horizontal: 'right' };
  }

  if (input.scope === 'total') {
    const splitRows = rows.filter((t) => t.kind === 'expense' && t.split && Object.keys(t.split).length > 0);
    if (splitRows.length > 0 || input.scope === 'total') {
      const sp = wb.addWorksheet('平摊');
      sp.addRow(['记录ID', '日期', '分类', '金额(元)', '付款人', '成员', '分摊金额(元)']);
      styleHeader(sp, [38, 12, 14, 14, 14, 16, 14]);
      const memberName = (id: string) => input.members.find((m) => m.id === id)?.display_name ?? '成员';
      for (const t of splitRows) {
        const shares = Object.entries(t.split ?? {}).sort((a, b) => b[1] - a[1]);
        for (const [mid, cents] of shares) {
          const row = sp.addRow([]);
          setTextCell(row.getCell(1), t.id);
          setTextCell(row.getCell(2), t.day);
          setTextCell(row.getCell(3), catName.get(t.category_id) ?? '未分类');
          row.getCell(4).value = Math.round(t.amount_cents) / 100;
          row.getCell(4).numFmt = '#,##0.00';
          setTextCell(row.getCell(5), memberName(input.ownerByLedger[t.ledger_id] ?? ''));
          setTextCell(row.getCell(6), memberName(mid));
          row.getCell(7).value = Math.round(cents) / 100;
          row.getCell(7).numFmt = '#,##0.00';
        }
      }
    }
  }

  addNotesSheet(wb);

  const out = await wb.xlsx.writeBuffer();
  const buffer = out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).buffer;
  const stamp = fileStamp(input.now ?? new Date());
  const prefix = input.scope === 'total' ? '总账本' : input.ledgerIds.length === 1 ? input.ledgerNames[input.ledgerIds[0]] ?? '账本' : '账本';
  const safePrefix = prefix.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24) || '账本';
  return { buffer: buffer as ArrayBuffer, fileName: `拾光记账_${safePrefix}_${stamp}.xlsx`, count: rows.length };
}

export async function buildTemplateWorkbook(): Promise<BuiltWorkbook> {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  wb.creator = '拾光记账';
  const ws = wb.addWorksheet('账单');
  ws.addRow([...XLSX_COLUMNS]);
  styleHeader(ws, [38, 18, 12, 8, 8, 14, 14, 40]);
  ws.getColumn(1).numFmt = '@';
  ws.getColumn(3).numFmt = '@';
  ws.getColumn(4).numFmt = '@';
  ws.getColumn(7).numFmt = '0.00';
  ws.getColumn(8).numFmt = '@';
  const example = ws.addRow([]);
  setTextCell(example.getCell(1), '');
  setTextCell(example.getCell(2), '我的账本');
  setTextCell(example.getCell(3), '2026-12-20');
  setTextCell(example.getCell(4), '12:30');
  setTextCell(example.getCell(5), '支出');
  setTextCell(example.getCell(6), '餐饮');
  example.getCell(7).value = 35.8;
  example.getCell(7).numFmt = '0.00';
  setTextCell(example.getCell(8), '示例行：导入前可删除或直接修改');
  example.font = { color: { argb: 'FF8E8E93' }, italic: true };
  addNotesSheet(wb);
  const out = await wb.xlsx.writeBuffer();
  const buffer = out instanceof ArrayBuffer ? out : new Uint8Array(out as ArrayBufferLike).buffer;
  return { buffer: buffer as ArrayBuffer, fileName: '拾光记账_导入模板.xlsx', count: 0 };
}

// ---------------------------------------------------------------------------
// Delivery: iOS Filesystem + Share, Windows Tauri save dialog, Web download
// ---------------------------------------------------------------------------

export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
  }
  return btoa(binary);
}

export type DeliverResult = 'shared' | 'saved' | 'downloaded' | 'cancelled';

export async function deliverXlsx(fileName: string, buffer: ArrayBuffer): Promise<DeliverResult> {
  const rt = (() => {
    if (isNativeClient() && !('__TAURI_INTERNALS__' in window)) return 'ios';
    if ('__TAURI_INTERNALS__' in window) return 'tauri';
    return 'web';
  })();

  if (rt === 'ios') {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([
      import('@capacitor/filesystem'),
      import('@capacitor/share'),
    ]);
    const written = await Filesystem.writeFile({
      path: `exports/${fileName}`,
      data: arrayBufferToBase64(buffer),
      directory: Directory.Cache,
      recursive: true,
    });
    await Share.share({ title: fileName, url: written.uri, dialogTitle: '导出账单' });
    return 'shared';
  }

  if (rt === 'tauri') {
    const { invoke } = await import('@tauri-apps/api/core');
    const saved = await invoke<boolean>('save_export', {
      fileName,
      dataBase64: arrayBufferToBase64(buffer),
    });
    return saved ? 'saved' : 'cancelled';
  }

  const blob = new Blob([buffer], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}

// ---------------------------------------------------------------------------
// Import: zip guard + parse
// ---------------------------------------------------------------------------

/** Inspect the zip central directory before ExcelJS touches it (zip-bomb guard). */
export function guardZip(buffer: ArrayBuffer): void {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 22) throw new Error('文件不是有效的 xlsx（内容为空或已损坏）');
  // Local file header "PK\x03\x04"
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    throw new Error('文件不是有效的 xlsx（只接受 .xlsx 格式）');
  }
  const view = new DataView(buffer);
  const minEocd = Math.max(0, bytes.length - 22 - 65535);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('文件不是有效的 xlsx（找不到目录信息）');
  let total = view.getUint16(eocd + 10, true);
  let cdSize = view.getUint32(eocd + 12, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  // ZIP64: locator just before EOCD
  if (eocd >= 20 && view.getUint32(eocd - 20, true) === 0x07064b50) {
    const z64 = Number(view.getBigUint64(eocd - 12, true));
    if (z64 >= 0 && z64 + 56 <= bytes.length && view.getUint32(z64, true) === 0x06064b50) {
      total = Number(view.getBigUint64(z64 + 32, true));
      cdSize = Number(view.getBigUint64(z64 + 40, true));
      cdOffset = Number(view.getBigUint64(z64 + 48, true));
    }
  }
  if (total > XLSX_MAX_ENTRIES) throw new Error('xlsx 内部文件数量异常，已拒绝导入');
  if (cdOffset + cdSize > bytes.length) throw new Error('xlsx 目录信息损坏，已拒绝导入');

  let p = cdOffset;
  let count = 0;
  let uncompressed = 0;
  const decoder = new TextDecoder('utf-8');
  while (p + 46 <= cdOffset + cdSize && count < total + 1) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const comp = view.getUint32(p + 20, true);
    const uncomp = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    uncompressed += uncomp;
    count++;
    if (uncompressed > XLSX_MAX_UNCOMPRESSED) {
      throw new Error('xlsx 解压后体积超过限制（80MB），已拒绝导入');
    }
    // Reject suspicious entry names; formulas / macros are never read.
    if (name.includes('..') || /vbaProject\.bin$/i.test(name)) {
      throw new Error('xlsx 包含不受支持的内容（宏或异常路径），已拒绝导入');
    }
    void comp;
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (count === 0 || count !== total) throw new Error('xlsx 目录信息不完整，已拒绝导入');
}

function normalizeHeader(v: string): string {
  return v.replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')').toLowerCase();
}

interface RawCell {
  text: string;
  formula: boolean;
  num: number | null;
  date: Date | null;
}

function readCell(cell: Cell | undefined): RawCell {
  const empty: RawCell = { text: '', formula: false, num: null, date: null };
  if (!cell) return empty;
  const v = cell.value as unknown;
  const formula = !!cell.formula || (!!v && typeof v === 'object' && !(v instanceof Date) && 'formula' in (v as Record<string, unknown>));
  if (v === null || v === undefined) return empty;
  if (typeof v === 'string') return { text: v, formula, num: null, date: null };
  if (typeof v === 'number') return { text: String(v), formula, num: v, date: null };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', formula, num: null, date: null };
  if (v instanceof Date) return { text: '', formula, num: null, date: v };
  if (typeof v === 'object') {
    const o = v as { result?: unknown; text?: string; richText?: Array<{ text: string }>; hyperlink?: string };
    if (Array.isArray(o.richText)) {
      return { text: o.richText.map((r) => r.text).join(''), formula, num: null, date: null };
    }
    if (o.text !== undefined) return { text: String(o.text), formula, num: null, date: null };
    if (o.result instanceof Date) return { text: '', formula, num: null, date: o.result };
    if (typeof o.result === 'number') return { text: String(o.result), formula, num: o.result, date: null };
    if (typeof o.result === 'string') return { text: o.result, formula, num: null, date: null };
    if (o.hyperlink) return { text: o.hyperlink, formula, num: null, date: null };
  }
  return { ...empty, formula };
}

function dateToDay(d: Date): string {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  // ExcelJS may build dates in local time depending on the cell's tz; use UTC date when close to midnight UTC.
  const ly = d.getFullYear();
  const lm = d.getMonth() + 1;
  const ld = d.getDate();
  const useLocal = d.getUTCHours() >= 12 && d.getUTCHours() <= 23 && (ly !== y || lm !== m || ld !== day);
  return `${useLocal ? ly : y}-${pad2(useLocal ? lm : m)}-${pad2(useLocal ? ld : day)}`;
}

function serialToDay(n: number): string | null {
  // Excel serial date (1900 date system), 1899-12-30 as day 0.
  if (!Number.isFinite(n) || n < 20000 || n > 80000) return null;
  const ms = Math.round(n) * 86_400_000 + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function parseDayCell(c: RawCell): string | null {
  if (c.date) {
    const d = dateToDay(c.date);
    return isValidDay(d) ? d : null;
  }
  const t = c.text.trim();
  const m = t.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (m) {
    const day = `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
    return isValidDay(day) ? day : null;
  }
  if (c.num !== null) return serialToDay(c.num);
  return null;
}

function parseTimeCell(c: RawCell): { time: string; error?: string } {
  if (c.date) return { time: `${pad2(c.date.getHours())}:${pad2(c.date.getMinutes())}` };
  const t = c.text.trim();
  if (!t) return { time: '12:00' };
  const m = t.match(/^(\d{1,2})[:：](\d{1,2})(?::(\d{1,2}))?$/);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h > 23 || mi > 59) return { time: '12:00', error: `时间“${t}”不在 00:00–23:59 之间` };
    return { time: `${pad2(h)}:${pad2(mi)}` };
  }
  if (c.num !== null && c.num >= 0 && c.num < 1) {
    const mins = Math.round(c.num * 1440);
    return { time: `${pad2(Math.floor(mins / 60) % 24)}:${pad2(mins % 60)}` };
  }
  return { time: '12:00', error: `时间“${t}”格式应为 HH:mm` };
}

/** Parse "35.80" / 35.8 / "¥1,234.50" into integer cents without floating point. */
export function parseYuanToCents(input: string | number): { cents: number | null; error?: string } {
  let s = typeof input === 'number' ? input.toFixed(4) : input.trim();
  s = s.replace(/[¥￥,，\s]/g, '');
  if (!s) return { cents: null, error: '金额为空' };
  if (!/^-?\d+(\.\d+)?$/.test(s)) return { cents: null, error: `金额“${input}”格式不正确` };
  const neg = s.startsWith('-');
  if (neg) s = s.slice(1);
  const [intPart, fracRaw = ''] = s.split('.');
  const frac = fracRaw.replace(/0+$/, '');
  if (frac.length > 2) return { cents: null, error: `金额“${input}”最多保留两位小数` };
  if (intPart.length > 10) return { cents: null, error: `金额“${input}”过大` };
  const yuan = Number(intPart);
  const cents = yuan * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return { cents: null, error: `金额“${input}”过大` };
  if (neg || cents <= 0) return { cents: null, error: '金额必须大于 0' };
  return { cents };
}

function parseKindCell(text: string): { kind: Kind | null; error?: string } {
  const t = text.trim().toLowerCase();
  if (['支出', 'expense', '支', 'out', '-', '付款'].includes(t)) return { kind: 'expense' };
  if (['收入', 'income', '收', 'in', '+', '入账'].includes(t)) return { kind: 'income' };
  if (!t) return { kind: null, error: '类型为空（应填“支出”或“收入”）' };
  return { kind: null, error: `类型“${text.trim()}”无法识别（应填“支出”或“收入”）` };
}

export interface RawImportRow {
  rowNumber: number;
  id: string;
  day: string;
  time: string;
  kind: Kind;
  categoryName: string;
  amountCents: number;
  note: string;
  error?: string;
}

export interface ParsedImport {
  sheetName: string;
  rows: RawImportRow[];
  skippedEmpty: number;
  fatal?: string;
}

function colIndex(headers: string[], ...names: string[]): number {
  for (const n of names) {
    const idx = headers.indexOf(normalizeHeader(n));
    if (idx >= 0) return idx;
  }
  return -1;
}

export async function parseImportBuffer(buffer: ArrayBuffer): Promise<ParsedImport> {
  if (buffer.byteLength > XLSX_MAX_BYTES) {
    throw new Error('文件超过 5MB，请拆分后再导入');
  }
  guardZip(buffer);
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw new Error('无法读取这个 xlsx 文件，请确认文件没有损坏或被加密');
  }
  if (wb.worksheets.length === 0) throw new Error('xlsx 里没有工作表');
  const ws = wb.getWorksheet('账单') ?? wb.worksheets.find((w) => w.state === 'visible' && w.name !== '导入说明') ?? wb.worksheets[0];
  const maxRow = ws.rowCount;
  const maxCol = ws.columnCount;
  if (maxRow - 1 > XLSX_MAX_ROWS) {
    throw new Error(`账单行数超过上限（最多 ${XLSX_MAX_ROWS} 行，当前约 ${maxRow - 1} 行）`);
  }
  const headerRow = ws.getRow(1);
  const headers: string[] = [];
  for (let c = 1; c <= Math.max(maxCol, XLSX_COLUMNS.length); c++) {
    headers.push(normalizeHeader(readCell(headerRow.getCell(c)).text));
  }
  const idx = {
    id: colIndex(headers, '记录ID', '记录id', 'id'),
    day: colIndex(headers, '日期', 'date'),
    time: colIndex(headers, '时间', 'time'),
    kind: colIndex(headers, '类型', 'type'),
    category: colIndex(headers, '分类', 'category'),
    amount: colIndex(headers, '金额(元)', '金额（元）', '金额', 'amount'),
    note: colIndex(headers, '备注', 'note'),
    ledger: colIndex(headers, '账本', 'ledger'),
  };
  if (idx.day < 0 || idx.kind < 0 || idx.category < 0 || idx.amount < 0) {
    throw new Error('表头不符合模板：需要包含“日期、类型、分类、金额(元)”列（建议直接下载导入模板）');
  }

  const rows: RawImportRow[] = [];
  const seenIds = new Map<string, number>();
  let skippedEmpty = 0;

  for (let r = 2; r <= maxRow; r++) {
    const row = ws.getRow(r);
    const cells = {
      id: idx.id >= 0 ? readCell(row.getCell(idx.id + 1)) : { text: '', formula: false, num: null, date: null },
      day: readCell(row.getCell(idx.day + 1)),
      time: idx.time >= 0 ? readCell(row.getCell(idx.time + 1)) : { text: '', formula: false, num: null, date: null },
      kind: readCell(row.getCell(idx.kind + 1)),
      category: readCell(row.getCell(idx.category + 1)),
      amount: readCell(row.getCell(idx.amount + 1)),
      note: idx.note >= 0 ? readCell(row.getCell(idx.note + 1)) : { text: '', formula: false, num: null, date: null },
      ledger: idx.ledger >= 0 ? readCell(row.getCell(idx.ledger + 1)) : { text: '', formula: false, num: null, date: null },
    };
    const allEmpty = [cells.id, cells.day, cells.time, cells.kind, cells.category, cells.amount, cells.note, cells.ledger].every(
      (c) => !c.formula && c.num === null && !c.date && c.text.trim() === '',
    );
    if (allEmpty) {
      skippedEmpty++;
      continue;
    }

    const errors: string[] = [];
    if (Object.values(cells).some((c) => c.formula)) {
      errors.push('单元格包含公式，未执行也没读取；请粘贴为数值后重试');
    }

    // ID
    let id = cells.id.text.trim();
    if (cells.id.num !== null && !errors.length) id = String(cells.id.num);
    if (id && !/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
      // Not a usable ID: fall back to generating a new one instead of failing the row.
      id = '';
    }
    if (id) {
      const first = seenIds.get(id);
      if (first !== undefined) errors.push(`记录ID与第 ${first} 行重复`);
      else seenIds.set(id, r);
    }

    // Day
    const day = parseDayCell(cells.day);
    if (!day) {
      const raw = cells.day.date ? '' : cells.day.text.trim();
      errors.push(raw ? `日期“${raw}”无法识别（应为 YYYY-MM-DD）` : '日期为空或无效（应为 YYYY-MM-DD）');
    }

    // Time
    const timeRes = parseTimeCell(cells.time);
    if (timeRes.error) errors.push(timeRes.error);

    // Kind
    const kindRes = parseKindCell(cells.kind.text);
    if (kindRes.error) errors.push(kindRes.error);

    // Amount
    let amountCents = 0;
    if (isNaN(Number(cells.amount.text))) {
      const text = cells.amount.text.trim();
      const res = parseYuanToCents(text || NaN);
      if (res.error) errors.push(res.error);
      else amountCents = res.cents ?? 0;
    } else if (cells.amount.num !== null || cells.amount.text.trim() !== '') {
      const res = parseYuanToCents(cells.amount.num !== null ? cells.amount.num : cells.amount.text);
      if (res.error) errors.push(res.error);
      else amountCents = res.cents ?? 0;
    }

    // Category / note
    const categoryName = cells.category.text.trim().replace(/\s+/g, ' ').slice(0, 24);
    if (!categoryName) errors.push('分类为空');
    let note = cells.note.text.replace(/\r\n?/g, '\n').trim();
    if (note.length > 500) {
      note = note.slice(0, 500);
    }

    rows.push({
      rowNumber: r,
      id,
      day: day ?? '',
      time: timeRes.time,
      kind: kindRes.kind ?? 'expense',
      categoryName,
      amountCents,
      note,
      ...(errors.length ? { error: errors.join('；') } : {}),
    });
  }

  if (rows.length === 0) {
    return { sheetName: ws.name, rows, skippedEmpty, fatal: '没有找到可导入的账单行（第一行应为表头）' };
  }
  return { sheetName: ws.name, rows, skippedEmpty };
}

export async function parseImportFile(file: File): Promise<ParsedImport> {
  const name = file.name.toLowerCase();
  if (!name.endsWith('.xlsx')) {
    throw new Error('只接受 .xlsx 文件；旧版 .xls 或 .csv 请先另存为 .xlsx');
  }
  if (file.size > XLSX_MAX_BYTES) {
    throw new Error('文件超过 5MB，请拆分后再导入');
  }
  if (file.size === 0) throw new Error('文件是空的');
  const buffer = await file.arrayBuffer();
  return parseImportBuffer(buffer);
}

// ---------------------------------------------------------------------------
// Preview + commit
// ---------------------------------------------------------------------------

export const NEW_CATEGORY = '__new__';

export interface ImportPreviewOptions {
  targetLedgerId: string;
  categories: Category[];
  txns: Txn[];
  /** key = `${kind}:${categoryName}` -> existing category id or NEW_CATEGORY (unmapped = absent) */
  categoryMap: Record<string, string>;
  skipDuplicates: boolean;
}

export type ImportRowStatus = 'add' | 'update' | 'same' | 'dup-import' | 'dup-skip' | 'error';

export interface ImportPreviewRow {
  raw: RawImportRow;
  status: ImportRowStatus;
  reason?: string;
  existing?: Txn;
  /** final resolved category (existing id or null when a new category will be created) */
  categoryId: string | null;
  newCategory: boolean;
  targetId: string;
}

export interface UnknownCategory {
  key: string;
  kind: Kind;
  name: string;
  count: number;
}

export interface ImportPreview {
  rows: ImportPreviewRow[];
  counts: { add: number; update: number; same: number; duplicate: number; error: number; total: number; importable: number };
  unknown: UnknownCategory[];
}

export function categoryKey(kind: Kind, name: string): string {
  return `${kind}:${name.trim()}`;
}

export function unknownCategories(rows: RawImportRow[]): UnknownCategory[] {
  const map = new Map<string, UnknownCategory>();
  for (const r of rows) {
    if (r.error) continue;
    const key = categoryKey(r.kind, r.categoryName);
    const u = map.get(key);
    if (u) u.count++;
    else map.set(key, { key, kind: r.kind, name: r.categoryName, count: 1 });
  }
  return [...map.values()];
}

function sameContent(t: Txn, day: string, occurredAt: number, kind: Kind, categoryId: string, amount: number, note: string): boolean {
  return (
    t.day === day &&
    t.kind === kind &&
    t.category_id === categoryId &&
    t.amount_cents === amount &&
    (t.note ?? '') === note &&
    t.occurred_at === occurredAt
  );
}

export function buildImportPreview(parsedRows: RawImportRow[], opts: ImportPreviewOptions): ImportPreview {
  const { targetLedgerId, categories, txns, categoryMap, skipDuplicates } = opts;
  const catById = new Map(categories.map((c) => [c.id, c]));
  const txnById = new Map(txns.map((t) => [t.id, t]));
  const active = txns.filter((t) => !t.deleted);

  const known = categoryMap; // filled by caller for existing categories too
  const rows: ImportPreviewRow[] = [];
  const seenImportIds = new Set<string>();
  const counts = { add: 0, update: 0, same: 0, duplicate: 0, error: 0, total: parsedRows.length, importable: 0 };

  for (const raw of parsedRows) {
    if (raw.error) {
      counts.error++;
      rows.push({ raw, status: 'error', reason: raw.error, categoryId: null, newCategory: false, targetId: '' });
      continue;
    }
    const key = categoryKey(raw.kind, raw.categoryName);
    const mapped = known[key];
    if (!mapped) {
      counts.error++;
      rows.push({ raw, status: 'error', reason: `未知分类“${raw.categoryName}”，请在上方映射到已有分类或新建`, categoryId: null, newCategory: false, targetId: '' });
      continue;
    }
    let categoryId: string | null = null;
    let newCategory = false;
    if (mapped === NEW_CATEGORY) {
      newCategory = true;
    } else {
      const c = catById.get(mapped);
      if (!c || c.deleted) {
        counts.error++;
        rows.push({ raw, status: 'error', reason: `映射的分类“${raw.categoryName}”已不存在`, categoryId: null, newCategory: false, targetId: '' });
        continue;
      }
      if (c.kind !== raw.kind) {
        counts.error++;
        rows.push({ raw, status: 'error', reason: `分类“${c.name}”属于${c.kind === 'expense' ? '支出' : '收入'}，与行类型不一致`, categoryId: null, newCategory: false, targetId: '' });
        continue;
      }
      categoryId = c.id;
    }

    const [hh, mm] = raw.time.split(':').map(Number);
    const occurredAt = msAtLocalTime(raw.day, hh || 0, mm || 0);
    const existing = raw.id ? txnById.get(raw.id) : undefined;
    const ownExisting = existing && existing.ledger_id === targetLedgerId ? existing : undefined;

    if (ownExisting) {
      if (seenImportIds.has(ownExisting.id)) {
        counts.error++;
        rows.push({ raw, status: 'error', reason: '同一文件里重复出现这条记录ID', existing: ownExisting, categoryId, newCategory, targetId: ownExisting.id });
        continue;
      }
      seenImportIds.add(ownExisting.id);
      if (!newCategory && categoryId && sameContent(ownExisting, raw.day, occurredAt, raw.kind, categoryId, raw.amountCents, raw.note) && !ownExisting.deleted) {
        counts.same++;
        rows.push({ raw, status: 'same', reason: '与已有账单完全一致，无需改动', existing: ownExisting, categoryId, newCategory, targetId: ownExisting.id });
        continue;
      }
      counts.update++;
      counts.importable++;
      rows.push({ raw, status: 'update', existing: ownExisting, categoryId, newCategory, targetId: ownExisting.id });
      continue;
    }

    // New record: check for suspected duplicates (same content, different/missing ID).
    if (!newCategory && categoryId) {
      const dup = active.find(
        (t) =>
          t.ledger_id === targetLedgerId &&
          t.id !== raw.id &&
          sameContent(t, raw.day, occurredAt, raw.kind, categoryId, raw.amountCents, raw.note),
      );
      if (dup) {
        counts.duplicate++;
        if (skipDuplicates) {
          counts.same++;
          rows.push({ raw, status: 'dup-skip', reason: `与已有账单疑似重复（${formatMonthDay(dup.day)} ${dup.note || raw.categoryName}）`, existing: dup, categoryId, newCategory, targetId: '' });
          continue;
        }
        counts.importable++;
        rows.push({ raw, status: 'dup-import', reason: '疑似与已有账单重复，仍按新记录导入', existing: dup, categoryId, newCategory, targetId: newId() });
        continue;
      }
    }
    counts.add++;
    counts.importable++;
    rows.push({ raw, status: 'add', categoryId, newCategory, targetId: newId() });
  }

  // unknown categories that are not yet mapped
  const unknown = unknownCategories(parsedRows).filter((u) => !known[u.key]);
  return { rows, counts, unknown };
}

export interface CommitResult {
  added: number;
  updated: number;
  createdCategories: Category[];
  txns: Txn[];
}

export function materializeImport(preview: ImportPreview, targetLedgerId: string, allCategories: Category[], existingTxns: Txn[]): CommitResult {
  const ctx = getAppContext();
  const now = Date.now();
  const createdCategories: Category[] = [];
  const newCatByName = new Map<string, Category>();
  const sortBase: Record<Kind, number> = {
    expense: Math.max(-1, ...allCategories.filter((c) => c.kind === 'expense').map((c) => c.sort)) + 1,
    income: Math.max(-1, ...allCategories.filter((c) => c.kind === 'income').map((c) => c.sort)) + 1,
  };
  const txnById = new Map(existingTxns.map((t) => [t.id, t]));

  const resolveCat = (row: ImportPreviewRow): string => {
    if (!row.newCategory && row.categoryId) return row.categoryId;
    const key = categoryKey(row.raw.kind, row.raw.categoryName);
    const found = newCatByName.get(key);
    if (found) return found.id;
    const cid = newId();
    const cat: Category = {
      id: cid,
      group_id: ctx.groupId,
      kind: row.raw.kind,
      name: row.raw.categoryName.slice(0, 12),
      icon: row.raw.kind === 'expense' ? 'other' : 'salary',
      sort: sortBase[row.raw.kind]++,
      is_split: 0,
      archived: 0,
      rev: 0,
      seq: 0,
      deleted: 0,
    };
    newCatByName.set(key, cat);
    createdCategories.push(cat);
    return cid;
  };

  const out: Txn[] = [];
  let added = 0;
  let updated = 0;
  for (const row of preview.rows) {
    if (row.status === 'error' || row.status === 'same' || row.status === 'dup-skip') continue;
    const raw = row.raw;
    const categoryId = resolveCat(row);
    const [hh, mm] = raw.time.split(':').map(Number);
    const occurredAt = msAtLocalTime(raw.day, hh || 0, mm || 0);
    if (row.status === 'update' && row.existing) {
      const ex = txnById.get(row.existing.id) ?? row.existing;
      out.push({
        ...ex,
        kind: raw.kind,
        amount_cents: raw.amountCents,
        category_id: categoryId,
        note: raw.note,
        day: raw.day,
        occurred_at: occurredAt,
        split: raw.kind === 'expense' ? ex.split ?? null : null,
      });
      updated++;
      continue;
    }
    out.push({
      id: row.targetId || newId(),
      group_id: ctx.groupId,
      ledger_id: targetLedgerId,
      kind: raw.kind,
      amount_cents: raw.amountCents,
      category_id: categoryId,
      note: raw.note,
      occurred_at: occurredAt,
      day: raw.day,
      source: 'import',
      split: null,
      rev: 0,
      seq: 0,
      deleted: 0,
    });
    added++;
  }
  void now;
  return { added, updated, createdCategories, txns: out };
}

// ---------------------------------------------------------------------------
// Convenience wrappers used by the UI
// ---------------------------------------------------------------------------

export interface ExportScope {
  scope: 'total' | 'ledger';
  ledgerIds: string[];
  start?: string;
  end?: string;
  group?: GroupRow;
  ledgers: Ledger[];
  categories: Category[];
  txns: Txn[];
  members: Member[];
}

export async function exportToXlsx(input: ExportScope): Promise<{ fileName: string; count: number; delivery: DeliverResult }> {
  const ledgerNames: Record<string, string> = {};
  const ownerByLedger: Record<string, string> = {};
  for (const l of input.ledgers) {
    ledgerNames[l.id] = l.name;
    ownerByLedger[l.id] = l.owner_id;
  }
  const built = await buildExportWorkbook({
    scope: input.scope === 'total' ? 'total' : 'ledger',
    ledgerIds: input.ledgerIds,
    ledgerNames,
    groupName: input.group?.name ?? '总账本',
    txns: input.txns,
    categories: input.categories,
    members: input.members,
    ownerByLedger,
    start: input.start,
    end: input.end,
  });
  const delivery = await deliverXlsx(built.fileName, built.buffer);
  return { fileName: built.fileName, count: built.count, delivery };

}

export async function downloadTemplateXlsx(): Promise<DeliverResult> {
  const built = await buildTemplateWorkbook();
  return deliverXlsx(built.fileName, built.buffer);
}

/** Default export range preset for the modal. */
export function defaultRange(preset: 'month' | 'all' | 'year', today: string): { start?: string; end?: string } {
  if (preset === 'all') return {};
  if (preset === 'month') return { start: startOfMonth(today), end: today };
  return { start: `${today.slice(0, 4)}-01-01`, end: today };
}

export { addMonths };
