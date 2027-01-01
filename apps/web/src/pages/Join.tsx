import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, KeyRound, Lock, User } from 'lucide-react';
import { enterDemo, signUpWithInvite } from '../boot';
import { errorText } from '../core/api';
import { useAppStore } from '../store/appStore';
import { Spinner } from '../components/Icon';
import { AuthAside } from './Login';

const USERNAME_RE = /^[A-Za-z0-9_]{3,32}$/;

export function Join() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const pushToast = useAppStore((s) => s.pushToast);
  const bootError = useAppStore((s) => s.bootError);
  const [code, setCode] = useState(() => (params.get('code') ?? '').toUpperCase());
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const c = code.trim().toUpperCase();
    const u = username.trim();
    if (!c) return setError('请输入管理员给你的邀请码');
    if (!USERNAME_RE.test(u)) return setError('用户名需为 3–32 位字母、数字或下划线');
    if (password.length < 8) return setError('密码至少 8 位');
    if (password.length > 128) return setError('密码最多 128 位');
    if (password !== password2) return setError('两次输入的密码不一致');
    setBusy(true);
    setError(null);
    try {
      await signUpWithInvite({
        code: c,
        username: u,
        password,
        display_name: displayName.trim() || undefined,
      });
      pushToast('注册成功，已为你创建专属分账本', 'success');
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorText(err, '注册失败，请检查邀请码或稍后再试'));
    } finally {
      setBusy(false);
    }
  };

  const startDemo = async () => {
    if (demoBusy || busy) return;
    setDemoBusy(true);
    try {
      await enterDemo();
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '演示数据初始化失败');
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <AuthAside />
      <main className="auth-main">
        <form className="auth-card" onSubmit={(e) => void submit(e)} noValidate>
          <div className="auth-card-head">
            <span className="eyebrow">仅限受邀成员</span>
            <h1>凭邀请码注册</h1>
            <p>注册成功后，你会自动获得一个专属分账本，并加入家庭总账本。</p>
          </div>

          {(error || bootError) && (
            <div className="auth-error" role="alert">
              {error || bootError}
            </div>
          )}

          <label className="field">
            <span className="field-label">邀请码</span>
            <span className="input-with-icon">
              <KeyRound size={17} />
              <input
                className="input input-code"
                type="text"
                name="code"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="例如 SG-7K2M-9QXD"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.toUpperCase());
                  setError(null);
                }}
                autoFocus
              />
            </span>
            <span className="field-hint">向管理员索取；72 小时内有效，使用一次后立即失效。</span>
          </label>

          <label className="field">
            <span className="field-label">用户名</span>
            <span className="input-with-icon">
              <User size={17} />
              <input
                className="input"
                type="text"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="3–32 位字母、数字或下划线"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  setError(null);
                }}
              />
            </span>
            <span className="field-hint">登录用，注册后不可修改。</span>
          </label>

          <label className="field">
            <span className="field-label">昵称（可选）</span>
            <span className="input-with-icon">
              <User size={17} />
              <input
                className="input"
                type="text"
                name="display_name"
                autoComplete="nickname"
                placeholder="家人看到的名字，例如 林夏"
                maxLength={24}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </span>
          </label>

          <label className="field">
            <span className="field-label">密码</span>
            <span className="input-with-icon">
              <Lock size={17} />
              <input
                className="input"
                type={showPwd ? 'text' : 'password'}
                name="new-password"
                autoComplete="new-password"
                placeholder="至少 8 位"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
              />
              <button
                type="button"
                className="input-eye"
                aria-label={showPwd ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPwd((v) => !v)}
              >
                {showPwd ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </span>
          </label>

          <label className="field">
            <span className="field-label">确认密码</span>
            <span className="input-with-icon">
              <Lock size={17} />
              <input
                className="input"
                type={showPwd ? 'text' : 'password'}
                name="confirm-password"
                autoComplete="new-password"
                placeholder="再输入一次密码"
                value={password2}
                onChange={(e) => {
                  setPassword2(e.target.value);
                  setError(null);
                }}
              />
            </span>
          </label>

          <button type="submit" className="btn btn-primary auth-submit" disabled={busy || demoBusy}>
            {busy ? <Spinner size={17} /> : <KeyRound size={17} />}
            {busy ? '正在创建账号…' : '注册并登录'}
          </button>

          <div className="auth-alt">
            <Link to="/login" className="btn btn-outline auth-alt-btn">
              已有账号，去登录
            </Link>
            <button type="button" className="btn btn-demo auth-alt-btn" onClick={() => void startDemo()} disabled={busy || demoBusy}>
              {demoBusy ? <Spinner size={16} /> : null}
              {demoBusy ? '正在准备…' : '先看演示'}
            </button>
          </div>
        </form>
        <footer className="auth-foot">
          <span>没有邀请码？</span>
          <span>请联系家庭管理员在「账本 → 邀请新成员」里生成。</span>
        </footer>
      </main>
    </div>
  );
}

export default Join;
