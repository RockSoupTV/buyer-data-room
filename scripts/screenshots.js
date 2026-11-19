// Walks the whole test flow in a headless browser against a local server and saves
// screenshots to ./screenshots. Uses a throwaway data folder; pretend people only.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { setBanner } from '../src/views.js';
import { seed, DEMO } from './seed-demo.js';

const OUT = path.resolve('screenshots');
const work = path.resolve('.shots-data');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const PORT = 3999;
const config = loadConfig({ DATA_DIR: path.join(work, 'data'), LOCAL_STORAGE_ROOT: path.join(work, 'files'), STORAGE: 'local', MAIL: 'console', QUIET_OUTBOX: '1', PORT: String(PORT), SESSION_SECRET: 'screenshots-secret-screenshots' });
setBanner('TEST VERSION: no real emails (see /dev/outbox) · mock Drive on local disk');
const ctx = await createApp(config);
await seed(config, ctx);
const server = ctx.app.listen(PORT);
const base = `http://localhost:${PORT}`;
const code = (to) => ctx.mailer.readOutbox().filter((m) => m.to === to).at(-1).text.match(/\b(\d{6})\b/)[1];

const exe = process.env.CHROME || '/usr/bin/google-chrome';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
const desk = { viewport: { width: 1280, height: 860 } };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const shot = async (page, name, full = true) => { await page.screenshot({ path: path.join(OUT, name), fullPage: full }); console.log('saved', name); };

async function staffLogin(page, email) {
  await page.goto(`${base}/staff/login`);
  await page.fill('input[name=email]', email);
  await page.click('button:has-text("Email me a code")');
  await page.fill('input[name=code]', code(email));
  await page.click('button:has-text("Sign in")');
}

try {
  // Salesperson builds a room.
  const salesCtx = await browser.newContext(desk);
  const s = await salesCtx.newPage();
  await s.goto(`${base}/staff/login`);
  await shot(s, '01-team-sign-in.png');
  await staffLogin(s, DEMO.sales.email);
  await s.goto(`${base}/app/rooms/new?job=1`);
  await s.fill('input[name=buyer_name]', DEMO.buyer.name);
  await s.fill('input[name=buyer_email]', DEMO.buyer.email);
  await s.fill('input[name=buyer_company]', DEMO.buyer.company);
  await s.check('label:has-text("Offering Memorandum.pdf") input');
  await s.check('label:has-text("Rent Roll 2026.pdf") input');
  await s.fill('textarea[name=note]', 'Met at the demo event. Wants the OM and rent roll.');
  await shot(s, '02-salesperson-checklist.png');
  await s.click('button:has-text("Send to Brian for approval")');

  // Brian approves.
  const adminCtx = await browser.newContext(desk);
  const a = await adminCtx.newPage();
  await staffLogin(a, DEMO.admin.email);
  await shot(a, '03-admin-dashboard-pending.png');
  await a.click('a:has-text("Pat Buyer")');
  await shot(a, '04-admin-approve-room.png');
  await a.click('button:has-text("Approve and send invite")');
  const roomUrl = a.url().split('?')[0];
  const token = (await ctx.db.get('SELECT token FROM rooms ORDER BY id DESC LIMIT 1')).token;

  await a.goto(`${base}/dev/outbox`);
  await shot(a, '05-test-outbox.png');

  // Buyer on a phone.
  const buyerCtx = await browser.newContext(phone);
  const b = await buyerCtx.newPage();
  await b.goto(`${base}/r/${token}`);
  await shot(b, '06-buyer-phone-enter-email.png');
  await b.fill('input[name=email]', DEMO.buyer.email);
  await b.click('button:has-text("Email me a code")');
  await b.fill('input[name=code]', code(DEMO.buyer.email));
  await b.click('button:has-text("Continue")');
  await b.click('button:has-text("Continue to the NDA")');
  await b.fill('input[name=typed_name]', DEMO.buyer.name);
  await b.check('input[name=agree]');
  await shot(b, '07-buyer-phone-nda.png', false);
  await b.click('button:has-text("I agree")');
  await shot(b, '08-buyer-phone-room.png');

  // Buyer on a desktop: watermarked viewer.
  const buyerDesk = await browser.newContext(desk);
  await buyerDesk.addCookies((await buyerCtx.cookies()).map((c) => ({ ...c })));
  const v = await buyerDesk.newPage();
  const doc = (await ctx.db.get(`SELECT id FROM documents WHERE name = 'Offering Memorandum.pdf'`)).id;
  await v.goto(`${base}/r/${token}/doc/${doc}`);
  await v.waitForSelector('canvas.page', { timeout: 20000 });
  await v.waitForTimeout(1200);
  await shot(v, '09-buyer-watermarked-viewer.png', false);

  // Brian: room detail after NDA, activity, acceptance record.
  await a.goto(roomUrl);
  await shot(a, '10-admin-room-after-nda.png');
  await a.goto(`${base}/admin/activity`);
  await shot(a, '11-admin-activity-log.png');
  const acc = (await ctx.db.get('SELECT id FROM nda_acceptances ORDER BY id DESC LIMIT 1')).id;
  await a.goto(`${base}/admin/acceptances/${acc}`);
  await shot(a, '12-admin-nda-record.png', false);
  // Save the signed NDA PDF too.
  const pdfRes = await a.request.get(`${base}/admin/acceptances/${acc}/pdf`);
  fs.writeFileSync(path.join(OUT, '13-signed-nda-sample.pdf'), await pdfRes.body());
  console.log('saved 13-signed-nda-sample.pdf');

  // Revoke.
  a.on('dialog', (d) => d.accept());
  await a.goto(roomUrl);
  await a.click('button:has-text("Revoke access")');
  await shot(a, '14-admin-after-revoke.png');
  await b.reload();
  await shot(b, '15-buyer-phone-after-revoke.png', false);
} finally {
  await browser.close();
  server.close();
}
process.exit(0);
