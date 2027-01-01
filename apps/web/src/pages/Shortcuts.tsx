import { useState } from 'react';
import { Camera, Copy, Smartphone, Zap } from 'lucide-react';
import { isDemoMode, isNativeClient } from '../core/session';
import { runtimePlatform } from '../core/platform';
import { useAppStore } from '../store/appStore';

const URL_ADD = 'billapp://add';
const URL_CLIP = 'billapp://add?from=clipboard';

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function UrlCopyRow({ url, label, hint }: { url: string; label: string; hint: string }) {
  const pushToast = useAppStore((s) => s.pushToast);
  return (
    <div className="sc-url-row">
      <div className="sc-url-main">
        <strong>{label}</strong>
        <code>{url}</code>
        <span>{hint}</span>
      </div>
      <button
        type="button"
        className="btn btn-outline btn-sm"
        onClick={() => {
          void copy(url).then((ok) => pushToast(ok ? `已复制 ${url}` : `复制失败，请手动输入：${url}`, ok ? 'success' : 'warn'));
        }}
      >
        <Copy size={14} /> 复制
      </button>
    </div>
  );
}

export function Shortcuts() {
  const platform = runtimePlatform();
  const demo = isDemoMode();
  const [pretendIos, setPretendIos] = useState(false);
  const showIosGuide = platform === 'ios-native' || pretendIos || platform === 'web';

  return (
    <div className="page shortcuts-page" data-testid="shortcuts-page">
      <div className="home-head">
        <div className="home-head-row">
          <div className="home-title-wrap">
            <span className="eyebrow">敲击背面，两步记账</span>
            <h1 className="page-title">快捷指令</h1>
          </div>
          <span className="sc-platform-pill">
            <Smartphone size={15} /> {platform === 'ios-native' ? 'iOS 客户端' : platform === 'tauri' ? 'Windows 客户端' : isNativeClient() ? '客户端' : '网页版'}
          </span>
        </div>
        <p className="page-lead">
          iOS 16 的 App Intents 在 15.5 上不可用，所以拾光记账用 <strong>URL Scheme + 系统快捷指令</strong> 实现“敲两下手机背面就打开记账”和“截屏后自动识别账单”。
        </p>
      </div>

      <section className="card sc-card">
        <div className="card-head">
          <div>
            <h2 className="card-title">
              <Zap size={17} /> 两个 URL Scheme
            </h2>
            <p className="card-sub">只在这台 iPhone 上安装了拾光记账时有效。</p>
          </div>
        </div>
        <UrlCopyRow url={URL_ADD} label="记一笔" hint="打开精简记账页（分类 + 键盘），直接开始记账。" />
        <UrlCopyRow url={URL_CLIP} label="截图记账" hint="读取剪贴板里的截图，用本机 Vision 识别后进入“待确认”页；确认前不会入账。" />
      </section>

      {showIosGuide ? (
        <>
          <section className="card sc-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">在“快捷指令”App 里建两个快捷指令</h2>
                <p className="card-sub">只需手动建一次，大约 1 分钟。</p>
              </div>
            </div>

            <div className="sc-steps">
              <div className="sc-step">
                <span className="sc-step-no">1</span>
                <div className="sc-step-body">
                  <h3>“记一笔”快捷指令</h3>
                  <ol>
                    <li>打开系统「快捷指令」App，点右上角 <b>＋</b> 新建快捷指令，命名为「记一笔」。</li>
                    <li>添加动作 <b>“打开 URL”</b>（在“网页”或搜索栏里找）。</li>
                    <li>把 URL 填成 <code>billapp://add</code>，完成后点“完成”。</li>
                  </ol>
                </div>
              </div>
              <div className="sc-step">
                <span className="sc-step-no">2</span>
                <div className="sc-step-body">
                  <h3>
                    <Camera size={16} /> “截图记账”快捷指令
                  </h3>
                  <ol>
                    <li>再新建一个快捷指令，命名为「截图记账」。</li>
                    <li>添加动作 <b>“截屏”</b>，接着添加 <b>“拷贝到剪贴板”</b>，让它接收截屏结果。</li>
                    <li>添加动作 <b>“打开 URL”</b>，填入 <code>billapp://add?from=clipboard</code>。</li>
                    <li>完成后点“完成”。（也可以在分享表单里直接运行它，不必截屏。）</li>
                  </ol>
                </div>
              </div>
              <div className="sc-step">
                <span className="sc-step-no">3</span>
                <div className="sc-step-body">
                  <h3>绑定到“轻点背面”（iPhone 8 及以上）</h3>
                  <ol>
                    <li>打开系统 <b>设置 → 辅助功能 → 触控 → 轻点背面</b>。</li>
                    <li><b>轻点两下</b> 选择「记一笔」；<b>轻点三下</b> 选择「截图记账」。</li>
                    <li>以后轻点两下手机背面就会弹出记账面板；轻点三下会自动截屏并识别，核对后点“确认入账”即可。</li>
                  </ol>
                </div>
              </div>
            </div>
          </section>

          <section className="card sc-card sc-privacy">
            <div className="card-head">
              <div>
                <h2 className="card-title">隐私与确认</h2>
              </div>
            </div>
            <ul className="sc-privacy-list">
              <li>
                <strong>识别在本机完成：</strong>iOS 客户端用系统 Vision 识别文字，截图不会上传到服务器；图片识别后即丢弃，不保存在账单里。
              </li>
              <li>
                <strong>识别结果不会自动入账：</strong>无论识别出多少信息，都会先停在确认页，由你核对金额、分类、日期和备注后再点“确认入账”。
              </li>
              <li>
                <strong>识别错了改分类，下次会记住：</strong>在同一台设备上，你为某个商户改过的分类会优先用于下次识别（只存在本机）。
              </li>
              <li>
                <strong>重复提醒：</strong>同一天、同一账本已有一笔相同金额的账单时，确认页会提示“可能重复”，避免连按两次背面记重。
              </li>
            </ul>
          </section>
        </>
      ) : (
        <section className="card sc-card">
          <div className="card-head">
            <div>
              <h2 className="card-title">这个功能在 iPhone 上使用</h2>
              <p className="card-sub">当前是 Windows 或网页环境，URL Scheme 只对 iOS 客户端生效。</p>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setPretendIos(true)}>
              仍要查看 iOS 设置步骤
            </button>
          </div>
        </section>
      )}

      {platform === 'tauri' && (
        <section className="card sc-card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Windows 客户端的快捷方式</h2>
            </div>
          </div>
          <ul className="sc-privacy-list">
            <li>
              <strong>全局快捷键 Ctrl + Alt + B：</strong>在任意应用里唤起记账窗口（可在设置里修改或关闭）。
            </li>
            <li>
              <strong>托盘图标：</strong>右键菜单可“快速记账 / 打开 / 退出”；关闭窗口默认最小化到任务栏，开启“关闭时缩到托盘”后缩到托盘。
            </li>
            <li>
              <strong>Ctrl + V：</strong>记账面板支持直接粘贴截图，或用“截图”按钮选择图片后识别。
            </li>
          </ul>
        </section>
      )}

      {demo && (
        <p className="sc-demo-note">当前处于演示模式：点 ＋ 里的“截图”会使用示例小票模拟识别，方便直接体验确认入账流程。</p>
      )}
    </div>
  );
}

export default Shortcuts;
