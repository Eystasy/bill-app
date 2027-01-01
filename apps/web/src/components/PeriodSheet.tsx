import { Overlay } from './Ui';

interface Props {
  mode: 'month' | 'year';
  anchor: string;
  today: string;
  firstDay: string;
  onClose: () => void;
  onPick: (day: string) => void;
}

export function PeriodSheet({ mode, anchor, today, firstDay, onClose, onPick }: Props) {
  const from = Math.min(Number(firstDay.slice(0, 4)), Number(anchor.slice(0, 4))) - 1;
  const to = Math.max(Number(today.slice(0, 4)), Number(anchor.slice(0, 4))) + 1;
  const years = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const reveal = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'center' });

  return (
    <Overlay open onClose={onClose} variant="sheet" className="period-sheet">
      <div className="dp">
        <div className="dp-head">
          <button type="button" onClick={onClose} aria-label="关闭">×</button>
          <strong>选择时间</strong>
          <button type="button" className="dp-now" onClick={() => onPick(today)}>{mode === 'month' ? '本月' : '今年'}</button>
        </div>
        <div className="ps-body">
          {years.map((y) =>
            mode === 'year' ? (
              <button type="button" key={y} ref={anchor.startsWith(`${y}`) ? reveal : undefined} className={`ps-cell ps-year ${anchor.startsWith(`${y}`) ? 'is-active' : ''}`} onClick={() => onPick(`${y}-01-01`)}>{y}年</button>
            ) : (
              <div key={y} ref={anchor.startsWith(`${y}`) ? reveal : undefined}>
                <h4>{y}年</h4>
                <div className="ps-months">
                  {Array.from({ length: 12 }, (_, i) => {
                    const key = `${y}-${String(i + 1).padStart(2, '0')}`;
                    return (
                      <button type="button" key={key} className={`ps-cell ${anchor.startsWith(key) ? 'is-active' : ''}`} onClick={() => onPick(`${key}-01`)}>{i + 1}月</button>
                    );
                  })}
                </div>
              </div>
            ),
          )}
        </div>
      </div>
    </Overlay>
  );
}
