import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Copy, KeyRound, Pencil, RefreshCw, Share, Users } from 'lucide-react';
import { createInvite, errorText, listInvites, type InviteRow } from '../core/api';
import { currentToday, isDemoMode, isNativeClient } from '../core/session';
import { formatYuan } from '../core/money';
import type { Ledger } from '../core/types';
import { updateGroupProfile, updateLedger } from '../db/repo';
import { useAppStore } from '../store/appStore';
import { useCategories, useGroup, useLedgers, useTxns } from '../hooks/useCore';
import { Avatar, Spinner } from '../components/Icon';
import { ProfileModal } from '../components/ProfileModal';
import { CategoryManager } from '../components/CategoryManager';
import { ImportExport } from '../components/ImportExport';
import { Segmented } from '../components/Ui';

type Tab = 'ledgers' | 'categories' | 'io';

function toMs(ts: number): number {
  return ts < 1e12 ? ts * 1000 : ts;
}

function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function remaining(ms: number, now: number): string {
  const diff = ms - now;
  if (diff <= 0) return '已过期';
  const h = Math.floor(diff / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  if (h >= 24) return `剩余 ${Math.floor(h / 24)} 天 ${h % 24} 小时`;
  if (h >= 1) return `剩余 ${h} 小时 ${m} 分`;
  return `剩余 ${Math.max(1, m)} 分钟`;
}

function randomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (n: number) => Array.from({ length: n }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  return `SG-${pick(4)}-${pick(4)}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

interface ProfileTarget {
  kind: 'group' | 'ledger';
  ledger?: Ledger;
}

export function Ledgers() {
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: Tab = tabParam === 'categories' ? 'categories' : tabParam === 'io' ? 'io' : 'ledgers';
  const setTab = (t: Tab) => {
    const next = new URLSearchParams(params);
    if (t === 'ledgers') next.delete('tab');
    else next.set('tab', t);
    setParams(next, { replace: true });
  };

  const txns = useTxns();
  const ledgers = useLedgers();
  useCategories();
  const group = useGroup();
  const today = useAppStore((s) => s.today) || currentToday();
  const user = useAppStore((s) => s.user);
  const members = useAppStore((s) => s.members);
  const pushToast = useAppStore((s) => s.pushToast);
  const demo = isDemoMode();

  const activeLedgers = useMemo(() => ledgers.filter((l) => !l.deleted), [ledgers]);
  const sortedLedgers = useMemo(() => {
    return [...activeLedgers].sort((a, b) => {
      const am = a.owner_id === user?.id ? 0 : 1;
      const bm = b.owner_id === user?.id ? 0 : 1;
      return am - bm || a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [activeLedgers, user?.id]);

  const monthKey = today.slice(0, 7);
  const ledgerStats = useMemo(() => {
    const map = new Map<string, { count: number; monthExpense: number; monthCount: number }>();
    for (const l of activeLedgers) map.set(l.id, { count: 0, monthExpense: 0, monthCount: 0 });
    for (const t of txns) {
      if (t.deleted) continue;
      const s = map.get(t.ledger_id);
      if (!s) continue;
      s.count++;
      if (t.day.slice(0, 7) === monthKey) {
        s.monthCount++;
        if (t.kind === 'expense') s.monthExpense += t.amount_cents;
      }
    }
    return map;
  }, [txns, activeLedgers, monthKey]);

  const totalMonthExpense = useMemo(
    () => txns.reduce((a, t) => (!t.deleted && t.kind === 'expense' && t.day.slice(0, 7) === monthKey ? a + t.amount_cents : a), 0),
    [txns, monthKey],
  );
  const totalCount = txns.filter((t) => !t.deleted).length;

  // ---- Profile editing ----
  const [target, setTarget] = useState<ProfileTarget | null>(null);
  const targetLedger = target?.kind === 'ledger' ? activeLedgers.find((l) => l.id === target.ledger?.id) : undefined;
  const targetName = target?.kind === 'group' ? group?.name ?? '总账本' : targetLedger?.name ?? '';
  const targetAvatar = target?.kind === 'group' ? group?.avatar ?? '🏡' : targetLedger?.avatar ?? '📒';

  const saveProfile = async (name: string, avatar: string | null) => {
    if (!target) return;
    if (target.kind === 'group') await updateGroupProfile({ name, avatar });
    else if (target.ledger) await updateLedger(target.ledger.id, { name, avatar });
    pushToast(target.kind === 'group' ? '总账本资料已更新' : '账本资料已更新', 'success');
  };

  // ---- Invites ----
  const isAdmin = user?.is_admin === 1;
  const [invite, setInvite] = useState<{ code: string; expires_at: number } | null>(null);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const refreshInvites = useCallback(async () => {
    if (demo || !isAdmin) return;
    setInviteLoading(true);
    try {
      const rows = await listInvites();
      setInvites(rows);
    } catch {
      /* offline: keep what we have */
    } finally {
      setInviteLoading(false);
    }
  }, [demo, isAdmin]);

  useEffect(() => {
    if (tab === 'ledgers' && isAdmin) void refreshInvites();
  }, [tab, isAdmin, refreshInvites]);

  const activeInvite = invite && toMs(invite.expires_at) > now ? invite : null;

  const generateInvite = async () => {
    if (inviteBusy) return;
    setInviteBusy(true);
    try {
      if (demo) {
        await new Promise((r) => setTimeout(r, 350));
        setInvite({ code: randomCode(), expires_at: Math.floor(Date.now() / 1000) + 72 * 3600 });
        pushToast('已生成演示邀请码（仅本机展示，不会真正注册）', 'success');
      } else {
        const res = await createInvite();
        setInvite(res);
        pushToast('邀请码已生成，72 小时内有效、只能用一次', 'success');
        void refreshInvites();
      }
      setNow(Date.now());
    } catch (err) {
      pushToast(errorText(err, '生成邀请码失败，请检查网络后重试'), 'error');
    } finally {
      setInviteBusy(false);
    }
  };

  const copyCode = async (code: string) => {
    const ok = await copyText(code);
    pushToast(ok ? '邀请码已复制' : `复制失败，请手动记下：${code}`, ok ? 'success' : 'warn');
  };

  const shareCode = async (code: string) => {
    const text = `邀请你加入「拾光记账」一起记账，邀请码：${code}（72 小时内有效，只能使用一次）`;
    try {
      if (isNativeClient() && !('__TAURI_INTERNALS__' in window)) {
        const { Share } = await import('@capacitor/share');
        await Share.share({ title: '拾光记账邀请码', text, dialogTitle: '分享邀请码' });
        return;
      }
      if (navigator.share) {
        await navigator.share({ title: '拾光记账邀请码', text });
        return;
      }
    } catch {
      /* user cancelled or unsupported → copy instead */
    }
    const ok = await copyText(text);
    pushToast(ok ? '邀请文案已复制，发给对方即可' : `请手动发送邀请码：${code}`, ok ? 'success' : 'warn');
  };

  const memberName = (id: string) => members.find((m) => m.id === id)?.display_name ?? (id === user?.id ? '我' : '成员');
  const displayedInvites = demo ? [] : invites.filter((i) => i.state === 'active').slice(0, 5);

  return (
    <div className="page ledgers-page" data-testid="ledgers-page">
      <div className="home-head">
        <div className="home-head-row">
          <div className="home-title-wrap">
            <span className="eyebrow">账本 · 成员 · 数据</span>
            <h1 className="page-title">账本</h1>
          </div>
          <div className="home-head-actions">
            <span className="member-count-pill">
              <Users size={15} /> {Math.max(members.length, 1)} 位成员
            </span>
          </div>
        </div>
        <Segmented
          value={tab}
          onChange={setTab}
          className="ledgers-tabs"
          options={[
            { value: 'ledgers', label: '账本与成员' },
            { value: 'categories', label: '分类管理' },
            { value: 'io', label: '导入导出' },
          ]}
        />
      </div>

      {tab === 'ledgers' && (
        <>
          <section className="ledger-grid" aria-label="账本列表">
            <article className="ledger-card ledger-card-total">
              <div className="ledger-card-top">
                <Avatar value={group?.avatar ?? '🏡'} size={54} fallback="🏡" ring />
                <div className="ledger-card-title">
                  <span className="eyebrow">总账本 · 只读汇总</span>
                  <h2>{group?.name ?? '总账本'}</h2>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="编辑总账本名称和头像"
                  onClick={() => setTarget({ kind: 'group' })}
                >
                  <Pencil size={17} />
                </button>
              </div>
              <div className="ledger-card-stats">
                <div>
                  <span>本月支出</span>
                  <strong>{formatYuan(totalMonthExpense)}</strong>
                </div>
                <div>
                  <span>全部账单</span>
                  <strong>{totalCount} 笔</strong>
                </div>
                <div>
                  <span>参与账本</span>
                  <strong>{activeLedgers.length} 本</strong>
                </div>
              </div>
              <p className="ledger-card-note">自动汇总所有成员的分账本；只能查看，记账时请使用自己的账本（点 ＋ 会自动记入）。</p>
            </article>

            {sortedLedgers.map((l) => {
              const mine = l.owner_id === user?.id;
              const stats = ledgerStats.get(l.id) ?? { count: 0, monthExpense: 0, monthCount: 0 };
              return (
                <article key={l.id} className={`ledger-card ${mine ? 'is-mine' : 'is-other'}`}>
                  <div className="ledger-card-top">
                    <Avatar value={l.avatar} size={54} fallback={mine ? '🌿' : '☕'} ring />
                    <div className="ledger-card-title">
                      <span className="eyebrow">
                        {mine ? '我的账本' : `${memberName(l.owner_id)} 的账本`}
                        <em className={`ledger-perm ${mine ? 'can-write' : 'readonly'}`}>{mine ? '可记账' : '只读'}</em>
                      </span>
                      <h2>{l.name}</h2>
                    </div>
                    {mine && (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`编辑账本 ${l.name}`}
                        onClick={() => setTarget({ kind: 'ledger', ledger: l })}
                      >
                        <Pencil size={17} />
                      </button>
                    )}
                  </div>
                  <div className="ledger-card-stats">
                    <div>
                      <span>本月支出</span>
                      <strong>{formatYuan(stats.monthExpense)}</strong>
                    </div>
                    <div>
                      <span>本月账单</span>
                      <strong>{stats.monthCount} 笔</strong>
                    </div>
                    <div>
                      <span>全部账单</span>
                      <strong>{stats.count} 笔</strong>
                    </div>
                  </div>
                  <p className="ledger-card-note">
                    {mine
                      ? `记录人：${memberName(l.owner_id)}（我）。新账单默认记入这里，可改名和换头像。`
                      : `由 ${memberName(l.owner_id)} 记录，你只能查看；历史平摊快照不会因成员变化而重算。`}
                  </p>
                </article>
              );
            })}
          </section>

          <section className="card members-section">
            <div className="card-head">
              <div>
                <h2 className="card-title">家庭成员</h2>
                <p className="card-sub">新成员只能用管理员生成的邀请码加入，不开放公开注册。</p>
              </div>
              <span className="card-side-note">{members.length} 人</span>
            </div>
            <ul className="member-list">
              {members.map((m) => {
                const isMe = m.id === user?.id;
                return (
                  <li key={m.id} className="member-row">
                    <Avatar value={m.avatar} size={40} fallback={m.display_name.slice(0, 1)} />
                    <div className="member-main">
                      <strong>
                        {m.display_name}
                        {isMe && <span className="me-tag">我</span>}
                        {m.is_admin === 1 && <span className="admin-tag">管理员</span>}
                      </strong>
                      <span>
                        @{m.username}
                        {m.ledger_name ? ` · 账本「${m.ledger_name}」` : ''}
                      </span>
                    </div>
                    <Avatar value={m.ledger_avatar ?? '📒'} size={28} fallback="📒" />
                  </li>
                );
              })}
              {members.length === 0 && (
                <li className="member-row">
                  <Avatar value={user?.avatar ?? null} size={40} fallback={(user?.display_name || '我').slice(0, 1)} />
                  <div className="member-main">
                    <strong>{user?.display_name || user?.username || '我'}</strong>
                    <span>@{user?.username}</span>
                  </div>
                </li>
              )}
            </ul>
          </section>

          <section className="card invite-section">
            <div className="card-head">
              <div>
                <h2 className="card-title">
                  <KeyRound size={17} /> 邀请新成员
                </h2>
                <p className="card-sub">邀请码 72 小时内有效、只能使用一次；对方凭码注册后自动获得自己的分账本并加入总账本。</p>
              </div>
              {isAdmin && !demo && (
                <button type="button" className="icon-btn" aria-label="刷新邀请码列表" onClick={() => void refreshInvites()} disabled={inviteLoading}>
                  {inviteLoading ? <Spinner size={16} /> : <RefreshCw size={16} />}
                </button>
              )}
            </div>

            {!isAdmin ? (
              <div className="invite-note">只有管理员可以生成邀请码。需要邀请家人时，请让管理员在“账本”页生成。</div>
            ) : (
              <>
                <button type="button" className="btn btn-primary" onClick={() => void generateInvite()} disabled={inviteBusy}>
                  {inviteBusy ? <Spinner size={16} /> : <KeyRound size={16} />}
                  {inviteBusy ? '正在生成…' : activeInvite ? '重新生成邀请码' : '生成邀请码'}
                </button>

                {activeInvite && (
                  <div className="invite-active" data-testid="invite-code">
                    <div className="invite-active-main">
                      <span>新邀请码</span>
                      <strong className="invite-code">{activeInvite.code}</strong>
                      <em>
                        {remaining(toMs(activeInvite.expires_at), now)} · 有效至 {fmtDateTime(toMs(activeInvite.expires_at))}
                        {demo ? ' · 演示模式，仅本机展示' : ''}
                      </em>
                    </div>
                    <div className="invite-active-actions">
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => void copyCode(activeInvite.code)}>
                        <Copy size={15} /> 复制
                      </button>
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => void shareCode(activeInvite.code)}>
                        <Share size={15} /> 分享
                      </button>
                    </div>
                  </div>
                )}

                {!demo && displayedInvites.length > 0 && (
                  <div className="invite-history">
                    <h3 className="invite-subtitle">仍可使用的邀请码</h3>
                    <ul>
                      {displayedInvites.map((i) => (
                        <li key={`${i.expires_at}-${i.created_at ?? ''}`}>
                          <span>{i.created_at ? `创建于 ${fmtDateTime(toMs(i.created_at))}` : '已创建'}</span>
                          <em>{remaining(toMs(i.expires_at), now)}</em>
                        </li>
                      ))}
                    </ul>
                    <p className="invite-hint">为安全起见，历史邀请码不在此处显示完整字符；如遗失请重新生成（旧的仍可用到过期或被使用一次）。</p>
                  </div>
                )}

                <div className="invite-steps">
                  <div>
                    <b>1</b>
                    <span>点“生成邀请码”，把邀请码或分享文案发给家人。</span>
                  </div>
                  <div>
                    <b>2</b>
                    <span>对方打开应用，在登录页切换到“凭邀请码注册”，填写邀请码、用户名和密码。</span>
                  </div>
                  <div>
                    <b>3</b>
                    <span>注册成功后对方自动获得自己的分账本，总账本会自动包含它。</span>
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      )}

      {tab === 'categories' && <CategoryManager />}

      {tab === 'io' && <ImportExport />}

      <ProfileModal
        open={!!target}
        title={target?.kind === 'group' ? '编辑总账本' : '编辑我的账本'}
        subtitle={
          target?.kind === 'group'
            ? '总账本名称和头像所有成员都能看到。'
            : '名称最多 20 个字；头像可用表情或上传图片（≤160KB，存于账本资料中并同步给家人）。'
        }
        nameLabel={target?.kind === 'group' ? '总账本名称' : '账本名称'}
        initialName={targetName}
        initialAvatar={targetAvatar}
        fallbackEmoji={target?.kind === 'group' ? '🏡' : '📒'}
        onClose={() => setTarget(null)}
        onSave={saveProfile}
      />
    </div>
  );
}

export default Ledgers;
