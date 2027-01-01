import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { formatYuan } from '../core/money';
import { useAppStore } from '../store/appStore';
import { useCategories, useLedgers, useTxns } from '../hooks/useCore';
import { CategoryIcon } from './Icon';
import { formatMonthDay } from '../core/date';

export function SearchOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const txns = useTxns();
  const categories = useCategories();
  const ledgers = useLedgers();
  const navigate = useNavigate();
  const setHomeScope = useAppStore((s) => s.setHomeScope);
  const setHomeMonth = useAppStore((s) => s.setHomeMonth);
  const setDetail = useAppStore((s) => s.setDetail);

  useEffect(() => {
    if (open) {
      setQuery('');
      window.setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const catName = (id: string) => categories.find((c) => c.id === id)?.name ?? '';
    const ledgerName = (id: string) => ledgers.find((l) => l.id === id)?.name ?? '';
    return txns
      .filter((t) => !t.deleted)
      .filter((t) => {
        const hay = `${t.note} ${catName(t.category_id)} ${ledgerName(t.ledger_id)} ${t.day} ${(t.amount_cents / 100).toFixed(2)}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => b.occurred_at - a.occurred_at)
      .slice(0, 40);
  }, [query, txns, categories, ledgers]);

  if (!open) return null;

  const pick = (id: string, day: string) => {
    setHomeScope('total');
    setHomeMonth(day.slice(0, 7));
    setDetail(id);
    navigate('/');
    onClose();
  };

  return createPortal(
    <div className="overlay-root" data-variant="dialog">
      <div className="overlay-backdrop" onClick={onClose} />
      <div className="overlay-panel search-panel" role="dialog" aria-modal="true" aria-label="搜索账单">
        <div className="search-bar">
          <Search size={19} className="search-ico" />
          <input
            ref={inputRef}
            className="search-input"
            placeholder="搜索备注、分类、金额或日期…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索账单"
          />
          <button type="button" className="icon-btn" aria-label="关闭搜索" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="search-results">
          {!query.trim() && <div className="search-hint">输入关键词快速找到一笔账单，例如“房贷”“外卖”“35.80”</div>}
          {query.trim() && results.length === 0 && <div className="search-hint">没有找到匹配的账单</div>}
          {results.map((t) => {
            const cat = categories.find((c) => c.id === t.category_id);
            return (
              <button key={t.id} type="button" className="search-row" onClick={() => pick(t.id, t.day)}>
                <CategoryIcon icon={cat?.icon} name={cat?.name} size={38} tone={t.kind} />
                <span className="search-row-main">
                  <span className="search-row-title">
                    {cat?.name ?? '未分类'}
                    {t.note ? <em> · {t.note}</em> : null}
                  </span>
                  <span className="search-row-sub">
                    {formatMonthDay(t.day)} · {ledgers.find((l) => l.id === t.ledger_id)?.name ?? '账本'}
                  </span>
                </span>
                <span className={`search-row-amount ${t.kind}`}>
                  {t.kind === 'expense' ? '-' : '+'}
                  {formatYuan(t.amount_cents)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
