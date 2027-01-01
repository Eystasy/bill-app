import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileDown, FileSpreadsheet, Upload } from 'lucide-react';
import { errorText } from '../core/api';
import { addDays, formatMonthDay, isValidDay, localDay } from '../core/date';
import { newId } from '../core/id';
import { isDemoMode } from '../core/session';
import type { Category, Kind, Ledger, Txn } from '../core/types';
import { applyImportedBatch } from '../db/repo';
import { useAppStore } from '../store/appStore';
import { useCategories, useLedgers, useTxns } from '../hooks/useCore';
import {
  buildImportPreview,
  categoryKey,
  downloadTemplateXlsx,
  exportToXlsx,
  materializeImport,
  NEW_CATEGORY,
  parseImportFile,
  unknownCategories,
  type ImportRowStatus,
  type ParsedImport,
} from '../features/xlsx';
import { CategoryIcon, Spinner } from './Icon';
import { Segmented, Switch } from './Ui';

const STATUS_LABEL: Record<ImportRowStatus, string> = {
  add: '新增',
  update: '更新',
  same: '无变化',
  'dup-import': '疑似重复·导入',
  'dup-skip': '疑似重复·跳过',
  error: '错误',
};

const STATUS_TONE: Record<ImportRowStatus, string> = {
  add: 'ok',
  update: 'info',
  same: 'muted',
  'dup-import': 'warn',
  'dup-skip': 'muted',
  error: 'bad',
};

const KIND_LABEL: Record<Kind, string> = { expense: '支出', income: '收入' };

function newCategoryIcon(kind: Kind): string {
  return kind === 'expense' ? 'other' : 'salary';
}

