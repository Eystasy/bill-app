// Temporary end-to-end check against the real FastAPI backend (proxied by Vite preview on 4173).
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SHOT_BASE || 'http://127.0.0.1:4173';
const OUT = path.resolve('docs/screenshots/_live');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const problems = [];
const log = (...a) => console.log(...a);

function watch(page, name) {
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`[${name}] console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400) problems.push(`[${name}] ${r.status()} ${r.request().method()} ${r.url()}`);
  });
}

const shot = async (page, name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  log('saved', name);
};

try {
  // ---------- Admin (desktop / windows skin) ----------
  const actx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const admin = await actx.newPage();
  watch(admin, 'admin');
  await admin.goto(BASE + '/', { waitUntil: 'networkidle' });
  await admin.locator('input[name=username]').waitFor();
  await shot(admin, 'live-01-login');
  await admin.fill('input[name=username]', 'admin');
  await admin.fill('input[name=password]', 'admin12345');
  await admin.click('button[type=submit]');
  await admin.locator('[data-testid=home-page]').waitFor({ timeout: 10000 });
  await admin.waitForTimeout(1500);
  await shot(admin, 'live-02-admin-home-empty');
  const emptyText = await admin.locator('[data-testid=home-page]').innerText();
  log('admin home after login:', emptyText.replace(/\s+/g, ' ').slice(0, 200));

  // Create invite
  await admin.goto(BASE + '/ledgers', { waitUntil: 'networkidle' });
  await admin.locator('[data-testid=ledgers-page]').waitFor();
  await admin.getByRole('button', { name: /生成邀请码/ }).click();
  await admin.locator('[data-testid=invite-code]').waitFor({ timeout: 8000 });
  await admin.waitForTimeout(600);
  const codeText = await admin.locator('[data-testid=invite-code]').innerText();
  const code = (codeText.match(/[A-Z2-9]{10}/) || [])[0];
  log('invite code:', code, '| raw:', codeText.replace(/\s+/g, ' ').slice(0, 80));
  if (!code) throw new Error('no invite code found in DOM');
  await shot(admin, 'live-03-admin-invite');

  // ---------- Bob joins (mobile / ios skin) ----------
  const bctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    isMobile: true,
    hasTouch: true,
  });
  const bob = await bctx.newPage();
  watch(bob, 'bob');
  await bob.goto(BASE + '/join?skin=ios', { waitUntil: 'networkidle' });
  await bob.fill('input[name=code]', code);
  await bob.fill('input[name=username]', 'bob');
  await bob.fill('input[name=display_name]', '周屿');
  await bob.fill('input[name=new-password]', 'bobpass12');
  await bob.fill('input[name=confirm-password]', 'bobpass12');
  await shot(bob, 'live-04-bob-join-filled');
  await bob.click('button[type=submit]');
  await bob.locator('[data-testid=home-page]').waitFor({ timeout: 10000 });
  await bob.waitForTimeout(1800);
  await shot(bob, 'live-05-bob-home');
  log('bob home:', (await bob.locator('[data-testid=home-page]').innerText()).replace(/\s+/g, ' ').slice(0, 220));

  // ---------- Bob adds 25.50 外卖 via quick add ----------
  await bob.locator('.fab').click();
  await bob.locator('[data-testid=quick-add]').waitFor();
  for (const k of ['2', '5', '.', '5']) {
    await bob.locator(`.key[data-key="${k}"]`).first().click();
  }
  await bob.locator('.cat-cell').filter({ hasText: '外卖' }).click();
  await shot(bob, 'live-06-bob-quick-filled');
  await bob.locator('.key[data-key="save"]').click();
  await bob.locator('[data-testid=quick-add]').waitFor({ state: 'detached', timeout: 8000 });
  await bob.waitForTimeout(1200);
  const bobHome = await bob.locator('[data-testid=home-page]').innerText();
  log('bob home after add:', bobHome.replace(/\s+/g, ' ').slice(0, 260));
  if (!bobHome.includes('25.50')) throw new Error('bob home does not show 25.50');
  await shot(bob, 'live-07-bob-after-add');

  // ---------- Admin sees it through WS → pull ----------
  let seen = false;
  for (let i = 0; i < 20; i++) {
    const t = await admin.locator('[data-testid=home-page]').innerText();
    if (t.includes('25.50')) {
      seen = true;
      break;
    }
    await admin.waitForTimeout(300);
  }
  log('admin saw bob txn via WS:', seen);
  if (!seen) {
    // Fallback: does a manual reload show it?
    await admin.reload({ waitUntil: 'networkidle' });
    await admin.waitForTimeout(1200);
    log('after reload contains 25.50:', (await admin.locator('[data-testid=home-page]').innerText()).includes('25.50'));
  }
  await admin.waitForTimeout(800);
  await shot(admin, 'live-08-admin-sees-bob-txn');

  // ---------- Admin adds 12.00 买菜 via desktop sidebar button ----------
  await admin.locator('.sidebar-add').click();
  await admin.locator('[data-testid=quick-add]').waitFor();
  for (const k of ['1', '2']) {
    await admin.locator(`.key[data-key="${k}"]`).first().click();
  }
  await admin.locator('.cat-cell').filter({ hasText: '买菜' }).click();
  await shot(admin, 'live-09-admin-quick-filled');
  await admin.locator('.key[data-key="save"]').click();
  await admin.locator('[data-testid=quick-add]').waitFor({ state: 'detached', timeout: 8000 });
  await admin.waitForTimeout(1200);
  await shot(admin, 'live-10-admin-after-add');

  let bobSees = false;
  for (let i = 0; i < 20; i++) {
    const t = await bob.locator('[data-testid=home-page]').innerText();
    if (t.includes('12.00')) {
      bobSees = true;
      break;
    }
    await bob.waitForTimeout(300);
  }
  log('bob saw admin txn via WS:', bobSees);
  await bob.waitForTimeout(600);
  await shot(bob, 'live-11-bob-sees-admin-txn');

  // ---------- Stats page on both ----------
  await admin.goto(BASE + '/stats', { waitUntil: 'networkidle' });
  await admin.locator('[data-testid=stats-page]').waitFor();
  await admin.waitForTimeout(1000);
  await shot(admin, 'live-12-admin-stats');
  log('admin stats:', (await admin.locator('[data-testid=stats-page]').innerText()).replace(/\s+/g, ' ').slice(0, 240));

  await bob.locator('.tabbar a, .tabbar button').filter({ hasText: '统计' }).first().click().catch(() => {});
  await bob.waitForTimeout(1200);
  await shot(bob, 'live-13-bob-stats');

  // ---------- Ledgers page shows both ledgers / members ----------
  await admin.goto(BASE + '/ledgers', { waitUntil: 'networkidle' });
  await admin.waitForTimeout(1200);
  await shot(admin, 'live-14-admin-ledgers');
  const ledText = await admin.locator('[data-testid=ledgers-page]').innerText();
  log('ledgers members:', /周屿/.test(ledText), /2 位成员/.test(ledText));
} catch (e) {
  log('LIVE FLOW FAILED:', e.message.split('\n').slice(0, 3).join(' | '));
  problems.push(`flow: ${e.message.split('\n')[0]}`);
} finally {
  await browser.close();
  if (problems.length) {
    log('\nPROBLEMS:');
    for (const p of problems) log(' -', p);
  } else log('\nno problems');
}
