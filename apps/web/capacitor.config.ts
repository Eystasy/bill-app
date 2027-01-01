import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor is pinned to 8.x: Capacitor 9 requires iOS 16 and would break the
 * iOS 15.5 red line. Do NOT enable CapacitorHttp — it hijacks fetch() and
 * breaks AI streaming (SSE).
 */
const config: CapacitorConfig = {
  appId: 'top.okkk.bill',
  appName: '拾光记账',
  webDir: 'dist',
  ios: {
    contentInset: 'never',
    backgroundColor: '#F2F2F7',
  },
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    allowNavigation: [],
  },
};

export default config;
