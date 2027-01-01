import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BillNative } from '@bill/native';
import {
  Calendar,
  Camera,
  Image as ImageIcon,
  Check,
  ChevronDown,
  ChevronLeft,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { errorText, ocrImage } from '../core/api';
import { parseBill, type ParsedBill } from '../core/billParser';
import { addDays, formatMonthDay, isValidDay, moveMsToDay, msAtLocalTime } from '../core/date';
import { hapticLight } from '../core/haptics';
import { base64ToBlob, blobToBase64, blobToDataUrl, compressImage } from '../core/image';
import {
  emptyKeypad,
  evaluateKeypad,
  keypadBackspace,
  keypadDigit,
  keypadDisplay,
  keypadDot,
  keypadFromCents,
  keypadOp,
  type KeypadState,
} from '../core/keypad';
import { formatYuan } from '../core/money';
import { isDemoMode, isNativeClient, currentToday } from '../core/session';
import { splitCents, splitSum } from '../core/split';
import type { Category, Kind, Txn } from '../core/types';
import { getDb } from '../db/db';
import {
  createTxn,
  learnMerchant,
  learnedCategoryMap,
  updateTxn,
  validateSplit,
} from '../db/repo';
import { useAppStore } from '../store/appStore';
import { useCategories, useLedgers, useTxns } from '../hooks/useCore';
import { Avatar, CategoryIcon, Spinner } from './Icon';
import { DatePicker } from './DatePicker';
import { CheckMark, ConfirmDialog, Overlay, Segmented } from './Ui';

const BIG_AMOUNT_CENTS = 10_000_000; // ¥100,000.00

interface OcrDraft {
  busy: boolean;
  lines: string[];
  parsed: ParsedBill | null;
  thumb: string | null;
  dayNeedsConfirm: boolean;
}

const OCR_IDLE: OcrDraft = { busy: false, lines: [], parsed: null, thumb: null, dayNeedsConfirm: false };

const DEMO_OCR_LINES = [
  '美团外卖',
  '订单号 2026122008301122',
  '商品金额 ¥35.80',
  '优惠 -¥5.00',
  '实付 ¥30.80',
  '支付时间 2026-12-20 12:30',
];

function demoReceiptSvg(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="220" viewBox="0 0 180 220">
  <rect width="180" height="220" rx="14" fill="#fbf7f4"/>
  <rect x="34" y="12" width="112" height="196" rx="8" fill="#fff" stroke="#efe7e3"/>
  <circle cx="57" cy="40" r="13" fill="#FFD34D"/>
  <text x="57" y="45" font-size="14" text-anchor="middle" fill="#7A4A00" font-family="Arial">¥</text>
  <text x="77" y="38" font-size="11" font-weight="700" fill="#1C1C1E" font-family="PingFang SC, Microsoft YaHei, sans-serif">美团外卖</text>
  <text x="77" y="51" font-size="7" fill="#989CA6" font-family="Arial">2026-12-20 12:30</text>
  <line x1="44" y1="64" x2="136" y2="64" stroke="#f4f0ee" stroke-dasharray="3 3"/>
  <text x="46" y="84" font-size="8" fill="#8E8E93" font-family="PingFang SC, Microsoft YaHei, sans-serif">商品金额</text>
  <text x="132" y="84" font-size="8" text-anchor="end" fill="#3A3A3C" font-family="Arial">¥35.80</text>
  <text x="46" y="100" font-size="8" fill="#8E8E93" font-family="PingFang SC, Microsoft YaHei, sans-serif">优惠</text>
  <text x="132" y="100" font-size="8" text-anchor="end" fill="#E56A64" font-family="Arial">-¥5.00</text>
  <line x1="44" y1="112" x2="136" y2="112" stroke="#f4f0ee" stroke-dasharray="3 3"/>
  <text x="46" y="131" font-size="9" fill="#1C1C1E" font-family="PingFang SC, Microsoft YaHei, sans-serif">实付</text>
  <text x="134" y="133" font-size="15" font-weight="800" text-anchor="end" fill="#1C1C1E" font-family="Arial">¥30.80</text>
  <rect x="46" y="150" width="88" height="18" rx="9" fill="#faf2ee"/>
  <text x="90" y="162" font-size="7" text-anchor="middle" fill="#ee5037" font-family="PingFang SC, Microsoft YaHei, sans-serif">已支付 · 示例账单</text>
  <rect x="44" y="180" width="36" height="3" rx="1.5" fill="#f1ebe8"/>
  <rect x="86" y="180" width="54" height="3" rx="1.5" fill="#f1ebe8"/>
  <rect x="44" y="189" width="64" height="3" rx="1.5" fill="#f1ebe8"/>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function dateChipLabel(day: string, today: string): string {
  if (day === today) return '今天';
  if (day === addDays(today, -1)) return '昨天';
  if (day === addDays(today, 1)) return '明天';
  const year = day.slice(0, 4) !== today.slice(0, 4) ? `${day.slice(0, 4)}年` : '';
  return `${year}${formatMonthDay(day)}`;
}

export function QuickAdd({ mode = 'overlay' }: { mode?: 'overlay' | 'page' }) {
  const navigate = useNavigate();
  const today = useAppStore((s) => s.today) || currentToday();
  const userId = useAppStore((s) => s.user?.id ?? '');
  const members = useAppStore((s) => s.members);
  const settings = useAppStore((s) => s.settings);
  const quickEditId = useAppStore((s) => s.ui.quickEditId);
  const quickSource = useAppStore((s) => s.ui.quickSource);
  const quickOcrRequest = useAppStore((s) => s.ui.quickOcrRequest);
  const closeQuick = useAppStore((s) => s.closeQuick);
  const pushToast = useAppStore((s) => s.pushToast);

  const categories = useCategories();
  const ledgers = useLedgers();
  const txns = useTxns();

  const myLedgers = useMemo(
    () => ledgers.filter((l) => !l.deleted && l.owner_id === userId).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
    [ledgers, userId],
  );
  const allMembers = useMemo(() => {
    if (members.length > 0) return members;
    const u = useAppStore.getState().user;
    return u ? [{ id: u.id, username: u.username, display_name: u.display_name, avatar: u.avatar ?? null, is_admin: u.is_admin, ledger_id: '', ledger_name: '', ledger_avatar: null }] : [];
  }, [members]);

  const [kind, setKind] = useState<Kind>('expense');
  const [keypad, setKeypad] = useState<KeypadState>(emptyKeypad);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [ledgerId, setLedgerId] = useState<string>(() => myLedgers[0]?.id ?? '');
  const [day, setDay] = useState<string>(today);
  const [note, setNote] = useState('');
  const [splitOn, setSplitOn] = useState(false);
  const [splitMembers, setSplitMembers] = useState<string[]>(() => members.map((m) => m.id));
  const [editing, setEditing] = useState<Txn | null>(null);
  const [occurredAt, setOccurredAt] = useState<number | null>(null);
  const [ocr, setOcr] = useState<OcrDraft>(OCR_IDLE);
  const [saving, setSaving] = useState(false);
  const [bigConfirm, setBigConfirm] = useState(false);
  const [sheet, setSheet] = useState<'none' | 'ledger' | 'split' | 'date'>('none');
  const [shake, setShake] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dateOpen, setDateOpen] = useState(false);
  const lastOcrReq = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Default ledger once ledgers arrive (live pull may finish after mount).
  useEffect(() => {
    if (editing) return;
    if (!ledgerId || !myLedgers.some((l) => l.id === ledgerId)) {
      if (myLedgers[0]) setLedgerId(myLedgers[0].id);
    }
  }, [myLedgers, ledgerId, editing]);

  useEffect(() => {
    if (splitMembers.length === 0 && allMembers.length > 0) setSplitMembers(allMembers.map((m) => m.id));
  }, [allMembers, splitMembers.length]);

  // Load a transaction for editing.
  useEffect(() => {
    if (!quickEditId) return;
    let active = true;
    void (async () => {
      try {
        const t = await getDb().txns.get(quickEditId);
        if (!active) return;
        if (!t || t.deleted) {
          pushToast('这笔账单已不存在或已删除', 'error');
          return;
        }
        setEditing(t);
        setKind(t.kind);
        setKeypad(keypadFromCents(t.amount_cents));
        setCategoryId(t.category_id);
        setLedgerId(t.ledger_id);
        setDay(t.day);
        setNote(t.note);
        setOccurredAt(t.occurred_at);
        setSplitOn(!!t.split);
        setSplitMembers(t.split ? Object.keys(t.split) : allMembers.map((m) => m.id));
        setOcr(OCR_IDLE);
      } catch (err) {
        pushToast(errorText(err, '读取账单失败'), 'error');
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickEditId]);

  const cats = useMemo(
    () =>
      categories
        .filter((c) => !c.deleted && !c.archived && c.kind === kind)
        .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'zh-CN')),
    [categories, kind],
  );

  const selectedCategory: Category | undefined = cats.find((c) => c.id === categoryId);
  const cents = evaluateKeypad(keypad);
  const validAmount = cents !== null && cents > 0;
  const validSelection = validAmount && !!selectedCategory;
  const splitMembersList = allMembers.filter((m) => splitMembers.includes(m.id));
  const splitPreview = validAmount && splitMembersList.length > 0 ? splitCents(cents!, splitMembersList.map((m) => m.id)) : null;
  const splitInvalid = kind === 'expense' && splitOn && (splitMembersList.length === 0 || (validAmount && splitSum(splitPreview) !== cents));
  const isOcr = !!ocr.parsed;
  const primaryLabel = isOcr ? '确认入账' : editing ? '保存修改' : '保存';
  const ledger = myLedgers.find((l) => l.id === ledgerId);
  const display = keypadDisplay(keypad);
  const showEquals = keypad.expr.includes('+') || keypad.expr.includes('-');
  const duplicate =
    isOcr && validAmount
      ? txns.find(
          (t) =>
            !t.deleted &&
            t.ledger_id === ledgerId &&
            t.day === day &&
            t.amount_cents === cents &&
            t.id !== editing?.id,
        )
      : undefined;
  const ocrBusy = ocr.busy;

  const flash = useCallback((message: string) => {
    useAppStore.getState().pushToast(message, 'warn');
    setShake(true);
    window.setTimeout(() => {
      if (alive.current) setShake(false);
    }, 420);
  }, []);

  const close = useCallback(() => {
    if (mode === 'overlay') closeQuick();
    else navigate('/');
  }, [mode, closeQuick, navigate]);

  // ---- OCR: apply parsed draft (never saves by itself) ----
  const applyOcrLines = useCallback(
    (lines: string[], thumb: string | null, parsed: ParsedBill) => {
      const expenseCats = categories.filter((c) => !c.deleted && !c.archived && c.kind === 'expense');
      let cid: string | null = null;
      if (parsed.categoryName) cid = expenseCats.find((c) => c.name === parsed.categoryName)?.id ?? null;
      setKind('expense');
      setEditing(null);
      setKeypad(parsed.cents ? keypadFromCents(parsed.cents) : emptyKeypad());
      setCategoryId(cid);
      setNote((parsed.merchant || '').slice(0, 60));
      setDay(today);
      setOccurredAt(null);
      const cat = expenseCats.find((c) => c.id === cid);
      setSplitOn(!!cat?.is_split);
      setSplitMembers(allMembers.map((m) => m.id));
      setOcr({ busy: false, lines, parsed, thumb, dayNeedsConfirm: false });
      if (parsed.cents) void hapticLight(false);
    },
    [categories, today, allMembers],
  );

  const runOcrLines = useCallback(
    async (loader: () => Promise<{ lines: string[]; thumb: string | null }>) => {
      setOcr({ busy: true, lines: [], parsed: null, thumb: null, dayNeedsConfirm: false });
      try {
        const { lines, thumb } = await loader();
        if (!alive.current) return;
        const clean = lines.map((l) => l.trim()).filter(Boolean);
        if (clean.length === 0) throw new Error('没有识别到文字，请换一张更清晰的账单图片');
        const learned = await learnedCategoryMap();
        const parsed = parseBill(clean, learned);
        if (!alive.current) return;
        applyOcrLines(clean, thumb, parsed);
      } catch (err) {
        if (!alive.current) return;
        setOcr(OCR_IDLE);
        pushToast(errorText(err, '识别失败，请重试'), 'error');
      }
    },
    [applyOcrLines, pushToast],
  );

  const startClipboardOcr = useCallback(() => {
    if (isDemoMode()) {
      void runOcrLines(async () => {
        await new Promise((r) => setTimeout(r, 450));
        return { lines: DEMO_OCR_LINES, thumb: demoReceiptSvg() };
      });
      return;
    }
    if (isNativeClient() && !('__TAURI_INTERNALS__' in window)) {
      void runOcrLines(async () => {
        const clip = await BillNative.readClipboardImage();
        if (!clip.base64) throw new Error('剪贴板里没有图片。请先截屏并拷贝到剪贴板，再运行“截图记账”快捷指令');
        const small = await compressImage(base64ToBlob(clip.base64), 100 * 1024);
        const base64 = await blobToBase64(small);
        const res = await BillNative.recognize({ base64 });
        return { lines: res.lines ?? [], thumb: `data:image/jpeg;base64,${base64}` };
      });
      return;
    }
    // Desktop / web: pick a screenshot file (Ctrl+V paste is also supported).
    fileInputRef.current?.click();
  }, [runOcrLines]);

  const onPickFile = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        pushToast('请选择账单图片', 'warn');
        return;
      }
      void runOcrLines(async () => {
        if (isDemoMode()) {
          await new Promise((r) => setTimeout(r, 450));
          return { lines: DEMO_OCR_LINES, thumb: demoReceiptSvg() };
        }
        if (isNativeClient() && !('__TAURI_INTERNALS__' in window)) {
          // iOS: on-device Vision, the original image never leaves the phone.
          const b64 = await blobToBase64(await compressImage(file, 100 * 1024));
          const res = await BillNative.recognize({ base64: b64 });
          return { lines: res.lines ?? [], thumb: `data:image/jpeg;base64,${b64}` };
        }
        if (!useAppStore.getState().ocrEnabled) {
          throw new Error('服务器未开启截图识别');
        }
        // Server OCR: re-encode (drops EXIF/GPS), then compress to <=100KB before upload.
        const compressed = await compressImage(file, 100 * 1024);
        const thumb = await blobToDataUrl(compressed);
        const lines = await ocrImage(compressed);
        return { lines, thumb };
      });
    },
    [runOcrLines, pushToast],
  );

  // URL scheme / FAB with ocr=1 opens the confirmation draft straight away.
  useEffect(() => {
    if (mode === 'overlay') {
      if (quickSource !== 'shortcut' || quickOcrRequest <= 0) return;
      if (lastOcrReq.current === quickOcrRequest) return;
      lastOcrReq.current = quickOcrRequest;
      startClipboardOcr();
      return;
    }
    // Standalone /quick?ocr=1 (URL scheme fallback / deep link).
    if (new URLSearchParams(window.location.search).get('ocr') !== '1') return;
    if (lastOcrReq.current === -1) return;
    lastOcrReq.current = -1;
    startClipboardOcr();
  }, [mode, quickSource, quickOcrRequest, startClipboardOcr]);

  // Ctrl+V with an image (Windows/web) starts OCR. Text pastes into notes stay untouched.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items || items.length === 0) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            onPickFile(file);
          }
          return;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [onPickFile]);

  // ---- Actions ----
  const changeKind = (next: Kind) => {
    if (next === kind) return;
    setKind(next);
    if (next === 'income') {
      setSplitOn(false);
    }
    if (selectedCategory && selectedCategory.kind !== next) setCategoryId(null);
    if (ocr.parsed) {
      // Editing fields is allowed in OCR confirmation; keep the draft and clear the "untouched" state only.
    }
  };

  const pickCategory = (cat: Category) => {
    setCategoryId(cat.id);
    if (cat.is_split && kind === 'expense') {
      setSplitOn(true);
      if (splitMembers.length === 0) setSplitMembers(allMembers.map((m) => m.id));
    }
  };

  const setDayFromInput = (value: string) => {
    if (!isValidDay(value)) return;
    setDay(value);
    if (ocr.parsed && ocr.dayNeedsConfirm) setOcr((o) => ({ ...o, dayNeedsConfirm: false }));
  };

  const resetForNext = () => {
    setKeypad(emptyKeypad());
    setNote('');
    setOcr(OCR_IDLE);
    setDay(today);
    setOccurredAt(null);
    setEditing(null);
    const cat = cats.find((c) => c.id === categoryId);
    setSplitOn(!!cat?.is_split && cat.kind === 'expense');
    if (cat?.is_split) setSplitMembers(allMembers.map((m) => m.id));
  };

  const doSave = async (keepOpen: boolean) => {
    if (saving) return;
    if (cents === null || cents <= 0) {
      flash('请输入大于 0 的金额');
      return;
    }
    if (!selectedCategory || selectedCategory.kind !== kind) {
      flash('请先选择分类');
      return;
    }
    if (splitInvalid) {
      flash(splitMembersList.length === 0 ? '平摊至少需要选择一位成员' : '平摊份额与金额不一致，请调整参与人');
      return;
    }
    if (!ledgerId || !myLedgers.some((l) => l.id === ledgerId)) {
      pushToast('找不到可记账的本人账本，请稍后重试', 'error');
      return;
    }
    setSaving(true);
    try {
      const split = kind === 'expense' && splitOn && !splitInvalid ? splitCents(cents, splitMembersList.map((m) => m.id)) : null;
      const isToday = day === today;
      let at: number;
      if (editing) {
        const base = occurredAt ?? editing.occurred_at;
        at = day === editing.day && base === editing.occurred_at ? base : moveMsToDay(base, day);
      } else if (occurredAt) {
        at = moveMsToDay(occurredAt, day);
      } else if (isToday) {
        at = Date.now();
      } else {
        at = msAtLocalTime(day, 12, 0);
      }

      if (editing) {
        await updateTxn(editing.id, {
          kind,
          amount_cents: cents,
          category_id: selectedCategory.id,
          note,
          day,
          occurred_at: at,
          split,
        });
        pushToast('账单已更新', 'success');
      } else {
        // Double-check the split snapshot before it enters the ledger.
        if (split) validateSplit(kind, cents, split);
        await createTxn({
          ledger_id: ledgerId,
          kind,
          amount_cents: cents,
          category_id: selectedCategory.id,
          note,
          day,
          occurred_at: at,
          source: isOcr ? 'ocr' : quickSource === 'shortcut' ? 'shortcut' : 'manual',
          split,
        });
        if (isOcr && ocr.parsed?.merchant) {
          await learnMerchant(ocr.parsed.merchant, { id: selectedCategory.id, name: selectedCategory.name }).catch(() => undefined);
        }
        pushToast(kind === 'expense' ? `已记一笔支出 ${formatYuan(cents)}` : `已记一笔收入 ${formatYuan(cents)}`, 'success');
      }
      await hapticLight(settings.hapticOnSave);

      if (editing || !keepOpen) {
        setOcr(OCR_IDLE);
        if (mode === 'overlay') closeQuick();
        else navigate('/');
      } else {
        resetForNext();
      }
    } catch (err) {
      pushToast(errorText(err, '保存失败，请重试'), 'error');
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const requestSave = (keepOpen: boolean) => {
    if (cents !== null && cents > BIG_AMOUNT_CENTS) {
      pendingKeepOpen.current = keepOpen;
      setBigConfirm(true);
      return;
    }
    void doSave(keepOpen);
  };
  const pendingKeepOpen = useRef(false);

  const pressKey = (key: string) => {
    if (ocrBusy) return;
    if (/^\d$/.test(key)) setKeypad((s) => keypadDigit(s, key));
    else if (key === '.') setKeypad((s) => keypadDot(s));
    else if (key === '-') setKeypad((s) => keypadOp(s, '-'));
    else if (key === '+') setKeypad((s) => keypadOp(s, '+'));
    else if (key === 'back') setKeypad((s) => keypadBackspace(s));
  };

  const cancelOcrDraft = () => {
    setOcr(OCR_IDLE);
    resetForNext();
    pushToast('已取消识别结果，未入账', 'info');
  };

  const toggleSplitMember = (id: string) => {
    setSplitMembers((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const fmtShare = (id: string) => (splitPreview && splitPreview[id] !== undefined ? formatYuan(splitPreview[id]) : '—');

  const body = (
    <div
      className={`quick-add mode-${mode} kind-${kind} ${ocrBusy ? 'is-busy' : ''}`}
      data-testid="quick-add"
      role={mode === 'overlay' ? 'dialog' : undefined}
      aria-modal={mode === 'overlay' ? true : undefined}
      aria-label={editing ? '编辑账单' : '记一笔'}
    >
      <header className="quick-head">
        {mode === 'overlay' ? (
          <button type="button" className="icon-btn quick-close" aria-label="关闭记账" onClick={close}>
            <X size={22} />
          </button>
        ) : (
          <button type="button" className="icon-btn quick-close" aria-label="返回" onClick={() => navigate('/')}>
            <ChevronLeft size={24} />
          </button>
        )}
        <Segmented
          value={kind}
          onChange={changeKind}
          className="quick-kind"
          options={[
            { value: 'expense', label: '支出' },
            { value: 'income', label: '收入' },
          ]}
        />
        <button type="button" className="icon-btn quick-more" aria-label="完成" onClick={() => requestSave(false)} disabled={!validSelection || saving}>
          <Check size={22} />
        </button>
      </header>

      {isOcr && (
        <div className="ocr-banner" data-testid="ocr-banner">
          {ocr.thumb ? <img className="ocr-thumb" src={ocr.thumb} alt="待确认的账单图片" /> : <div className="ocr-thumb ocr-thumb-empty"><Camera size={20} /></div>}
          <div className="ocr-banner-main">
            <strong>识别结果待确认</strong>
            <span>{isDemoMode() ? '演示截图 · 识别结果不会自动入账，请核对后点击“确认入账”' : '请核对名称和金额，选好分类后确认入账'}</span>
          </div>
          <button type="button" className="ocr-cancel" onClick={cancelOcrDraft}>
            取消
          </button>
        </div>
      )}

      {isOcr && ocr.parsed && ocr.parsed.candidates.length > 1 && (
        <div className="ocr-candidates" aria-label="识别到的金额候选">
          <span className="ocr-candidates-label">识别到的金额</span>
          {ocr.parsed.candidates.slice(0, 5).map((c) => (
            <button
              key={c}
              type="button"
              className={`ocr-candidate ${cents === c ? 'is-active' : ''}`}
              onClick={() => setKeypad(keypadFromCents(c))}
            >
              {formatYuan(c)}
            </button>
          ))}
        </div>
      )}

      <div className="cat-grid" role="listbox" aria-label={kind === 'expense' ? '支出分类' : '收入分类'}>
        {cats.map((c) => {
          const active = categoryId === c.id;
          return (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={active}
              className={`cat-cell ${active ? 'is-active' : ''}`}
              onClick={() => pickCategory(c)}
            >
              <CategoryIcon icon={c.icon} name={c.name} active={active} tone={kind} size={46} />
              <span className="cat-cell-name">{c.name}</span>
            </button>
          );
        })}
        <button
          type="button"
          className="cat-cell cat-cell-add"
          onClick={() => {
            if (mode === 'overlay') closeQuick();
            navigate('/ledgers?tab=categories');
          }}
        >
          <span className="cat-add-circle">
            <span className="cat-add-plus">＋</span>
          </span>
          <span className="cat-cell-name">添加</span>
        </button>
      </div>

      <div className="quick-spacer" />

      {isOcr && ocr.dayNeedsConfirm && (
        <div className="ocr-note ocr-note-warn">
          识别到的日期可能不准确，当前为 {formatMonthDay(day)}，请点下方日期确认或修改。
        </div>
      )}
      {duplicate && (
        <div className="ocr-note ocr-note-dup">
          可能重复：{dateChipLabel(duplicate.day, today)}在这个账本已有一笔 {formatYuan(duplicate.amount_cents)} 的{formatMonthDay(duplicate.day)}账单，请确认后再入账。
        </div>
      )}

      <div className="chips-row">
        <button type="button" className="chip" onClick={() => setSheet('ledger')} aria-label="选择账本">
          <Wallet size={15} />
          <span className="chip-text">{ledger ? ledger.name : '我的账本'}</span>
          <ChevronDown size={13} />
        </button>
        <button type="button" onClick={() => setDateOpen(true)} aria-label="选择日期和时间" className={`chip chip-date ${ocr.dayNeedsConfirm ? 'is-warn' : ''}`}>
          <Calendar size={15} />
          <span className="chip-text">{isOcr && ocr.dayNeedsConfirm ? `请确认 ${formatMonthDay(day)}` : dateChipLabel(day, today)}</span>
          <ChevronDown size={13} />
        </button>
        {kind === 'expense' && (
          <button
            type="button"
            className={`chip chip-split ${splitOn ? 'is-active' : ''}`}
            onClick={() => setSheet('split')}
            aria-label="平摊设置"
          >
            <Users size={15} />
            <span className="chip-text">{splitOn ? `平摊 ${splitMembersList.length}人` : '平摊'}</span>
          </button>
        )}
        <button type="button" className="chip chip-ocr" onClick={() => fileInputRef.current?.click()} aria-label="图片识别">
          <ImageIcon size={15} />
          <span className="chip-text">图片</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="visually-hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            onPickFile(f);
          }}
        />
      </div>

      {splitOn && kind === 'expense' && (
        <div className="split-inline">
          {splitPreview && splitMembersList.length > 0 ? (
            splitMembersList.map((m) => (
              <span key={m.id} className="split-inline-item">
                {m.display_name} {formatYuan(splitPreview[m.id] ?? 0)}
              </span>
            ))
          ) : (
            <span className="split-inline-item is-warn">请选择平摊成员</span>
          )}
        </div>
      )}

      <div className={`amount-row ${shake ? 'shake' : ''}`} data-testid="amount-display">
        <span className="amount-currency">¥</span>
        <span className={`amount-value ${keypad.expr ? '' : 'is-empty'}`}>{display}</span>
      </div>
      <div className="amount-sub">
        {showEquals && validAmount ? `= ${formatYuan(cents!)}` : isOcr ? '请核对后确认入账' : editing ? '修改后保存' : '\u00a0'}
      </div>

      <div className="note-row">
        <input
          className="note-input"
          type="text"
          inputMode="text"
          enterKeyHint="done"
          placeholder={isOcr ? '备注（可修改）' : '点此添加备注…'}
          aria-label="备注"
          value={note}
          maxLength={120}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>

      <div className="keypad" role="group" aria-label="金额键盘">
        {['1', '2', '3'].map((k) => (
          <button key={k} type="button" className="key key-num" data-key={k} onClick={() => pressKey(k)}>
            {k}
          </button>
        ))}
        <button type="button" className="key key-fn" data-key="back" aria-label="退格" onClick={() => pressKey('back')}>
          ⌫
        </button>
        {['4', '5', '6'].map((k) => (
          <button key={k} type="button" className="key key-num" data-key={k} onClick={() => pressKey(k)}>
            {k}
          </button>
        ))}
        <button type="button" className={`key key-fn ${keypad.expr.endsWith('-') ? 'is-active' : ''}`} data-key="-" aria-label="减" onClick={() => pressKey('-')}>
          −
        </button>
        {['7', '8', '9'].map((k) => (
          <button key={k} type="button" className="key key-num" data-key={k} onClick={() => pressKey(k)}>
            {k}
          </button>
        ))}
        <button type="button" className={`key key-fn ${keypad.expr.endsWith('+') ? 'is-active' : ''}`} data-key="+" aria-label="加" onClick={() => pressKey('+')}>
          ＋
        </button>
        <button
          type="button"
          className="key key-again"
          data-key="again"
          disabled={!validSelection || saving || splitInvalid || ocrBusy}
          onClick={() => requestSave(true)}
        >
          再记
        </button>
        <button type="button" className="key key-num" data-key="0" onClick={() => pressKey('0')}>
          0
        </button>
        <button type="button" className="key key-num" data-key="." onClick={() => pressKey('.')}>
          .
        </button>
        <button
          type="button"
          className={`key key-save ${isOcr ? 'is-ocr' : ''}`}
          data-key="save"
          disabled={!validSelection || saving || splitInvalid || ocrBusy}
          onClick={() => requestSave(false)}
        >
          {saving ? <Spinner size={18} /> : primaryLabel}
        </button>
      </div>

      {ocrBusy && (
        <div className="ocr-busy" role="status">
          <Spinner size={22} />
          <span>{isDemoMode() ? '正在识别示例截图…' : isNativeClient() ? '正在本机识别…' : '正在识别图片…'}</span>
        </div>
      )}
      {saving && <div className="quick-saving-mask" aria-hidden="true" />}
    </div>
  );

  // ---- Sheets & dialogs (rendered inside the same subtree; portals go to body) ----
  const sheets = (
    <>
      {dateOpen && (
        <DatePicker
          day={day}
          time={{ h: new Date(occurredAt ?? editing?.occurred_at ?? Date.now()).getHours(), m: new Date(occurredAt ?? editing?.occurred_at ?? Date.now()).getMinutes() }}
          onClose={() => setDateOpen(false)}
          onConfirm={(d, h, m) => {
            setDayFromInput(d);
            setOccurredAt(msAtLocalTime(d, h, m));
            setDateOpen(false);
          }}
        />
      )}
      <Overlay open={sheet === 'ledger'} onClose={() => setSheet('none')} variant="sheet" className="pick-sheet">
        <div className="sheet-handle" />
        <h3 className="sheet-title">记入哪个账本</h3>
        <p className="sheet-sub">只能记入自己的账本；总账本和他人的账本仅可查看。</p>
        <div className="pick-list">
          {myLedgers.map((l) => (
            <button
              key={l.id}
              type="button"
              className={`pick-row ${l.id === ledgerId ? 'is-active' : ''}`}
              onClick={() => {
                setLedgerId(l.id);
                setSheet('none');
              }}
            >
              <Avatar value={l.avatar} size={40} fallback="📒" />
              <span className="pick-row-main">
                <strong>{l.name}</strong>
                <span>我的账本</span>
              </span>
              <CheckMark checked={l.id === ledgerId} />
            </button>
          ))}
          {myLedgers.length === 0 && <div className="pick-empty">还没有自己的账本，请先同步或重新登录。</div>}
        </div>
      </Overlay>

      <Overlay open={sheet === 'split'} onClose={() => setSheet('none')} variant="sheet" className="split-sheet">
        <div className="sheet-handle" />
        <h3 className="sheet-title">平摊设置</h3>
        <p className="sheet-sub">每个人的份额会写进这笔账单的历史快照，之后成员变化不影响它。</p>
        <div className="split-total-row">
          <span>共 {splitMembersList.length} 人平摊</span>
          <strong>{validAmount ? formatYuan(cents!) : '¥0.00'}</strong>
        </div>
        <div className="pick-list">
          {allMembers.map((m) => {
            const on = splitMembers.includes(m.id);
            return (
              <button key={m.id} type="button" className={`pick-row ${on ? 'is-active' : ''}`} onClick={() => toggleSplitMember(m.id)}>
                <Avatar value={m.avatar} size={38} fallback={m.display_name.slice(0, 1)} />
                <span className="pick-row-main">
                  <strong>{m.display_name}{m.id === userId ? '（我）' : ''}</strong>
                  <span>{splitOn && on ? `应摊 ${fmtShare(m.id)}` : on ? '已参与（平摊未开启）' : '不参与'}</span>
                </span>
                <CheckMark checked={on} />
              </button>
            );
          })}
        </div>
        <div className="split-sheet-summary">
          {splitOn && splitMembersList.length > 0 && validAmount
            ? `按金额均摊，余数自动分给排在前面的成员；合计 ${formatYuan(splitSum(splitPreview))}`
            : '选好参与人后，点击“完成平摊”生效。'}
        </div>
        <div className="sheet-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setSplitOn(false);
              setSheet('none');
            }}
          >
            不平摊
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (splitMembersList.length === 0) {
                pushToast('请至少选择一位平摊成员', 'warn');
                return;
              }
              setSplitOn(true);
              if (splitMembers.length === 0) setSplitMembers(allMembers.map((m) => m.id));
              setSheet('none');
            }}
          >
            完成平摊
          </button>
        </div>
      </Overlay>

      <ConfirmDialog
        open={bigConfirm}
        title="确认金额"
        message={
          <>
            这笔{kind === 'expense' ? '支出' : '收入'}金额为 <strong>{cents !== null ? formatYuan(cents) : ''}</strong>，超过 ¥100,000，请确认没有多打零。
          </>
        }
        confirmLabel="确认保存"
        onCancel={() => setBigConfirm(false)}
        onConfirm={() => {
          setBigConfirm(false);
          void doSave(pendingKeepOpen.current);
        }}
      />
    </>
  );

  if (mode === 'overlay') {
    return (
      <>
        <Overlay open onClose={close} variant="auto" className="quick-overlay-panel">
          {body}
        </Overlay>
        {sheets}
      </>
    );
  }
  return (
    <div className="quick-page">
      {body}
      {sheets}
    </div>
  );
}
