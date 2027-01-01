import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Bell,
  Camera,
  ChevronRight,
  Download,
  Info,
  Keyboard,
  LogOut,
  Server,
  Smartphone,
  Sparkles,
  Trash,
  Vibrate,
  Wallet,
  Zap,
} from 'lucide-react';
import { APP_VERSION, leaveDemo, nativeApiBase, saveApiBase, signOut } from '../boot';
import { isDemoMode, isNativeClient } from '../core/session';
import { isStandalonePwa, runtimePlatform } from '../core/platform';
import { errorText } from '../core/api';
import type { AppSettings } from '../core/types';
import { useAppStore } from '../store/appStore';
import {
  applyDesktopSettings,
  canInstallPwa,
  currentShortcut,
  onInstallStateChange,
  promptInstallPwa,
  setCloseToTray,
  setGlobalShortcut,
} from '../features/native';
import { Avatar, Spinner } from '../components/Icon';
import { ConfirmDialog, Switch } from '../components/Ui';

function Row({
  icon,
  title,
  sub,
  control,
}: {
  icon?: React.ReactNode;
  title: string;
  sub?: React.ReactNode;
  control: React.ReactNode;
}) {
  return (
    <div className="set-row">
      {icon && <span className="set-row-icon">{icon}</span>}
      <div className="set-row-main">
        <strong>{title}</strong>
        {sub && <p>{sub}</p>}
      </div>
      <div className="set-row-control">{control}</div>
    </div>
  );
}

