import { useAppStore } from '../store/appStore';

let shown = false;

/** 联网失败提示：每次打开软件只弹一次。 */
export function notifyOffline(): void {
  if (shown) return;
  shown = true;
  useAppStore.getState().pushToast('联网失败，数据暂存本地，请检查网络', 'warn', undefined, 6000);
}
