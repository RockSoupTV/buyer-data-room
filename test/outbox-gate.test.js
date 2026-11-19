// The test outbox shows sign-in codes, so on a public demo it must be locked.
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setup } from './helpers.js';
import { loadConfig } from '../src/config.js';

const PW = 'correct-horse-battery-staple-42';
const basic = (p) => 'Basic ' + Buffer.from(`any:${p}`).toString('base64');

test('OUTBOX_PASSWORD gates /dev/outbox', async () => {
  const { app } = await setup({ OUTBOX_PASSWORD: PW });
  assert.equal((await request(app).get('/dev/outbox')).status, 401);
  assert.equal((await request(app).get('/dev/outbox').set('Authorization', basic('wrong'))).status, 401);
  const ok = await request(app).get('/dev/outbox').set('Authorization', basic(PW));
  assert.equal(ok.status, 200);
  assert.match(ok.text, /Test outbox/);
});

test('production demo mode: outbox needs a password, and is gated', async () => {
  const base = { NODE_ENV: 'production', DEMO_MODE: '1', SESSION_SECRET: 'x'.repeat(40), BASE_URL: 'https://demo.example.com' };
  assert.throws(() => loadConfig(base), /OUTBOX_PASSWORD/);
  assert.throws(() => loadConfig({ ...base, DEMO_MODE: '' }), /MAIL=resend/);
  const { app } = await setup({ ...base, OUTBOX_PASSWORD: PW });
  assert.equal((await request(app).get('/dev/outbox')).status, 401);
  assert.equal((await request(app).get('/dev/outbox').set('Authorization', basic(PW))).status, 200);
});

test('local dev without a password keeps the outbox open', async () => {
  const { app } = await setup({});
  // sanity: dev (non-production, no password) is open for local testing
  assert.equal((await request(app).get('/dev/outbox')).status, 200);
});
