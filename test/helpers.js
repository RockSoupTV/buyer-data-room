import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import request from 'supertest';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { seed } from '../scripts/seed-demo.js';

export async function setup(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataroom-test-'));
  const config = loadConfig({
    DATA_DIR: path.join(dir, 'data'), LOCAL_STORAGE_ROOT: path.join(dir, 'files'), STORAGE: 'local', MAIL: 'console',
    QUIET_OUTBOX: '1', SESSION_SECRET: 'test-secret-test-secret-test-secret', BASE_URL: 'http://localhost:3999', ...extraEnv,
  });
  let db;
  if (process.env.TEST_DB === 'pg-mem') {
    // Same flow against an in-memory Postgres emulator, to prove the Postgres driver path.
    const { newDb } = await import('pg-mem');
    const { Pool } = newDb().adapters.createPg();
    db = await openDb({ databaseUrl: 'postgres://pg-mem/test', pgPool: Pool });
  }
  const ctx = await createApp(config, { db });
  await seed(config, ctx);
  return { dir, config, ctx, app: ctx.app };
}

export const outbox = (ctx) => ctx.mailer.readOutbox();
export const lastTo = (ctx, to) => outbox(ctx).filter((m) => m.to === to).at(-1);
export const codeIn = (m) => m.text.match(/\b(\d{6})\b/)[1];

// A browser-like actor: keeps cookies, pulls the CSRF token from any page.
export function actor(app) {
  const agent = request.agent(app);
  let csrf = '';
  const grab = (res) => { const m = res.text?.match(/name="_csrf" value="([^"]+)"/); if (m) csrf = m[1]; return res; };
  return {
    agent,
    async get(url) { return grab(await agent.get(url)); },
    async post(url, form = {}) {
      if (!csrf) await this.get('/staff/login');
      return grab(await agent.post(url).type('form').send({ _csrf: csrf, ...form }));
    },
    async raw(url) { return agent.get(url).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }); },
  };
}

export async function staffSignIn(ctx, a, email) {
  await a.get('/staff/login');
  await a.post('/staff/login', { email });
  const code = codeIn(lastTo(ctx, email));
  const res = await a.post('/staff/verify', { email, code });
  if (res.status !== 302) throw new Error(`sign-in failed: ${res.status}`);
}

export function pdfText(buf) {
  const f = path.join(os.tmpdir(), `t-${Date.now()}-${Math.random()}.pdf`);
  fs.writeFileSync(f, buf);
  try { return execFileSync('pdftotext', ['-layout', f, '-']).toString(); } finally { fs.unlinkSync(f); }
}
