import { registerPlugin } from '@capacitor/core';

import type { BillNativePlugin } from './definitions';

const BillNative = registerPlugin<BillNativePlugin>('BillNative', {
  web: () => import('./web.js').then((m) => new m.BillNativeWeb()),
});

export * from './definitions.js';
export { BillNative };
