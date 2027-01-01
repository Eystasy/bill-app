import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, KeyRound, Lock, Sparkles, User } from 'lucide-react';
import { APP_VERSION, enterDemo, isNativeClient, nativeApiBase, saveApiBase, signIn } from '../boot';
import { errorText } from '../core/api';
import { isDemoMode } from '../core/session';
import { DEFAULT_NATIVE_API } from '../core/platform';
import { useAppStore } from '../store/appStore';
import { Spinner } from '../components/Icon';

export function AuthAside() {
  return (
    <aside className="auth-aside">
      <div className="auth-aside-brand">
        <span className="brand-mark auth-brand-mark">¥</span>
        <div>
          <strong>好记账</strong>
          <span>三端同步的家庭记账</span>
        </div>
      </div>
      <div className="auth-aside-copy">
        <h2>
          记下每一笔，
          <br />
          把日子过成想要的样子。
        </h2>
        <p>iPhone、Windows 和网页共用一本账。没网也能记，有网自动同步；总账本只读汇总，分账本各记各的。</p>
      </div>
      <div className="auth-preview" aria-hidden="true">
        <div className="auth-preview-card">
          <div className="auth-preview-top">
            <span>12月 · 总账本</span>
            <em>只读</em>
          </div>
          <span className="auth-preview-label">总支出</span>
          <strong className="auth-preview-amount">¥3,280.00</strong>
          <div className="auth-preview-row">
            <span>收入 ¥0.00</span>
            <span className="is-neg">结余 -¥3,280.00</span>
          </div>
          <div className="auth-preview-bars">
            <i style={{ height: '38%' }} />
            <i style={{ height: '56%' }} />
            <i style={{ height: '44%' }} />
            <i style={{ height: '78%' }} />
            <i style={{ height: '62%' }} />
            <i style={{ height: '92%' }} />
            <i style={{ height: '48%' }} />
          </div>
        </div>
        <div className="auth-preview-chip auth-chip-a">🍜 外卖 · ¥30.80</div>
        <div className="auth-preview-chip auth-chip-b">🏠 房贷 · 平摊</div>
      </div>
      <ul className="auth-points">
        <li>离线记账，联网自动同步</li>
        <li>家庭共享：总账本 + 各自分账本</li>
        <li>平摊自动对账 · 截图识别 · AI 分析</li>
      </ul>
      <span className="auth-aside-foot">v{APP_VERSION} · 仅限受邀成员使用</span>
    </aside>
  );
}

export function Login() {
  const navigate = useNavigate();
  const bootError = useAppStore((s) => s.bootError);
  const pushToast = useAppStore((s) => s.pushToast);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const native = isNativeClient();
  const [apiBase, setApiBase] = useState(() => {
    const cur = native ? nativeApiBase() : '';
    return cur === DEFAULT_NATIVE_API ? '' : cur.replace(/^https:\/\//, '');
  });
  const [server, setServer] = useState(() => (native ? nativeApiBase() : ''));
  const [showServer, setShowServer] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const u = username.trim();
    if (!u || !password) {
      setError('请输入用户名和密码');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await signIn(u, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorText(err, '登录失败，请检查用户名和密码'));
    } finally {
      setBusy(false);
    }
  };

  const startDemo = async () => {
    if (demoBusy || busy) return;
    setDemoBusy(true);
    setError(null);
    try {
      if (isDemoMode()) {
        navigate('/', { replace: true });
        return;
      }
      await enterDemo();
      pushToast('已进入演示模式：数据只保存在本机，可放心试用', 'info');
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '演示数据初始化失败');
    } finally {
      setDemoBusy(false);
    }
  };

  const saveServer = () => {
    const value = apiBase.trim().replace(/\/+$/, '');
    if (value && !/^(https?:\/\/)?[^\s/:?#]+\.[^\s/:?#]+(:\d{1,5})?$/i.test(value)) {
      setError('服务器域名格式不对，例如 bill.example.com');
      return;
    }
    const saved = saveApiBase(value);
    setServer(saved);
    setApiBase(saved === DEFAULT_NATIVE_API ? '' : saved.replace(/^https:\/\//, ''));
    setShowServer(false);
    setError(null);
    pushToast(`已使用服务器：${saved}`, 'success');
  };

  return (
    <div className="auth-page">
      <AuthAside />
      <main className="auth-main">
        <form className="auth-card" onSubmit={(e) => void submit(e)} noValidate>
          <div className="auth-card-head">
            <span className="eyebrow">欢迎回来</span>
            <h1>登录好记账</h1>
            <p>使用管理员为你创建的账号登录。</p>
          </div>

          {(error || bootError) && (
            <div className="auth-error" role="alert">
              {error || bootError}
            </div>
          )}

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
                placeholder="例如 linxia"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  setError(null);
                }}
                autoFocus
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
                name="password"
                autoComplete="current-password"
                placeholder="输入密码"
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

          <button type="submit" className="btn btn-primary auth-submit" disabled={busy || demoBusy}>
            {busy ? <Spinner size={17} /> : <KeyRound size={17} />}
            {busy ? '正在登录…' : '登录'}
          </button>

          <div className="auth-divider">
            <span>还没有账号？</span>
          </div>

          <div className="auth-alt">
            <Link to="/join" className="btn btn-outline auth-alt-btn">
              凭邀请码注册
            </Link>
            <button type="button" className="btn btn-demo auth-alt-btn" onClick={() => void startDemo()} disabled={busy || demoBusy}>
              {demoBusy ? <Spinner size={16} /> : <Sparkles size={16} />}
              {demoBusy ? '正在准备演示数据…' : '先看演示（不用登录）'}
            </button>
          </div>
          <p className="auth-demo-hint">演示模式的数据只存在这台设备上，不会上传，也不会影响正式账本。</p>

          {native && (
            <div className="auth-server">
              <button type="button" className="btn btn-outline" onClick={() => setShowServer((v) => !v)}>
                {showServer ? '收起' : '自定义服务器'}
              </button>
              <p className="auth-demo-hint">当前服务器：{server.replace(/^https:\/\//, '')}</p>
              {showServer && (
                <div className="auth-server-row">
                  <input
                    className="input"
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={apiBase}
                    placeholder="输入域名，留空用默认"
                    onChange={(e) => setApiBase(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        saveServer();
                      }
                    }}
                    aria-label="服务器域名"
                  />
                  <button type="button" className="btn btn-primary btn-sm" onClick={saveServer}>
                    保存
                  </button>
                </div>
              )}
            </div>
          )}
        </form>

        <footer className="auth-foot">
          <span>不开放公开注册</span>
          <span>·</span>
          <span>新成员请向管理员索取邀请码（72 小时有效，仅可使用一次）</span>
        </footer>
      </main>
    </div>
  );
}

export default Login;
