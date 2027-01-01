import { useState } from 'react';
import { Overlay } from './Ui';

const pad = (n: number) => String(n).padStart(2, '0');

interface Props {
  day: string;
  /** 传入则同时选择时间 */
  time?: { h: number; m: number };
  onClose: () => void;
  onConfirm: (day: string, h: number, m: number) => void;
}

export function DatePicker({ day, time, onClose, onConfirm }: Props) {
  const [sel, setSel] = useState(day);
  const [ym, setYm] = useState(() => ({ y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)) }));
  const [h, setH] = useState(time?.h ?? 0);
  const [min, setMin] = useState(time?.m ?? 0);
  const move = (n: number) => {
    const d = new Date(ym.y, ym.m - 1 + n, 1);
    setYm({ y: d.getFullYear(), m: d.getMonth() + 1 });
  };
  const blanks = new Date(ym.y, ym.m - 1, 1).getDay();
  const count = new Date(ym.y, ym.m, 0).getDate();

  return (
    <Overlay open onClose={onClose} variant="sheet" className="date-sheet">
      <div className="dp">
        <div className="dp-head">
          <button type="button" onClick={() => move(-12)} aria-label="上一年">«</button>
          <button type="button" onClick={() => move(-1)} aria-label="上个月">‹</button>
          <strong>{ym.y}年{ym.m}月</strong>
          <button type="button" onClick={() => move(1)} aria-label="下个月">›</button>
          <button type="button" onClick={() => move(12)} aria-label="下一年">»</button>
        </div>
        <div className="dp-grid">
          {['日', '一', '二', '三', '四', '五', '六'].map((w) => <span key={w}>周{w}</span>)}
          {Array.from({ length: blanks }, (_, i) => <span key={`b${i}`} />)}
          {Array.from({ length: count }, (_, i) => {
            const v = `${ym.y}-${pad(ym.m)}-${pad(i + 1)}`;
            return (
              <button type="button" key={v} className={v === sel ? 'is-active' : ''} onClick={() => setSel(v)}>{i + 1}</button>
            );
          })}
        </div>
        {time && (
          <div className="dp-time">
            <span>时间</span>
            <select aria-label="时" value={h} onChange={(e) => setH(Number(e.target.value))}>
              {Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{pad(i)}时</option>)}
            </select>
            <select aria-label="分" value={min} onChange={(e) => setMin(Number(e.target.value))}>
              {Array.from({ length: 60 }, (_, i) => <option key={i} value={i}>{pad(i)}分</option>)}
            </select>
          </div>
        )}
        <div className="dp-actions">
          <button type="button" onClick={onClose}>取消</button>
          <button type="button" className="is-primary" onClick={() => onConfirm(sel, h, min)}>确定</button>
        </div>
      </div>
    </Overlay>
  );
}
