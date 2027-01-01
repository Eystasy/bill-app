import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Square, Sparkles, Trash, X } from 'lucide-react';
import { errorText, streamAi, type AiPreset, type AiSummary } from '../core/api';
import type { PeriodWindow } from '../core/date';
import { formatYuan } from '../core/money';
import { isDemoMode, currentToday } from '../core/session';
import type { CustomRange, PeriodPreset } from '../core/types';
import { useAppStore } from '../store/appStore';
import { useCategories, useLedgers, useTxns } from '../hooks/useCore';
import {
  buildLocalSummary,
  localAnalyze,
  PRESET_LABELS,
  PRESET_PROMPTS,
  type LocalSummary,
} from '../features/aiLocal';
import { Spinner } from './Icon';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  preset?: string;
  streaming?: boolean;
  error?: boolean;
  cached?: boolean;
}

const PRESET_ORDER: AiPreset[] = ['overview', 'save', 'where', 'anomaly', 'budget', 'settle', 'forecast'];

const HEADING_RE = /^(结论|变化|做得好与需注意|建议|可压缩分类|建议额度|结算建议|估算依据|平摊分类|补充说明|前 \d+ 大支出|突增分类|金额较大的单笔|每人已付与应摊)/;

function uid(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function AiText({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="ai-text">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="ai-gap" />;
        const heading = trimmed.match(HEADING_RE);
        if (heading && trimmed === heading[1]) {
          return (
            <div key={i} className="ai-heading">
              {trimmed}
            </div>
          );
        }
        if (/^[•\-]\s/.test(trimmed)) {
          return (
            <div key={i} className="ai-bullet">
              {trimmed.replace(/^[•\-]\s/, '')}
            </div>
          );
        }
        const numbered = trimmed.match(/^(\d+)\.\s+(.*)$/);
        if (numbered) {
          return (
            <div key={i} className="ai-num">
              <span className="ai-num-mark">{numbered[1]}</span>
              <span>{numbered[2]}</span>
            </div>
          );
        }
        return (
          <p key={i} className="ai-para">
            {trimmed}
          </p>
        );
      })}
    </div>
  );
}

function signedPct(cur: number, prev: number | undefined): string {
  if (prev === undefined) return '';
  if (prev === 0 && cur === 0) return '与上期持平';
  const d = cur - prev;
  if (d === 0) return '与上期同期持平';
  const pct = prev > 0 ? Math.round((d / prev) * 100) : null;
  return `较上期同期${d > 0 ? '多' : '少'} ${formatYuan(Math.abs(Math.round(d * 100)))}${pct === null ? '' : `（${pct > 0 ? '+' : ''}${pct}%）`}`;
}

export interface AiPanelProps {
  open: boolean;
  onClose: () => void;
  scopeKey: string;
  scopeName: string;
  win: PeriodWindow;
  preset: PeriodPreset;
  anchor: string;
  custom?: CustomRange;
}

