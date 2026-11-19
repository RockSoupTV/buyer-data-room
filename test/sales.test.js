// No-login sales link: project picker -> checklist from the Drive manifest -> saved request.
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setup, actor } from './helpers.js';
import { loadManifest, roomNameFor, keyOf } from '../src/sales.js';

const TOKEN = 'test-sales-link-token-0123456789abcdef';
const PW = 'admin-password-for-tests-123456';
const basic = (p) => 'Basic ' + Buffer.from(`brian:${p}`).toString('base64');
const M = loadManifest();
const sec = (slug) => M.sections.find((s) => s.slug === slug);
const folder = (s, name) => sec(s).tree.folders.find((f) => f.name === name);

test('company name -> "<Company> DataRoom"', () => {
  assert.deepEqual(roomNameFor('  Microsoft  '), { company: 'Microsoft', roomName: 'Microsoft DataRoom' });
  assert.equal(roomNameFor('Acme   Data Room').roomName, 'Acme DataRoom');
  assert.equal(roomNameFor('Big <b>Co</b>').company, 'Big b Co /b');
  assert.match(roomNameFor('   ').error, /company/);
  assert.match(roomNameFor('x'.repeat(81)).error, /80/);
});

test('manifest: 3 projects (Wingate featured) + extras, every item has a Drive id', () => {
  assert.deepEqual(M.projects.map((p) => p.name), ['The Hill', 'Wingate', 'Domes']);
  assert.ok(sec('wingate').featured);
  assert.ok(M.extras.length >= 1);
  for (const s of M.sections) for (const [, it] of s.index) assert.match(it.node.id, /^[A-Za-z0-9_-]{10,}$/);
});

test('sales path is off without SALES_LINK_TOKEN', async () => {
  const { app } = await setup();
  assert.equal((await request(app).get(`/s/${TOKEN}`)).status, 404);
});

test('sales link flow', async (t) => {
  const { app, ctx } = await setup({ SALES_LINK_TOKEN: TOKEN, OUTBOX_PASSWORD: PW });
  const rep = actor(app);
  const base = `/s/${TOKEN}`;

  await t.test('wrong token is a plain 404', async () => {
    assert.equal((await rep.get('/s/not-the-right-token-at-all-xxxxxxxx')).status, 404);
  });

  await t.test('landing offers The Hill, Wingate (example) and Domes, plus DataRoom', async () => {
    const r = await rep.get(base);
    assert.equal(r.status, 200);
    for (const n of ['The Hill', 'Wingate', 'Domes', 'DataRoom']) assert.ok(r.text.includes(n), n);
    assert.match(r.text, /tile featured" href="[^"]+\/dataroom\/wingate"/);
    assert.equal(r.headers['cache-control'], 'no-store');
  });

  await t.test('DataRoom -> project picker with Wingate preselected', async () => {
    const r = await rep.get(`${base}/dataroom`);
    assert.match(r.text, /value="wingate" checked/);
    const go = await rep.get(`${base}/dataroom?project=wingate`);
    assert.equal(go.status, 302);
    assert.equal(go.headers.location, `${base}/dataroom/wingate`);
  });

  await t.test('checklist shows the real Drive names, project open first, extras below, no Drive links', async () => {
    const r = await rep.get(`${base}/dataroom/wingate`);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('Environmental Reports'));
    assert.ok(r.text.includes('Project Greenlit Incentives Overview.pdf'));
    assert.ok(r.text.indexOf('Wingate DATA Room') < r.text.indexOf('Extras'));
    for (const x of M.extras) assert.ok(r.text.includes(x.name), x.name);
    assert.doesNotMatch(r.text, /drive\.google\.com/);
  });

  await t.test('validation: company required, at least one item', async () => {
    const env = folder('wingate', 'Environmental Reports');
    const noCo = await rep.post(`${base}/dataroom/wingate`, { company: '   ', item: [env.key] });
    assert.equal(noCo.status, 400);
    assert.match(noCo.text, /company name/);
    const none = await rep.post(`${base}/dataroom/wingate`, { company: 'Microsoft', item: ['bogus~f~123'] });
    assert.equal(none.status, 400);
    assert.match(none.text, /Tick at least one/);
  });

  let id;
  await t.test('submit: folder + single files + extras -> "Microsoft DataRoom" saved with Drive ids', async () => {
    const env = folder('wingate', 'Environmental Reports');
    const childOfEnv = env.files[0];
    const loose = sec('wingate').tree.files.find((f) => f.name === 'Project Greenlit Incentives Overview.pdf');
    const fiber = folder('wingate', 'Fiber Optics').files[0];
    const logo = sec('hill-logo').tree; // whole extra section
    const r = await rep.post(`${base}/dataroom/wingate`, {
      company: '  Microsoft ', rep_name: 'Sam Rep', note: 'Met at the expo',
      item: [env.key, childOfEnv.key, loose.key, fiber.key, logo.key, 'bogus~f~x'],
    });
    assert.equal(r.status, 303);
    id = Number(r.headers.location.split('/').pop());
    const done = await rep.get(r.headers.location);
    assert.match(done.text, /Microsoft DataRoom/);
    assert.match(done.text, /Brian has it/);
    const row = await ctx.db.get('SELECT * FROM sales_requests WHERE id = ?', id);
    assert.equal(row.room_name, 'Microsoft DataRoom');
    assert.equal(row.company, 'Microsoft');
    assert.equal(row.project_slug, 'wingate');
    assert.equal(row.rep_name, 'Sam Rep');
    assert.equal(row.note, 'Met at the expo');
    const items = JSON.parse(row.items_json);
    assert.equal(items.length, 4, 'child of a ticked folder is folded into the folder; bogus key dropped');
    assert.deepEqual(items.map((i) => i.id).sort(), [env.id, loose.id, fiber.id, logo.id].sort());
    assert.equal(row.file_count, env.fileTotal + 2 + logo.fileTotal);
    assert.ok(items.find((i) => i.id === logo.id).wholeSection);
    assert.equal(items.find((i) => i.id === loose.id).section, 'wingate');
  });

  await t.test('/admin/requests and JSON export need the password', async () => {
    assert.equal((await request(app).get('/admin/requests')).status, 401);
    assert.equal((await request(app).get('/admin/requests.json').set('Authorization', basic('wrong'))).status, 401);
    const page = await request(app).get('/admin/requests').set('Authorization', basic(PW));
    assert.equal(page.status, 200);
    assert.match(page.text, /Microsoft DataRoom/);
    assert.match(page.text, /data-copy="sum-/);
    assert.match(page.text, /drive\.google\.com/);
    const j = await request(app).get('/admin/requests.json').set('Authorization', basic(PW));
    assert.equal(j.status, 200);
    assert.equal(j.body.count, 1);
    assert.equal(j.body.requests[0].roomName, 'Microsoft DataRoom');
    assert.match(j.body.requests[0].summary, /\[Folder\] Wingate DATA Room \/ Environmental Reports/);
    const since = await request(app).get(`/admin/requests.json?since_id=${id}`).set('Authorization', basic(PW));
    assert.equal(since.body.count, 0);
  });
});
