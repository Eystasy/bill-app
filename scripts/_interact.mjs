import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SHOT_BASE || 'http://127.0.0.1:4173';
const OUT = path.resolve('docs/screenshots/_interact');
fs.mkdirSync(OUT, { recursive: true });

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

const browser = await chromium.launch();
const problems = [];

async function run(name, viewport, url, fn, opts = {}) {
  if (process.argv[2] && !name.includes(process.argv[2])) return;
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: opts.scale || 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    hasTouch: !!opts.touch,
    isMobile: !!opts.touch,
  });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`[${name}] console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`[${name}] pageerror: ${err.message}`));
  await page.goto(BASE + url, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  try {
    await fn(page);
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    console.log('saved', name);
  } catch (e) {
    console.log('FAILED', name, e.message.split('\n')[0]);
    await page.screenshot({ path: path.join(OUT, `${name}-fail.png`) }).catch(() => {});
    problems.push(`[${name}] ${e.message.split('\n')[0]}`);
  }
  await context.close();
}

// 1. mobile quick overlay via FAB
await run('ios-quick-overlay', MOBILE, '/?demo=1&skin=ios', async (page) => {
  await page.locator('.fab').click();
  await page.locator('[data-testid="quick-add"]').waitFor();
}, { scale: 2, touch: true });

// 2. mobile quick overlay type amount + pick category
await run('ios-quick-typed', MOBILE, '/?demo=1&skin=ios', async (page) => {
  await page.locator('.fab').click();
  await page.locator('[data-testid="quick-add"]').waitFor();
  await page.locator('.key').filter({ hasText: /^5$/ }).first().click();
  await page.locator('.key').filter({ hasText: /^8$/ }).first().click();
  await page.locator('.key').filter({ hasText: /^\.$/ }).first().click();
  await page.locator('.cat-cell').filter({ hasText: '外卖' }).click();
}, { scale: 2, touch: true });

// 3. desktop quick overlay
await run('win-quick-overlay', DESKTOP, '/?demo=1&skin=windows', async (page) => {
  await page.locator('.sidebar-add').click();
  await page.locator('[data-testid="quick-add"]').waitFor();
});

// 4. search overlay mobile
await run('ios-search', MOBILE, '/?demo=1&skin=ios', async (page) => {
  await page.locator('.home-search-btn').click();
  await page.locator('.search-input').fill('外卖');
}, { scale: 2, touch: true });

// 5. search overlay desktop
await run('win-search', DESKTOP, '/?demo=1&skin=windows', async (page) => {
  await page.locator('.search-pill').click();
  await page.locator('.search-input').fill('房贷');
});

// 6. AI panel mobile
await run('ios-ai', MOBILE, '/stats?demo=1&skin=ios', async (page) => {
  await page.locator('[data-testid="ai-fab"]').click();
  await page.locator('[data-testid="ai-panel"]').waitFor();
  const chip = page.locator('.ai-chip').first();
  if (await chip.count()) await chip.click();
  await page.waitForTimeout(1800);
}, { scale: 2, touch: true });

// 7. AI panel desktop
await run('win-ai', DESKTOP, '/stats?demo=1&skin=windows', async (page) => {
  await page.locator('.stats-ai-btn').click();
  await page.locator('[data-testid="ai-panel"]').waitFor();
  const chip = page.locator('.ai-chip').nth(1);
  if (await chip.count()) await chip.click();
  await page.waitForTimeout(2200);
});

// 8. categories tab desktop
await run('win-categories', DESKTOP, '/ledgers?demo=1&skin=windows', async (page) => {
  await page.locator('.segmented-item').filter({ hasText: '分类管理' }).click();
  await page.locator('[data-testid="category-manager"]').waitFor();
});

// 9. io tab desktop
await run('win-io', DESKTOP, '/ledgers?demo=1&skin=windows', async (page) => {
  await page.locator('.segmented-item').filter({ hasText: '导入导出' }).click();
  await page.locator('[data-testid="import-export"]').waitFor();
});

// 10. category edit modal
await run('ios-cat-edit', MOBILE, '/ledgers?demo=1&skin=ios', async (page) => {
  await page.locator('.segmented-item').filter({ hasText: '分类管理' }).click();
  await page.locator('[data-testid="category-manager"]').waitFor();
  await page.locator('.cat-manage-row').first().click();
  await page.waitForTimeout(400);
}, { scale: 2, touch: true });

// 11. mobile sidebar drawer
await run('ios-drawer', MOBILE, '/?demo=1&skin=ios', async (page) => {
  await page.locator('.topbar-menu').click();
  await page.waitForTimeout(350);
}, { scale: 2, touch: true });

// 12. mobile stats deeper (scroll chart)
await run('ios-stats-scroll', MOBILE, '/stats?demo=1&skin=ios', async (page) => {
  await page.evaluate(() => window.scrollTo(0, 760));
  await page.waitForTimeout(300);
}, { scale: 2, touch: true });

// 13. mobile ledgers invite section
await run('ios-ledgers-invite', MOBILE, '/ledgers?demo=1&skin=ios', async (page) => {
  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.waitForTimeout(300);
}, { scale: 2, touch: true });

await browser.close();
if (problems.length) {
  console.log('\nPROBLEMS:');
  for (const p of problems) console.log(p);
} else console.log('\nno problems');