export function AiPanel({ open, onClose, scopeKey, scopeName, win, preset, anchor, custom }: AiPanelProps) {
  const today = useAppStore((s) => s.today) || currentToday();
  const aiSeed = useAppStore((s) => s.ui.aiSeed);
  const aiEnabled = useAppStore((s) => s.aiEnabled);
  const settings = useAppStore((s) => s.settings);
  const pushToast = useAppStore((s) => s.pushToast);
  const txns = useTxns();
  const categories = useCategories();
  const ledgers = useLedgers();
  const members = useAppStore((s) => s.members);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<LocalSummary | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastSeed = useRef<number | undefined>(undefined);
  const alive = useRef(true);
  const demo = isDemoMode();

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const localSummary = useMemo(
    () =>
      buildLocalSummary({
        scopeKey,
        scopeName,
        win,
        today,
        txns,
        categories,
        ledgers,
        members,
        includeNotes: settings.includeNotesInAi,
      }),
    [scopeKey, scopeName, win, today, txns, categories, ledgers, members, settings.includeNotesInAi],
  );

  useEffect(() => {
    if (!open) return;
    setSummary(localSummary);
  }, [localSummary, open]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 120);
    return () => window.clearTimeout(t);
  }, [open]);

  const scrollToEnd = useCallback(() => {
    window.requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setMessages((prev) => prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
  }, []);

  const runDemo = useCallback(
    async (presetKey: string, question: string, history: ChatMessage[]) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      const answer = localAnalyze(presetKey, localSummary, question);
      const id = uid();
      setMessages((prev) => [...prev, { id, role: 'assistant', content: '', streaming: true, preset: presetKey }]);
      let i = 0;
      await new Promise((r) => setTimeout(r, 260));
      while (i < answer.length) {
        if (controller.signal.aborted || !alive.current) break;
        i = Math.min(answer.length, i + 3 + Math.floor(Math.random() * 5));
        const slice = answer.slice(0, i);
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, content: slice } : m)));
        scrollToEnd();
        await new Promise((r) => setTimeout(r, 18));
      }
      if (alive.current) {
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, content: answer, streaming: false } : m)));
      }
      void history;
      setBusy(false);
      abortRef.current = null;
      scrollToEnd();
    },
    [localSummary, scrollToEnd],
  );

  const runLive = useCallback(
    async (presetKey: string, question: string, history: ChatMessage[]) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      const id = uid();
      setMessages((prev) => [...prev, { id, role: 'assistant', content: '', streaming: true, preset: presetKey }]);
      let acc = '';
      let failed: string | null = null;
      try {
        await streamAi(
          {
            scope: {
              ledger_id: scopeKey,
              period: {
                preset,
                anchor,
                ...(preset === 'custom' && custom ? { start: custom.start, end: custom.end } : {}),
                today,
              },
            },
            preset: presetKey as AiPreset,
            question: question || undefined,
            history: history
              .filter((m) => !m.error && m.content.trim())
              .slice(-6)
              .map((m) => ({ role: m.role, content: m.content })),
            include_notes: settings.includeNotesInAi,
          },
          (ev) => {
            if (ev.type === 'meta' && ev.summary) {
              setSummary(ev.summary as unknown as LocalSummary);
              if (ev.cached) {
                setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, cached: true } : m)));
              }
            } else if (ev.type === 'delta') {
              acc += ev.text;
              setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, content: acc } : m)));
              scrollToEnd();
            } else if (ev.type === 'error') {
              failed = ev.message || 'AI 分析失败，请稍后再试';
            }
          },
          controller.signal,
        );
      } catch (err) {
        if (controller.signal.aborted) {
          failed = null;
        } else {
          failed = errorText(err, 'AI 分析失败，请稍后再试');
        }
      }
      if (!alive.current) return;
      setBusy(false);
      abortRef.current = null;
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== id) return m;
          if (failed && !acc) return { ...m, content: failed, streaming: false, error: true };
          if (failed) return { ...m, content: acc, streaming: false };
          return { ...m, content: acc || '（没有返回内容）', streaming: false };
        }),
      );
      scrollToEnd();
    },
    [anchor, custom, preset, scopeKey, scrollToEnd, settings.includeNotesInAi, today],
  );

  const ask = useCallback(
    (presetKey: string, explicitQuestion?: string) => {
      if (busy) return;
      const label = PRESET_LABELS[presetKey] ?? presetKey;
      const question = explicitQuestion ?? (presetKey === 'chat' ? '' : PRESET_PROMPTS[presetKey] ?? '');
      if (presetKey === 'chat' && !question.trim()) return;
      const userContent = presetKey === 'chat' ? question.trim() : explicitQuestion ? explicitQuestion : label;
      const historySnapshot = messages;
      setMessages((prev) => [...prev, { id: uid(), role: 'user', content: userContent, preset: presetKey }]);
      setInput('');
      scrollToEnd();
      if (demo) void runDemo(presetKey, presetKey === 'chat' ? question : explicitQuestion ?? '', historySnapshot);
      else void runLive(presetKey, presetKey === 'chat' ? question : explicitQuestion ?? '', historySnapshot);
    },
    [busy, demo, messages, runDemo, runLive, scrollToEnd],
  );

  // Auto-run the preset requested when the panel was opened (FAB / chips).
  useEffect(() => {
    if (!open || !aiSeed || aiSeed.nonce === lastSeed.current) return;
    lastSeed.current = aiSeed.nonce;
    if (aiSeed.preset) {
      const key = aiSeed.preset;
      window.setTimeout(() => {
        if (!alive.current) return;
        const historySnapshot: ChatMessage[] = [];
        setMessages((prev) => [...prev, { id: uid(), role: 'user', content: PRESET_LABELS[key] ?? key, preset: key }]);
        if (demo) void runDemo(key, PRESET_PROMPTS[key] ?? '', historySnapshot);
        else void runLive(key, PRESET_PROMPTS[key] ?? '', historySnapshot);
      }, 320);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, aiSeed?.nonce]);

  const submit = () => {
    const q = input.trim();
    if (!q || busy) return;
    ask('chat', q);
  };

  if (!open) return null;

  const cur = summary?.current;
  const prev = summary?.previous ?? undefined;

  return createPortal(
    <div className="ai-root" data-testid="ai-panel">
      <div className="ai-backdrop" onClick={onClose} />
      <aside className="ai-drawer" role="dialog" aria-modal="true" aria-label="AI 分析">
        <header className="ai-head">
          <div className="ai-head-main">
            <span className="ai-mark">
              <Sparkles size={18} />
            </span>
            <div>
              <strong>AI 分析</strong>
              <span>
                {scopeName} · {win.label}
              </span>
            </div>
          </div>
          <div className="ai-head-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label="清空对话"
              disabled={busy || messages.length === 0}
              onClick={() => setMessages([])}
              title="清空对话"
            >
              <Trash size={17} />
            </button>
            <button type="button" className="icon-btn" aria-label="关闭 AI 分析" onClick={onClose}>
              <X size={19} />
            </button>
          </div>
        </header>

        {summary && cur && (
          <div className="ai-facts">
            <div className="ai-fact">
              <span>本期支出</span>
              <strong>{formatYuan(Math.round(cur.expense * 100))}</strong>
              {prev && <em>{signedPct(cur.expense, prev.expense)}</em>}
            </div>
            <div className="ai-fact">
              <span>本期收入</span>
              <strong>{formatYuan(Math.round(cur.income * 100))}</strong>
              {prev && <em>{signedPct(cur.income, prev.income)}</em>}
            </div>
            <div className="ai-fact">
              <span>结余</span>
              <strong className={cur.balance < 0 ? 'is-neg' : ''}>{formatYuan(Math.round(cur.balance * 100))}</strong>
              <em>{cur.count} 笔</em>
            </div>
          </div>
        )}

        <div className="ai-presets" role="group" aria-label="快捷分析">
          {PRESET_ORDER.map((p) => (
            <button
              key={p}
              type="button"
              className="ai-chip"
              disabled={busy}
              onClick={() => {
                if (p === 'settle' && scopeKey !== 'total') {
                  pushToast('平摊对账请切到“总账本”后再试', 'info');
                  return;
                }
                ask(p);
              }}
            >
              {PRESET_LABELS[p]}
            </button>
          ))}
        </div>

        <div className="ai-messages" ref={listRef}>
          {messages.length === 0 && (
            <div className="ai-welcome">
              <div className="ai-welcome-mark">
                <Sparkles size={24} />
              </div>
              <strong>想了解{scopeName}的哪些情况？</strong>
              <p>
                {demo
                  ? '演示模式会用本机的示例数据即时分析，回答只作展示。'
                  : '我会基于当前账本和周期汇总来回答；账单原文不会离开这台设备，只有汇总数字会发给服务端。'}
              </p>
              <div className="ai-empty-stats">
                <span>本期支出 <b>{cur ? formatYuan(Math.round(cur.expense * 100)) : '—'}</b></span>
                <span>共 <b>{cur?.count ?? 0}</b> 笔</span>
              </div>
            </div>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`ai-msg ai-msg-${m.role} ${m.error ? 'is-error' : ''}`}>
              {m.role === 'assistant' && (
                <span className="ai-msg-mark">
                  <Sparkles size={13} />
                </span>
              )}
              <div className="ai-bubble">
                {m.role === 'user' ? (
                  <span>{m.content}</span>
                ) : m.content ? (
                  <>
                    <AiText text={m.content} />
                    {m.streaming && <span className="ai-caret" />}
                  </>
                ) : (
                  <span className="ai-thinking">
                    <Spinner size={14} /> 正在汇总数据并生成分析…
                  </span>
                )}
                {m.role === 'assistant' && !m.streaming && m.content && (m.cached || m.preset) && (
                  <div className="ai-bubble-foot">
                    {m.cached ? '来自缓存 · 数据未变化' : demo ? '演示回答 · 本机生成' : '仅供参考 · 不构成投资建议'}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        <footer className="ai-compose">
          {!demo && !aiEnabled && (
            <div className="ai-disabled">服务器未开启 AI 分析（未配置模型密钥），暂时无法提问。</div>
          )}
          <div className="ai-input-row">
            <textarea
              ref={inputRef}
              className="ai-input"
              placeholder={demo ? '继续追问，例如“外卖怎么省一点？”' : '继续追问，例如“周末花得比平时多吗？”'}
              rows={1}
              value={input}
              maxLength={300}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              aria-label="输入问题"
            />
            {busy ? (
              <button type="button" className="ai-send is-stop" aria-label="停止生成" onClick={stop}>
                <Square size={15} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="ai-send"
                aria-label="发送问题"
                disabled={!input.trim() || (!demo && !aiEnabled)}
                onClick={submit}
              >
                <ArrowUp size={18} strokeWidth={2.4} />
              </button>
            )}
          </div>
          <div className="ai-foot-note">
            {demo ? '演示模式 · 本机示例回答' : '只发送汇总数据，不发送账单备注原文（除非在设置中开启）'} · 按 Enter 发送
          </div>
        </footer>
      </aside>
    </div>,
    document.body,
  );
}
