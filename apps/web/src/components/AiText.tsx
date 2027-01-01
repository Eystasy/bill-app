import type { ReactNode } from 'react';

// AI 回答的轻量 Markdown 渲染：只生成 React 元素，不注入 HTML。

const HEADING_RE = /^(结论|变化|做得好与需注意|建议|可压缩分类|建议额度|结算建议|估算依据|平摊分类|补充说明|前 \d+ 大支出|突增分类|金额较大的单笔|每人已付与应摊)$/;
const INLINE_RE = /(`[^`\n]+`|\*\*(?=\S)(?:.*?\S)\*\*|__(?=\S)(?:.*?\S)__|\*(?=[^\s*\d])(?:[^*\n]*[^\s*])?\*(?![*\w]))/;

/** 行内语法：加粗、斜体、行内代码。 */
function inline(text: string): ReactNode[] {
  // 用带捕获组的 split：奇数下标是匹配到的标记
  return text.split(INLINE_RE).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') || part.startsWith('__')) return <strong key={i}>{inline(part.slice(2, -2))}</strong>;
    return <em key={i}>{inline(part.slice(1, -1))}</em>;
  });
}

const cells = (row: string) => row.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isRow = (line: string) => line.startsWith('|') && line.endsWith('|') && line.length > 1;
const isDivider = (line: string) => isRow(line) && cells(line).every((c) => /^:?-+:?$/.test(c));

export function AiText({ text }: { text: string }) {
  const lines = text.split('\n').map((l) => l.trim());
  const out: ReactNode[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m: RegExpMatchArray | null;

    if (!line) {
      out.push(<div key={i} className="ai-gap" />);
    } else if (line.startsWith('```')) {
      const code: string[] = [];
      const start = i;
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(text.split('\n')[i]);
      out.push(<pre key={start} className="ai-pre">{code.join('\n')}</pre>);
    } else if (isRow(line) && isDivider(lines[i + 1] ?? '')) {
      const head = cells(line);
      const body: string[][] = [];
      const start = i;
      for (i += 2; i < lines.length && isRow(lines[i]); i++) body.push(cells(lines[i]));
      i--;
      out.push(
        <div key={start} className="ai-table">
          <table>
            <thead>
              <tr>{head.map((c, k) => <th key={k}>{inline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>{row.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else if (/^([-*_])\1{2,}$/.test(line)) {
      out.push(<hr key={i} className="ai-hr" />);
    } else if ((m = line.match(/^#{1,6}\s+(.*)$/) ?? line.match(/^\*\*([^*]+)\*\*[:：]?$/))) {
      out.push(<div key={i} className="ai-heading">{inline(m[1].replace(/^\*\*(.*)\*\*$/, '$1'))}</div>);
    } else if (HEADING_RE.test(line)) {
      out.push(<div key={i} className="ai-heading">{line}</div>);
    } else if ((m = line.match(/^(?:[-*+]\s+|•\s*)(.*)$/))) {
      out.push(<div key={i} className="ai-bullet">{inline(m[1])}</div>);
    } else if ((m = line.match(/^(\d+)(?:[.)]\s+|、\s*)(.*)$/))) {
      out.push(
        <div key={i} className="ai-num">
          <span className="ai-num-mark">{m[1]}</span>
          <span>{inline(m[2])}</span>
        </div>,
      );
    } else {
      out.push(<p key={i} className="ai-para">{inline(line)}</p>);
    }
  }

  return <div className="ai-text">{out}</div>;
}