export function Settings() {
  const navigate = useNavigate();
  const user = useAppStore((s) => s.user);
  const group = useAppStore((s) => s.groupId);
  const members = useAppStore((s) => s.members);
  const settings = useAppStore((s) => s.settings);
  const patchSettings = useAppStore((s) => s.patchSettings);
  const aiEnabled = useAppStore((s) => s.aiEnabled);
  const ocrEnabled = useAppStore((s) => s.ocrEnabled);
  const sync = useAppStore((s) => s.sync);
  const pushToast = useAppStore((s) => s.pushToast);
  const demo = isDemoMode();
  const platform = runtimePlatform();
  const isIos = platform === 'ios-native';
  const isTauri = platform === 'tauri';

  const [shortcut, setShortcut] = useState<string>('Ctrl+Alt+B');
  const [shortcutBusy, setShortcutBusy] = useState(false);
  const [apiBase, setApiBase] = useState(() => (isNativeClient() ? nativeApiBase() : ''));
  const [installable, setInstallable] = useState(() => canInstallPwa());
  const [installBusy, setInstallBusy] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  useEffect(() => onInstallStateChange(() => setInstallable(canInstallPwa())), []);

  useEffect(() => {
    if (!isTauri) return;
    void currentShortcut().then((s) => {
      if (s) setShortcut(s);
    });
  }, [isTauri]);

  useEffect(() => {
    if (!isTauri) return;
    void applyDesktopSettings(settings);
  }, [isTauri, settings]);

  const set = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => patchSettings({ [key]: value } as Partial<AppSettings>);

  const toggleShortcut = async (enabled: boolean) => {
    if (shortcutBusy) return;
    setShortcutBusy(true);
    try {
      const ok = await setGlobalShortcut(enabled);
      set('globalShortcutEnabled', enabled);
      if (enabled && !ok) pushToast('全局快捷键注册失败，可能被其他程序占用；可在设置里改绑或关闭', 'warn');
      else pushToast(enabled ? `全局快捷键已开启（${shortcut}）` : '全局快捷键已关闭', 'success');
    } finally {
      setShortcutBusy(false);
    }
  };

  const toggleTray = async (enabled: boolean) => {
    await setCloseToTray(enabled);
    set('closeToTray', enabled);
    pushToast(enabled ? '关闭窗口时将缩到托盘' : '关闭窗口时将直接退出', 'info');
  };

  const doInstall = async () => {
    if (installBusy) return;
    setInstallBusy(true);
    try {
      const res = await promptInstallPwa();
      if (res === 'accepted') pushToast('已安装，可从桌面或主屏幕直接打开', 'success');
      else if (res === 'dismissed') pushToast('已取消安装', 'info');
      else pushToast('当前浏览器没有弹出安装提示，请用浏览器菜单里的“安装应用 / 添加到主屏幕”', 'info');
    } finally {
      setInstallBusy(false);
    }
  };

  const saveBase = () => {
    const saved = saveApiBase(apiBase);
    setApiBase(saved);
    pushToast(`服务器地址已保存：${saved}。如已登录，请退出后重新登录以连接新服务器`, 'success');
  };

  const doLogout = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    try {
      if (demo) {
        await leaveDemo();
      } else {
        await signOut();
        navigate('/login', { replace: true });
      }
    } catch (err) {
      pushToast(errorText(err, '退出失败'), 'error');
      setLogoutBusy(false);
    }
  };

  const memberCount = Math.max(members.length, 1);
  const standalone = isStandalonePwa();

  return (
    <div className="page settings-page" data-testid="settings-page">
      <div className="home-head">
        <div className="home-head-row">
          <div className="home-title-wrap">
            <span className="eyebrow">个人与偏好</span>
            <h1 className="page-title">设置</h1>
          </div>
        </div>
      </div>

      <section className="profile-card">
        <div className="profile-card-avatar">
          <Avatar value={user?.avatar ?? null} size={64} fallback={(user?.display_name || user?.username || '我').slice(0, 1)} ring />
        </div>
        <div className="profile-card-main">
          <div className="profile-card-name">
            <strong>{user?.display_name || user?.username || '我'}</strong>
            {user?.is_admin === 1 && <span className="admin-tag">管理员</span>}
            {demo && <span className="demo-tag">演示模式</span>}
          </div>
          <span className="profile-card-sub">
            @{user?.username} · {user?.group_name || '我的家'} · {memberCount} 位成员
          </span>
          <span className="profile-card-meta">
            {demo
              ? '演示数据只保存在这台设备，修改不会上传，也不会影响正式账本。'
              : `同步：待上传 ${sync.pendingOps} 项 · 冲突 ${sync.conflicts} 项 · 账本 ${group ? '' : ''}本地优先，通知即时同步`}
          </span>
        </div>
      </section>

      <section className="card set-card">
        <h2 className="set-title">
          <Wallet size={17} /> 记账偏好
        </h2>
        <Row
          icon={<Zap size={18} />}
          title="打开即记账"
          sub="冷启动后直接弹出记账面板，关闭面板回到首页；关掉则先看到账单列表。"
          control={<Switch checked={settings.openQuickOnLaunch} label="打开即记账" onChange={(v) => set('openQuickOnLaunch', v)} />}
        />
        <Row
          icon={<Vibrate size={18} />}
          title="保存时轻触震动"
          sub={isIos ? '保存账单成功时用 Taptic Engine 轻震一下，给手指一个确认。' : '仅在 iPhone 客户端生效（使用系统 Taptic Engine）。'}
          control={<Switch checked={settings.hapticOnSave && isIos} label="保存时轻触震动" disabled={!isIos} onChange={(v) => set('hapticOnSave', v)} />}
        />
        <Row
          icon={<Sparkles size={18} />}
          title="AI 分析时包含备注原文"
          sub="默认关闭：只把汇总数字、分类合计和金额发给服务端，备注原文不出设备。开启后会一并发送周期内支出金额前 10 笔的备注。"
          control={<Switch checked={settings.includeNotesInAi} label="AI 分析包含备注" onChange={(v) => set('includeNotesInAi', v)} />}
        />
      </section>

      {isTauri && (
        <section className="card set-card">
          <h2 className="set-title">
            <Keyboard size={17} /> Windows 桌面
          </h2>
          <Row
            icon={<Keyboard size={18} />}
            title={`全局快捷键 ${shortcut}`}
            sub="在任意应用里按下即可唤起“记一笔”窗口。可与其它软件冲突，冲突时注册会失败并提示，可以在这里关闭。"
            control={
              shortcutBusy ? (
                <Spinner size={18} />
              ) : (
                <Switch checked={settings.globalShortcutEnabled} label="全局快捷键" onChange={(v) => void toggleShortcut(v)} />
              )
            }
          />
          <Row
            icon={<Bell size={18} />}
            title="关闭时缩到托盘"
            sub="开启后点关闭按钮只是隐藏到系统托盘，记账数据和同步继续在后台运行；托盘菜单里选“退出”才会真正退出。默认关闭。"
            control={<Switch checked={settings.closeToTray} label="关闭时缩到托盘" onChange={(v) => void toggleTray(v)} />}
          />
          <Row
            icon={<Info size={18} />}
            title="记住窗口大小与位置"
            sub="下次打开时恢复上次的位置、大小和最大化状态（自动完成，无需设置）。"
            control={<span className="set-static">已开启</span>}
          />
        </section>
      )}

      {platform === 'web' && (
        <section className="card set-card">
          <h2 className="set-title">
            <Download size={17} /> 安装与离线
          </h2>
          <Row
            icon={<Download size={18} />}
            title="安装到桌面 / 主屏幕（PWA）"
            sub={
              standalone
                ? '你正在使用已安装的应用，离线也能打开并记账。'
                : 'Service Worker 只缓存应用外壳（页面、脚本、图标），不缓存任何接口数据；断网时照常打开并记账，联网后自动同步。'
            }
            control={
              standalone ? (
                <span className="set-static">已安装</span>
              ) : (
                <button type="button" className="btn btn-outline btn-sm" onClick={() => void doInstall()} disabled={installBusy}>
                  {installBusy ? <Spinner size={14} /> : installable ? '立即安装' : '如何安装'}
                </button>
              )
            }
          />
          <Row
            icon={<Sparkles size={18} />}
            title="版本更新"
            sub="发现新版本时会在页面内提示“发现新版本 · 刷新”，点一下刷新即可，不会打断正在记的账。"
            control={<span className="set-static">自动检查</span>}
          />
        </section>
      )}

      <section className="card set-card">
        <h2 className="set-title">
          <Smartphone size={17} /> 数据与工具
        </h2>
        <Link to="/trash" className="set-link">
          <span className="set-row-icon">
            <Trash size={18} />
          </span>
          <span className="set-link-main">
            <strong>回收站</strong>
            <em>查看已删除的账单并恢复</em>
          </span>
          <ChevronRight size={18} />
        </Link>
        <Link to="/ledgers?tab=categories" className="set-link">
          <span className="set-row-icon">
            <Wallet size={18} />
          </span>
          <span className="set-link-main">
            <strong>分类与平摊设置</strong>
            <em>新增、改名、排序、默认平摊与停用分类</em>
          </span>
          <ChevronRight size={18} />
        </Link>
        <Link to="/ledgers?tab=io" className="set-link">
          <span className="set-row-icon">
            <Download size={18} />
          </span>
          <span className="set-link-main">
            <strong>导入 / 导出 xlsx</strong>
            <em>离线导出 Excel，或先预览再批量导入</em>
          </span>
          <ChevronRight size={18} />
        </Link>
        <Link to="/shortcuts" className="set-link">
          <span className="set-row-icon">
            <Zap size={18} />
          </span>
          <span className="set-link-main">
            <strong>快捷指令 / URL Scheme</strong>
            <em>iPhone 敲击背面记账与截屏识别</em>
          </span>
          <ChevronRight size={18} />
        </Link>
      </section>

      <section className="card set-card">
        <h2 className="set-title">
          <Server size={17} /> 服务与能力
        </h2>
        <Row
          icon={<Sparkles size={18} />}
          title="AI 分析"
          sub={demo ? '演示模式使用本机示例回答，不访问任何大模型。' : aiEnabled ? '服务器已配置大模型，可在统计页右下角使用。' : '服务器未配置大模型密钥，统计页不显示 AI 入口。'}
          control={<span className={`cap-pill ${demo || aiEnabled ? 'is-on' : ''}`}>{demo ? '演示可用' : aiEnabled ? '已开启' : '未开启'}</span>}
        />
        <Row
          icon={<Camera size={18} />}
          title="截图识别（OCR）"
          sub={
            isIos
              ? 'iOS 使用本机 Vision 识别，截图不上传。'
              : demo
                ? '演示模式使用示例小票模拟识别结果，不会真正上传图片。'
                : ocrEnabled
                  ? '服务器已启用 OCR（图片压缩到 ≤100KB 后上传，识别后即丢弃）。'
                  : '服务器未安装或未启用 OCR 组件。'
          }
          control={<span className={`cap-pill ${demo || ocrEnabled || isIos ? 'is-on' : ''}`}>{demo ? '演示可用' : isIos ? '本机可用' : ocrEnabled ? '已开启' : '未开启'}</span>}
        />
        {isNativeClient() && !demo && (
          <div className="set-api-base">
            <label className="field">
              <span className="field-label">服务器地址</span>
              <input
                className="input"
                type="url"
                inputMode="url"
                value={apiBase}
                placeholder="https://bill.example.com"
                onChange={(e) => setApiBase(e.target.value)}
                aria-label="服务器地址"
              />
              <span className="field-hint">客户端直接连接这里填写的服务器；修改后需要退出并重新登录。</span>
            </label>
            <button type="button" className="btn btn-outline btn-sm" onClick={saveBase}>
              保存地址
            </button>
          </div>
        )}
      </section>

      <section className="card set-card">
        <h2 className="set-title">
          <Info size={17} /> 关于
        </h2>
        <div className="about-box">
          <div className="about-brand">
            <span className="brand-mark">¥</span>
            <div>
              <strong>拾光记账</strong>
              <span>版本 {APP_VERSION} · {demo ? '演示模式' : '正式版'}</span>
            </div>
          </div>
          <p>
            三端同步的家庭记账应用：iPhone、Windows 桌面和网页共用一套数据；离线也能记账，联网后自动同步。
            所有金额以“分”为整数保存和计算，不进行四舍五入到元。
          </p>
          <p>
            v1 不包含：转账、资产负债、报销、预算、周期账单、多币种、语音输入。
          </p>
        </div>
      </section>

      <div className="settings-actions">
        <button type="button" className="btn btn-danger-ghost settings-logout" onClick={() => setConfirmLogout(true)}>
          <LogOut size={17} /> {demo ? '退出演示模式，去登录正式账号' : '退出登录'}
        </button>
      </div>

      <ConfirmDialog
        open={confirmLogout}
        title={demo ? '退出演示模式？' : '退出登录？'}
        message={
          demo ? (
            <>演示模式里的修改只在本机；退出后可以回到登录页连接正式服务器。演示数据仍会保留在本机，下次进入演示模式还能看到。</>
          ) : (
            <>
              退出后这台设备上的账单仍会保留（下次登录继续使用）；<strong>尚未上传的修改需要重新登录后才会同步</strong>，建议先等右上角显示“已同步”。
            </>
          )
        }
        confirmLabel={demo ? '退出演示' : '退出登录'}
        danger
        busy={logoutBusy}
        onCancel={() => setConfirmLogout(false)}
        onConfirm={() => void doLogout()}
      />
    </div>
  );
}

export default Settings;
