import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.SHOT_BASE || 'http://127.0.0.1:4173';
const OUT = path.resolve('docs/screenshots');
fs.mkdirSync(OUT, { recursive: true });

const jobs = [];
const only = process.argv[2];

function add(job) {
  if (only && !job.name.includes(only)) return;
  jobs.push(job);
}

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

const pages = [
  { slug: 'home', url: '/?demo=1' },
  { slug: 'quick', url: '/quick?demo=1' },
  { slug: 'stats', url: '/stats?demo=1' },
  { slug: 'ledgers', url: '/ledgers?demo=1' },
  { slug: 'settings', url: '/settings?demo=1' },
  { slug: 'trash', url: '/trash?demo=1' },
  { slug: 'shortcuts', url: '/shortcuts?demo=1' },
];

for (const skin of ['ios', 'windows', 'web']) {
  for (const p of pages) {
    add({
      name: `${skin}/${p.slug}`,
      url: `${p.url}&skin=${skin}`,
      viewport: skin === 'ios' ? MOBILE : DESKTOP,
      skin,
      file: `${skin}/${p.slug}.png`,
      deviceScaleFactor: skin === 'ios' ? 2 : 1,
    });
  }
  add({
    name: `${skin}/login`,
    url: `/login?skin=${skin}`,
    viewport: skin === 'ios' ? MOBILE : DESKTOP,
    skin,
    file: `${skin}/login.png`,
    deviceScaleFactor: skin === 'ios' ? 2 : 1,
  });
}

const browser = await chromium.launch();
const problems = [];
for (const job of jobs) {
  const context = await browser.newContext({
    viewport: job.viewport,
    deviceScaleFactor: job.deviceScaleFactor || 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`[${job.name}] console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`[${job.name}] pageerror: ${err.message}`));
  await page.goto(BASE + job.url, { waitUntil: 'networkidle' });
  await page.waitForTimeout(job.wait ?? 900);
  const file = path.join(OUT, job.file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 200));
  console.log(`saved ${job.file}  |  ${bodyText.replace(/\n/g, ' / ')}`);
  await context.close();
}
await browser.close();
if (problems.length) {
  console.log('\nPROBLEMS:');
  for (const p of problems) console.log(p);
} else {
  console.log('\nno console errors');
}