export function ImportExport() {
  const txns = useTxns();
  const categories = useCategories();
  const ledgers = useLedgers();
  const user = useAppStore((s) => s.user);
  const pushToast = useAppStore((s) => s.pushToast);
  const demo = isDemoMode();
  const today = useAppStore((s) => s.today) || localDay();

  const activeLedgers = useMemo(() => ledgers.filter((l) => !l.deleted), [ledgers]);
  const myLedgers = useMemo(
    () =>
      activeLedgers
        .filter((l) => l.owner_id === user?.id)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
    [activeLedgers, user?.id],
  );

  // ---------------- Export ----------------
  const [expScope, setExpScope] = useState<'total' | 'own'>('total');
  const [expLedgerId, setExpLedgerId] = useState('');
  const [expRange, setExpRange] = useState<'month' | 'year' | 'all' | 'custom'>('month');
  const [expStart, setExpStart] = useState(() => `${today.slice(0, 7)}-01`);
  const [expEnd, setExpEnd] = useState(today);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (myLedgers.length === 0) return;
    if (!expLedgerId || !myLedgers.some((l) => l.id === expLedgerId)) setExpLedgerId(myLedgers[0].id);
  }, [myLedgers, expLedgerId]);

  const exportRange = (): { start?: string; end?: string } => {
    if (expRange === 'all') return {};
    if (expRange === 'month') return { start: `${today.slice(0, 7)}-01`, end: today };
    if (expRange === 'year') return { start: `${today.slice(0, 4)}-01-01`, end: today };
    return { start: expStart, end: expEnd };
  };

  const exportLedgerIds = expScope === 'total' ? activeLedgers.map((l) => l.id) : expLedgerId ? [expLedgerId] : [];
  const expRangeVal = exportRange();
  const exportCount = useMemo(
    () =>
      txns.filter(
        (t) =>
          !t.deleted &&
          exportLedgerIds.includes(t.ledger_id) &&
          (!expRangeVal.start || t.day >= expRangeVal.start) &&
          (!expRangeVal.end || t.day <= expRangeVal.end),
      ).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [txns, exportLedgerIds.join(','), expRange, expStart, expEnd, today],
  );
  const exportSplitCount = useMemo(
    () =>
      expScope === 'total'
        ? txns.filter(
            (t) =>
              !t.deleted &&
              t.kind === 'expense' &&
              t.split &&
              Object.keys(t.split).length > 0 &&
              exportLedgerIds.includes(t.ledger_id) &&
              (!expRangeVal.start || t.day >= expRangeVal.start) &&
              (!expRangeVal.end || t.day <= expRangeVal.end),
          ).length
        : 0,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [txns, expScope, exportLedgerIds.join(','), expRange, expStart, expEnd, today],
  );

  const doExport = async () => {
    if (exporting) return;
    if (expScope === 'own' && !expLedgerId) {
      pushToast('请先选择要导出的账本', 'warn');
      return;
    }
    if (expRange === 'custom') {
      if (!isValidDay(expStart) || !isValidDay(expEnd)) {
        pushToast('请选择有效的开始和结束日期', 'warn');
        return;
      }
      if (expStart > expEnd) {
        pushToast('开始日期不能晚于结束日期', 'warn');
        return;
      }
    }
    setExporting(true);
    try {
      const range = exportRange();
      const res = await exportToXlsx({
        scope: expScope === 'total' ? 'total' : 'ledger',
        ledgerIds: exportLedgerIds,
        start: range.start,
        end: range.end,
        ledgers: activeLedgers,
        categories,
        txns,
        members: useAppStore.getState().members,
      });
      if (res.delivery === 'cancelled') pushToast('已取消导出', 'info');
      else if (res.delivery === 'shared') pushToast(`已生成 ${res.fileName}（${res.count} 笔），请在分享面板中保存`, 'success');
      else if (res.delivery === 'saved') pushToast(`已导出 ${res.count} 笔账单到 ${res.fileName}`, 'success');
      else pushToast(`已开始下载 ${res.fileName}（${res.count} 笔）`, 'success');
    } catch (err) {
      pushToast(errorText(err, '导出失败，请重试'), 'error');
    } finally {
      setExporting(false);
    }
  };

  // ---------------- Import ----------------
  const [targetLedgerId, setTargetLedgerId] = useState('');
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [fileName, setFileName] = useState('');
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [importing, setImporting] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [showAllRows, setShowAllRows] = useState(false);
  const [templating, setTemplating] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (myLedgers.length === 0) return;
    if (!targetLedgerId || !myLedgers.some((l) => l.id === targetLedgerId)) setTargetLedgerId(myLedgers[0].id);
  }, [myLedgers, targetLedgerId]);

  const unknowns = useMemo(() => (parsed ? unknownCategories(parsed.rows) : []), [parsed]);

  // Auto-map unknown categories: same name + kind existing active category wins, else "new category".
  const resolvedMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const u of unknowns) {
      const override = overrides[u.key];
      if (override !== undefined) {
        map[u.key] = override;
        continue;
      }
      const same = categories.find((c) => !c.deleted && c.kind === u.kind && c.name === u.name);
      map[u.key] = same ? same.id : NEW_CATEGORY;
    }
    return map;
  }, [unknowns, overrides, categories]);

  const preview = useMemo(() => {
    if (!parsed || !targetLedgerId) return null;
    return buildImportPreview(parsed.rows, {
      targetLedgerId,
      categories,
      txns,
      categoryMap: resolvedMap,
      skipDuplicates,
    });
  }, [parsed, targetLedgerId, categories, txns, resolvedMap, skipDuplicates]);

  const pickFile = async (file: File | null | undefined) => {
    if (!file) return;
    setParsing(true);
    setParsed(null);
    setOverrides({});
    setShowAllRows(false);
    try {
      const res = await parseImportFile(file);
      setFileName(file.name);
      setParsed(res);
      if (res.fatal) pushToast(res.fatal, 'error');
      else if (res.rows.length > 0) pushToast(`已读取 ${res.rows.length} 行，请核对预览后再导入`, 'info');
    } catch (err) {
      setFileName('');
      pushToast(errorText(err, '读取文件失败'), 'error');
    } finally {
      setParsing(false);
    }
  };

  const resetImport = () => {
    setParsed(null);
    setFileName('');
    setOverrides({});
    setSkipDuplicates(true);
    setShowAllRows(false);
  };

  const doImport = async () => {
    if (!preview || !targetLedgerId || importing) return;
    if (preview.counts.importable === 0) {
      pushToast('没有可导入的账单', 'warn');
      return;
    }
    if (preview.rows.some((r) => r.newCategory && r.status !== 'error' && r.status !== 'same' && r.status !== 'dup-skip')) {
      const names = new Set(
        preview.rows.filter((r) => r.newCategory && ['add', 'update', 'dup-import'].includes(r.status)).map((r) => `${KIND_LABEL[r.raw.kind]}「${r.raw.categoryName}」`),
      );
      if (names.size > 0) {
        pushToast(`将新建分类：${[...names].slice(0, 4).join('、')}${names.size > 4 ? ' 等' : ''}`, 'info');
      }
    }
    setImporting(true);
    try {
      const material = materializeImport(preview, targetLedgerId, categories, txns);
      if (material.txns.length === 0 && material.createdCategories.length === 0) {
        pushToast('没有可导入的账单', 'warn');
        return;
      }
      await applyImportedBatch(material.createdCategories, material.txns, newId());
      const parts = [`新增 ${material.added} 笔`];
      if (material.updated > 0) parts.push(`更新 ${material.updated} 笔`);
      if (material.createdCategories.length > 0) parts.push(`新建 ${material.createdCategories.length} 个分类`);
      pushToast(`导入完成：${parts.join('，')}`, 'success');
      resetImport();
    } catch (err) {
      pushToast(errorText(err, '导入失败，未写入任何账单'), 'error');
    } finally {
      setImporting(false);
    }
  };

  const doTemplate = async () => {
    if (templating) return;
    setTemplating(true);
    try {
      const res = await downloadTemplateXlsx();
      if (res === 'cancelled') pushToast('已取消下载模板', 'info');
      else if (res === 'shared') pushToast('模板已生成，请在分享面板中保存', 'success');
      else if (res === 'saved') pushToast('模板已保存', 'success');
      else pushToast('已开始下载导入模板', 'success');
    } catch (err) {
      pushToast(errorText(err, '模板生成失败'), 'error');
    } finally {
      setTemplating(false);
    }
  };

  const ledgerName = (id: string) => activeLedgers.find((l) => l.id === id)?.name ?? '账本';
  const previewRows = preview ? (showAllRows ? preview.rows : preview.rows.slice(0, 30)) : [];

  return (
    <div className="import-export" data-testid="import-export">
      <section className="card ie-card">
        <div className="ie-card-head">
          <div className="ie-icon ie-icon-export">
            <Download size={20} />
          </div>
          <div>
            <h3 className="card-title">导出账单</h3>
            <p className="card-sub">导出为 .xlsx（Excel / WPS / Numbers 均可打开），可离线完成。</p>
          </div>
        </div>

        <div className="ie-form">
          <div className="ie-field">
            <span className="ie-label">导出范围</span>
            <Segmented
              value={expScope}
              onChange={setExpScope}
              size="sm"
              options={[
                { value: 'total', label: '总账本' },
                { value: 'own', label: '单个账本' },
              ]}
            />
            {expScope === 'own' && (
              <select className="select ie-select" value={expLedgerId} onChange={(e) => setExpLedgerId(e.target.value)}>
                {myLedgers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="ie-field">
            <span className="ie-label">日期范围</span>
            <Segmented
              value={expRange}
              onChange={setExpRange}
              size="sm"
              options={[
                { value: 'month', label: '本月' },
                { value: 'year', label: '今年' },
                { value: 'all', label: '全部' },
                { value: 'custom', label: '自定义' },
              ]}
            />
            {expRange === 'custom' && (
              <div className="ie-date-range">
                <input
                  className="input"
                  type="date"
                  value={expStart}
                  max="2099-12-31"
                  aria-label="导出开始日期"
                  onChange={(e) => isValidDay(e.target.value) && setExpStart(e.target.value)}
                />
                <span>至</span>
                <input
                  className="input"
                  type="date"
                  value={expEnd}
                  max="2099-12-31"
                  aria-label="导出结束日期"
                  onChange={(e) => isValidDay(e.target.value) && setExpEnd(e.target.value)}
                />
              </div>
            )}
          </div>
          <div className="ie-summary">
            <FileSpreadsheet size={16} />
            <span>
              预计导出 <strong>{exportCount}</strong> 笔账单
              {expScope === 'total' && <>，其中 {exportSplitCount} 笔平摊会附在“平摊”工作表</>}
              ；包含“导入说明”工作表，可再次导入。
            </span>
          </div>
          <button type="button" className="btn btn-primary ie-main-btn" onClick={() => void doExport()} disabled={exporting || expScope === 'total' ? activeLedgers.length === 0 : !expLedgerId}>
            {exporting ? <Spinner size={16} /> : <Download size={17} />}
            {exporting ? '正在生成…' : '导出 xlsx'}
          </button>
        </div>
      </section>

      <section className="card ie-card">
        <div className="ie-card-head">
          <div className="ie-icon ie-icon-import">
            <Upload size={20} />
          </div>
          <div>
            <h3 className="card-title">导入账单</h3>
            <p className="card-sub">先预览、后写入。整批导入要么全部成功，要么全部不写入；只接受 .xlsx（≤5MB、≤20,000 行）。</p>
          </div>
        </div>

        <div className="ie-form">
          <div className="ie-field">
            <span className="ie-label">记入账本</span>
            <select className="select ie-select" value={targetLedgerId} onChange={(e) => setTargetLedgerId(e.target.value)} aria-label="导入目标账本">
              {myLedgers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}（我的账本）
                </option>
              ))}
            </select>
            <p className="ie-hint">只能导入到自己的账本；表格里的“账本”列会被忽略，不会写入他人账本或总账本。</p>
          </div>

          <div className="ie-actions-row">
            <button type="button" className="btn btn-outline" onClick={() => void doTemplate()} disabled={templating}>
              {templating ? <Spinner size={15} /> : <FileDown size={16} />} 下载导入模板
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="visually-hidden"
              aria-hidden="true"
              tabIndex={-1}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                void pickFile(f);
              }}
            />
            <button type="button" className="btn btn-primary" onClick={() => fileRef.current?.click()} disabled={parsing || importing || myLedgers.length === 0}>
              {parsing ? <Spinner size={15} /> : <Upload size={16} />}
              {parsing ? '正在读取…' : parsed ? '重新选择文件' : '选择 xlsx 文件'}
            </button>
            {parsed && (
              <button type="button" className="btn btn-ghost" onClick={resetImport} disabled={importing}>
                取消导入
              </button>
            )}
          </div>
          {fileName && (
            <div className="ie-file-name">
              <FileSpreadsheet size={15} /> 已选择：{fileName}
              {parsed && !parsed.fatal && <span>（工作表“{parsed.sheetName}”，{parsed.rows.length} 行{parsed.skippedEmpty ? `，跳过 ${parsed.skippedEmpty} 个空行` : ''}）</span>}
            </div>
          )}
        </div>

        {parsed?.fatal && (
          <div className="ie-fatal" role="alert">
            {parsed.fatal}
          </div>
        )}

        {parsed && !parsed.fatal && preview && (
          <div className="ie-preview">
            <div className="ie-stats">
              <div className="ie-stat ie-stat-add">
                <span>新增</span>
                <strong>{preview.counts.add + preview.rows.filter((r) => r.status === 'dup-import').length}</strong>
              </div>
              <div className="ie-stat ie-stat-update">
                <span>更新</span>
                <strong>{preview.counts.update}</strong>
              </div>
              <div className="ie-stat ie-stat-dup">
                <span>疑似重复</span>
                <strong>{preview.counts.duplicate}</strong>
              </div>
              <div className="ie-stat ie-stat-same">
                <span>无变化</span>
                <strong>{preview.counts.same}</strong>
              </div>
              <div className="ie-stat ie-stat-error">
                <span>错误</span>
                <strong>{preview.counts.error}</strong>
              </div>
            </div>

            {preview.counts.duplicate > 0 && (
              <div className="ie-dup-row">
                <div>
                  <strong>发现 {preview.counts.duplicate} 笔疑似重复</strong>
                  <p>内容与已有账单完全相同、但记录 ID 不同。系统不会自动丢弃，请决定是否跳过。</p>
                </div>
                <label className="ie-switch-label">
                  <span>{skipDuplicates ? '跳过疑似重复' : '仍然导入'}</span>
                  <Switch checked={skipDuplicates} label="跳过疑似重复" onChange={setSkipDuplicates} />
                </label>
              </div>
            )}

            {unknowns.length > 0 && (
              <div className="ie-unknown">
                <div className="ie-unknown-head">
                  <strong>发现 {unknowns.length} 个表格里才有的分类</strong>
                  <p>为每个新分类选择“新建分类”，或映射到已有的同类型分类。</p>
                </div>
                <div className="ie-unknown-list">
                  {unknowns.map((u) => {
                    const val = resolvedMap[u.key] ?? NEW_CATEGORY;
                    const cats = categories.filter((c) => !c.deleted && c.kind === u.kind).sort((a, b) => a.sort - b.sort);
                    return (
                      <div key={u.key} className="ie-unknown-row">
                        <span className="ie-unknown-name">
                          <span className={`kind-pill kind-${u.kind}`}>{KIND_LABEL[u.kind]}</span>
                          <strong>{u.name}</strong>
                          <em>{u.count} 行</em>
                        </span>
                        <select
                          className="select ie-select"
                          aria-label={`分类 ${u.name} 的处理方式`}
                          value={val}
                          onChange={(e) => setOverrides((prev) => ({ ...prev, [u.key]: e.target.value }))}
                        >
                          <option value={NEW_CATEGORY}>＋ 新建分类“{u.name}”（{u.kind === 'expense' ? '支出' : '收入'}）</option>
                          {cats.map((c) => (
                            <option key={c.id} value={c.id}>
                              映射到已有分类：{c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="ie-table-wrap">
              <table className="ie-table">
                <thead>
                  <tr>
                    <th>行</th>
                    <th>状态</th>
                    <th>日期</th>
                    <th>类型</th>
                    <th>分类</th>
                    <th className="num">金额(元)</th>
                    <th>备注</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((row) => {
                    const r = row.raw;
                    const resolvedCat =
                      row.categoryId ??
                      (row.newCategory ? `新建：${r.categoryName}` : r.categoryName);
                    const catObj = categories.find((c) => c.id === row.categoryId);
                    const mappedName = row.categoryId ? catObj?.name ?? resolvedCat : resolvedCat;
                    return (
                      <tr key={r.rowNumber} className={`ie-row ie-row-${row.status}`}>
                        <td>{r.rowNumber}</td>
                        <td>
                          <span className={`ie-badge tone-${STATUS_TONE[row.status]}`}>{STATUS_LABEL[row.status]}</span>
                        </td>
                        <td>{r.day || '—'}{r.time ? <em className="ie-cell-sub"> {r.time}</em> : null}</td>
                        <td>{r.kind === 'expense' ? '支出' : '收入'}</td>
                        <td>
                          <span className="ie-cat-cell">
                            {row.categoryId && catObj && <CategoryIcon icon={catObj.icon} name={catObj.name} size={22} tone={r.kind} />}
                            {mappedName}
                            {row.newCategory && <em className="ie-cell-tag">新建</em>}
                          </span>
                          {row.categoryId && catObj && catObj.name !== r.categoryName && <em className="ie-cell-sub"> 原：{r.categoryName}</em>}
                        </td>
                        <td className="num">{r.amountCents > 0 ? (r.amountCents / 100).toFixed(2) : '—'}</td>
                        <td className="ie-note-cell" title={r.note}>{r.note || '—'}</td>
                        <td className="ie-reason-cell">{row.reason ?? (row.status === 'update' ? '将更新本账本已有记录' : row.status === 'add' ? '' : '')}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {preview.rows.length > 30 && (
              <button type="button" className="link-btn ie-more" onClick={() => setShowAllRows((v) => !v)}>
                {showAllRows ? '收起，只看前 30 行' : `显示全部 ${preview.rows.length} 行`}
              </button>
            )}
            {preview.rows.length === 0 && <div className="ie-empty">文件里没有数据行。</div>}

            <div className="ie-confirm-row">
              <div className="ie-confirm-text">
                确认后写入 <strong>{ledgerName(targetLedgerId)}</strong>：
                {preview.counts.importable > 0 ? (
                  <>
                    共 <strong>{preview.counts.importable}</strong> 笔
                    {preview.counts.error > 0 && <>，另有 {preview.counts.error} 行错误不会导入</>}
                    {preview.counts.same > 0 && <>，{preview.counts.same} 行跳过</>}
                    。{demo ? '演示模式下写入本机演示数据。' : '会像手动记账一样同步到其他设备。'}
                  </>
                ) : (
                  <>没有可导入的行，请先修正错误或调整分类映射。</>
                )}
              </div>
              <button
                type="button"
                className="btn btn-primary ie-main-btn"
                onClick={() => void doImport()}
                disabled={importing || preview.counts.importable === 0}
              >
                {importing ? <Spinner size={16} /> : <Upload size={16} />}
                {importing ? '正在导入…' : `确认导入 ${preview.counts.importable} 笔`}
              </button>
            </div>
          </div>
        )}
      </section>

      {demo && (
        <p className="ie-demo-note">当前是演示模式：导入/导出都在本机完成，导出包含演示账本的全部示例账单。</p>
      )}
    </div>
  );
}

export { addDays, formatMonthDay };
export type { Category, Ledger, Txn };
export { categoryKey, newCategoryIcon };
