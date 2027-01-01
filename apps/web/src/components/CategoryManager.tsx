import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Pencil, Plus } from 'lucide-react';
import { ICON_PRESETS } from '../core/categories';
import { errorText } from '../core/api';
import { useAppStore } from '../store/appStore';
import { useCategories, useTxns } from '../hooks/useCore';
import {
  createCategory,
  moveCategory,
  setCategoryDefaultSplit,
  updateCategory,
} from '../db/repo';
import type { Category, Kind } from '../core/types';
import { CategoryIcon, Spinner } from './Icon';
import { CheckMark, ConfirmDialog, Overlay, Segmented, Switch } from './Ui';

interface EditState {
  mode: 'create' | 'edit';
  kind: Kind;
  category?: Category;
  name: string;
  icon: string;
  isSplit: boolean;
  applyExisting: boolean;
}

export function CategoryManager() {
  const categories = useCategories();
  const txns = useTxns();
  const members = useAppStore((s) => s.members);
  const user = useAppStore((s) => s.user);
  const pushToast = useAppStore((s) => s.pushToast);

  const [kind, setKind] = useState<Kind>('expense');
  const [edit, setEdit] = useState<EditState | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState<Category | null>(null);
  const [showArchived, setShowArchived] = useState(true);

  const memberIds = useMemo(() => {
    if (members.length > 0) return members.map((m) => m.id);
    return user ? [user.id] : [];
  }, [members, user]);

  const countByCat = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of txns) {
      if (t.deleted) continue;
      map.set(t.category_id, (map.get(t.category_id) ?? 0) + 1);
    }
    return map;
  }, [txns]);

  const ownNonSplitByCat = useMemo(() => {
    const own = new Set<string>();
    const map = new Map<string, number>();
    for (const t of txns) {
      if (t.deleted || t.kind !== 'expense' || t.split) continue;
      map.set(t.category_id, (map.get(t.category_id) ?? 0) + 1);
    }
    void own;
    return map;
  }, [txns]);

  const list = useMemo(
    () =>
      categories
        .filter((c) => !c.deleted && c.kind === kind)
        .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'zh-CN')),
    [categories, kind],
  );
  const visible = showArchived ? list : list.filter((c) => !c.archived);

  const openCreate = () =>
    setEdit({ mode: 'create', kind, name: '', icon: kind === 'expense' ? 'buy' : 'salary', isSplit: false, applyExisting: false });

  const openEdit = (c: Category) =>
    setEdit({ mode: 'edit', kind: c.kind, category: c, name: c.name, icon: c.icon, isSplit: !!c.is_split, applyExisting: false });

  const saveEdit = async () => {
    if (!edit) return;
    const name = edit.name.trim();
    if (!name) {
      pushToast('请输入分类名称', 'warn');
      return;
    }
    if (name.length > 12) {
      pushToast('分类名称最多 12 个字', 'warn');
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      if (edit.mode === 'create') {
        const created = await createCategory({ kind: edit.kind, name, icon: edit.icon });
        if (edit.isSplit && edit.kind === 'expense') {
          await setCategoryDefaultSplit(created.id, true, false, memberIds);
        }
        pushToast('分类已添加', 'success');
      } else if (edit.category) {
        const cat = edit.category;
        await updateCategory(cat.id, { name, icon: edit.icon });
        const wasSplit = !!cat.is_split;
        if (edit.kind === 'expense' && edit.isSplit !== wasSplit) {
          const res = await setCategoryDefaultSplit(cat.id, edit.isSplit, edit.isSplit && edit.applyExisting, memberIds);
          pushToast(
            res.updatedTxns > 0
              ? `已保存，并为 ${res.updatedTxns} 笔已有支出开启平摊`
              : '分类已更新',
            'success',
          );
        } else {
          pushToast('分类已更新', 'success');
        }
      }
      setEdit(null);
    } catch (err) {
      pushToast(errorText(err, '保存分类失败'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async (c: Category, archived: boolean) => {
    try {
      await updateCategory(c.id, { archived: archived ? 1 : 0 });
      pushToast(archived ? '分类已停用，历史账单不受影响' : '分类已重新启用', 'success');
    } catch (err) {
      pushToast(errorText(err, '操作失败'), 'error');
    }
  };

  const move = async (c: Category, delta: -1 | 1) => {
    try {
      await moveCategory(c.id, delta);
    } catch (err) {
      pushToast(errorText(err, '调整顺序失败'), 'error');
    }
  };

  const applyCount = edit?.mode === 'edit' && edit.category ? ownNonSplitByCat.get(edit.category.id) ?? 0 : 0;

  const activeIdx = (c: Category) => list.filter((x) => !x.archived).findIndex((x) => x.id === c.id);
  const activeCount = list.filter((x) => !x.archived).length;

  return (
    <div className="cat-manager" data-testid="category-manager">
      <div className="cat-manager-bar">
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: 'expense', label: '支出分类' },
            { value: 'income', label: '收入分类' },
          ]}
        />
        <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
          <Plus size={16} /> 添加分类
        </button>
      </div>

      <p className="cat-manager-hint">
        {kind === 'expense'
          ? '开启“默认平摊”的分类在记账时自动勾选平摊，可逐笔取消或调整参与人；已保存账单的份额不会随开关改变。'
          : '收入分类不参与平摊。停用分类不会影响历史账单，只是记账时不再显示。'}
      </p>

      <div className="cat-manage-list">
        {visible.map((c) => {
          const archived = !!c.archived;
          const idx = activeIdx(c);
          const count = countByCat.get(c.id) ?? 0;
          return (
            <div key={c.id} className={`cat-manage-row ${archived ? 'is-archived' : ''}`}>
              <CategoryIcon icon={c.icon} name={c.name} size={42} tone={kind} />
              <div className="cat-manage-main">
                <div className="cat-manage-name">
                  <strong>{c.name}</strong>
                  {!!c.is_split && <span className="tag tag-split">默认平摊</span>}
                  {archived && <span className="tag tag-muted">已停用</span>}
                </div>
                <span className="cat-manage-sub">
                  {count > 0 ? `${count} 笔账单` : '暂无账单'}
                  {archived ? ' · 仅历史账单可见' : ''}
                </span>
              </div>
              {!archived && (
                <div className="cat-manage-order">
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    aria-label={`上移 ${c.name}`}
                    disabled={idx <= 0}
                    onClick={() => void move(c, -1)}
                  >
                    <ChevronUp size={17} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    aria-label={`下移 ${c.name}`}
                    disabled={idx < 0 || idx >= activeCount - 1}
                    onClick={() => void move(c, 1)}
                  >
                    <ChevronDown size={17} />
                  </button>
                </div>
              )}
              <button type="button" className="icon-btn" aria-label={`编辑 ${c.name}`} onClick={() => openEdit(c)}>
                <Pencil size={16} />
              </button>
              <button
                type="button"
                className={`btn btn-sm ${archived ? 'btn-outline' : 'btn-ghost'}`}
                onClick={() => (archived ? void toggleArchive(c, false) : setConfirmArchive(c))}
              >
                {archived ? '启用' : '停用'}
              </button>
            </div>
          );
        })}
        {visible.length === 0 && <div className="cat-manage-empty">还没有{kind === 'expense' ? '支出' : '收入'}分类，点右上角“添加分类”。</div>}
      </div>

      {list.some((c) => c.archived) && (
        <button type="button" className="link-btn cat-archived-toggle" onClick={() => setShowArchived((v) => !v)}>
          {showArchived ? '收起已停用的分类' : `显示已停用的分类（${list.filter((c) => c.archived).length}）`}
        </button>
      )}

      <Overlay open={!!edit} onClose={() => (busy ? undefined : setEdit(null))} variant="dialog" className="cat-edit-modal" dismissable={!busy}>
        {edit && (
          <>
            <div className="dialog-head">
              <div>
                <div className="dialog-eyebrow">{edit.kind === 'expense' ? '支出分类' : '收入分类'}</div>
                <h3 className="dialog-title">{edit.mode === 'create' ? '添加分类' : '编辑分类'}</h3>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setEdit(null)} disabled={busy}>
                ✕
              </button>
            </div>

            <div className="cat-edit-preview">
              <CategoryIcon icon={edit.icon} name={edit.name || '新'} size={56} tone={edit.kind} active />
              <label className="field cat-edit-name">
                <span className="field-label">分类名称</span>
                <input
                  className="input"
                  type="text"
                  value={edit.name}
                  maxLength={12}
                  placeholder="例如：早餐、宠物、旅行"
                  autoFocus
                  onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveEdit();
                  }}
                />
              </label>
            </div>

            <div className="field">
              <span className="field-label">选择图标</span>
              <div className="icon-grid" role="listbox" aria-label="选择分类图标">
                {ICON_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    role="option"
                    aria-selected={edit.icon === p.key}
                    aria-label={p.label}
                    className={`icon-cell ${edit.icon === p.key ? 'is-active' : ''}`}
                    onClick={() => setEdit({ ...edit, icon: p.key })}
                  >
                    <CategoryIcon icon={p.key} name={p.label} size={38} active={edit.icon === p.key} tone={edit.kind} />
                  </button>
                ))}
              </div>
            </div>

            {edit.kind === 'expense' && (
              <div className="cat-split-box">
                <div className="cat-split-row">
                  <div>
                    <strong>默认平摊</strong>
                    <p>开启后，记这类支出会自动带上平摊（全部成员），每笔仍可取消或改参与人。</p>
                  </div>
                  <Switch
                    checked={edit.isSplit}
                    label="默认平摊"
                    onChange={(v) => setEdit({ ...edit, isSplit: v })}
                  />
                </div>
                {edit.isSplit && edit.mode === 'edit' && !edit.category?.is_split && (
                  <button
                    type="button"
                    className={`cat-apply-existing ${edit.applyExisting ? 'is-on' : ''}`}
                    onClick={() => setEdit({ ...edit, applyExisting: !edit.applyExisting })}
                    disabled={applyCount === 0}
                  >
                    <CheckMark checked={edit.applyExisting} />
                    <span>
                      同时为本人账本里该分类下 {applyCount} 笔尚未平摊的支出开启平摊（按当前 {memberIds.length} 位成员均摊）
                      {applyCount === 0 ? ' · 没有可应用的账单' : ''}
                    </span>
                  </button>
                )}
                {edit.mode === 'create' && edit.isSplit && (
                  <p className="cat-split-note">新分类目前没有历史账单，保存后只影响之后记的账。</p>
                )}
              </div>
            )}

            <div className="confirm-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setEdit(null)} disabled={busy}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void saveEdit()} disabled={busy || !edit.name.trim()}>
                {busy ? <Spinner size={16} /> : edit.mode === 'create' ? '添加' : '保存'}
              </button>
            </div>
          </>
        )}
      </Overlay>

      <ConfirmDialog
        open={!!confirmArchive}
        title={`停用“${confirmArchive?.name ?? ''}”分类？`}
        message={
          <>
            停用后记账时不再显示这个分类，但<strong>历史账单和统计不受影响</strong>，随时可以重新启用。
          </>
        }
        confirmLabel="停用"
        onCancel={() => setConfirmArchive(null)}
        onConfirm={() => {
          const c = confirmArchive;
          setConfirmArchive(null);
          if (c) void toggleArchive(c, true);
        }}
      />
    </div>
  );
}
