// No-login sales link: project picker -> checklist from the Drive manifest -> saved request.
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { setup, actor } from './helpers.js';
import { loadManifest, roomNameFor, keyOf, alfredPrompt } from '../src/sales.js';

const TOKEN = 'test-sales-link-token-0123456789abcdef';
const PW = 'admin-password-for-tests-123456';
const basic = (p) => 'Basic ' + Buffer.from(`brian:${p}`).toString('base64');
const M = loadManifest();
const sec = (slug) => M.sections.find((s) => s.slug === slug);
const folder = (s, name) => {
  const walk = (node) => {
    for (const f of node.folders) {
      if (f.name === name) return f;
      const hit = walk(f);
      if (hit) return hit;
    }
    return null;
  };
  return walk(sec(s).tree);
};

test('company name -> "<Company> DataRoom"', () => {
  assert.deepEqual(roomNameFor('  Microsoft  '), { company: 'Microsoft', roomName: 'Microsoft DataRoom' });
  assert.equal(roomNameFor('Acme   Data Room').roomName, 'Acme DataRoom');
  assert.equal(roomNameFor('Big <b>Co</b>').company, 'Big b Co /b');
  assert.match(roomNameFor('   ').error, /company/);
  assert.match(roomNameFor('x'.repeat(81)).error, /80/);
});

test('Alfred prompt: unnamed rep, no note, empty sections say none', () => {
  const r = { id: 7, company: 'Acme', project_name: 'Domes', created_at: '2026-11-19T21:05:00.000Z', rep_name: '', note: '' };
  const p = alfredPrompt(r, [{ type: 'file', sectionName: 'Domes Data Room', path: '', name: 'a.pdf', id: 'abc123abc123' }]).split('\n');
  assert.equal(p[3], 'Request #7, submitted Nov 19, 2026, 4:05 PM ET by unnamed rep');
  assert.equal(p[6], '- none');
  assert.equal(p[8], '- Domes Data Room / a.pdf (Drive id abc123abc123)');
  assert.equal(p[9], 'Rep note: none');
});

test('Wingate Alfred prompt: South 20 only vs General view folder', () => {
  const r = { id: 12, company: 'Acme', project_slug: 'wingate', project_name: 'Wingate', created_at: '2026-11-25T22:30:00.000Z', rep_name: 'Sam Rep', note: '' };
  const s20 = folder('wingate', 'Wingate Data Room – South 20 Acres');
  const p20 = alfredPrompt(r, [{
    section: 'wingate', sectionName: 'Wingate DATA Room', type: 'folder',
    id: s20.id, name: s20.name, path: s20.path, fileCount: s20.fileTotal,
  }]);
  assert.match(p20, /- Wingate Data Room – South 20 Acres$/m);
  assert.match(p20, new RegExp(`Drive id ${s20.id}, ${s20.fileTotal} files`));
  assert.doesNotMatch(p20, /General|North 40/);

  const gen = folder('wingate', 'Wingate Data Room – General');
  const pGen = alfredPrompt(r, [{
    section: 'wingate', sectionName: 'Wingate DATA Room', type: 'folder',
    id: gen.id, name: gen.name, path: gen.path, fileCount: gen.fileTotal,
  }]);
  assert.match(pGen, /- Wingate Data Room – General$/m);
  assert.match(pGen, new RegExp(`Drive id ${gen.id}, ${gen.fileTotal} files`));
  assert.match(pGen, /Skip "PENDING - City-signed Second Amendment \(awaiting City Clerk\)"/);
  assert.doesNotMatch(pGen, /fdot fiber optic map\.pdf/);
});

test('manifest: 3 projects (none featured) + extras, every item has a Drive id, Wingate has 3 views', () => {
  assert.deepEqual(M.projects.map((p) => p.name), ['The Hill', 'Wingate', 'Domes']);
  assert.ok(!sec('wingate').featured);
  assert.deepEqual(sec('wingate').tree.folders.map((f) => f.name), [
    'Wingate Data Room – General',
    'Wingate Data Room – South 20 Acres',
    'Wingate Data Room – North 40 Acres',
  ]);
  assert.ok(M.extras.length >= 1);
  for (const s of M.sections) for (const [, it] of s.index) assert.match(it.node.id, /^[A-Za-z0-9_-]{10,}$/);
});

test('secret link is off without SALES_LINK_TOKEN, but the public root works', async () => {
  const { app } = await setup();
  assert.equal((await request(app).get(`/s/${TOKEN}`)).status, 404);
  const home = await request(app).get('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /name="client"/);
});

test('public flow at / with no login, token or password prompt', async (t) => {
  const { app, ctx } = await setup({ NODE_ENV: 'production', DEMO_MODE: '1', SESSION_SECRET: 's'.repeat(40), BASE_URL: 'http://localhost:3999',
    OUTBOX_PASSWORD: PW, TRUST_PROXY: '0' });
  const rep = actor(app);
  let doneUrl, id;
  const noBasic = (r) => assert.ok(!r.headers['www-authenticate'], 'no HTTP Basic prompt');

  await t.test('/ and /start open the client-name screen first (empty box + static "data room" label)', async () => {
    const r = await rep.get('/');
    assert.equal(r.status, 200); noBasic(r);
    assert.match(r.text, /<form method="get" action="\/dataroom"[^>]*id="client-step"/);
    assert.match(r.text, /<input id="client" name="client" required[^>]* value=""[^>]*><span class="dr-label">data room<\/span>/);
    assert.doesNotMatch(r.text, /placeholder=/, 'no prefill');
    assert.match(r.text, /<h1>Welcome\. Let(&#39;|')s set up a data room\.<\/h1>/);
    assert.match(r.text, /<label for="client">Client(&#39;|')s name<\/label>/);
    assert.doesNotMatch(r.text, /name="project"/, 'project picker comes after the client name');
    assert.equal((await rep.get('/dataroom')).headers.location, '/', 'picker without a client goes back to step 1');
    assert.equal((await rep.get('/dataroom/wingate')).headers.location, '/', 'checklist without a client goes back to step 1');
    const bad = await rep.get('/dataroom?client=x');
    assert.equal(bad.status, 400); assert.match(bad.text, /too short/);
    const s = await rep.get('/start');
    assert.equal(s.status, 302);
    assert.equal(s.headers.location, '/');
  });

  await t.test('picker -> checklist -> submit -> confirmation with prompt', async () => {
    const pick = await rep.get('/dataroom?client=Contoso');
    assert.equal(pick.status, 200); noBasic(pick);
    assert.match(pick.text, /value="wingate" required/);
    assert.doesNotMatch(pick.text, /Example|checked/);
    assert.match(pick.text, /<input type="hidden" name="client" value="Contoso">/);
    assert.match(pick.text, /href="\/">&larr; Change client/);
    const go = await rep.get('/dataroom?client=Contoso&project=wingate');
    assert.equal(go.headers.location, '/dataroom/wingate?client=Contoso');
    const b = await rep.get(go.headers.location);
    assert.equal(b.status, 200); noBasic(b);
    assert.match(b.text, /action="\/dataroom\/wingate"/);
    assert.match(b.text, /name="company" required[^>]* value="Contoso"/, 'client carried through, prefilled');
    assert.match(b.text, /<b data-roomname>Contoso DataRoom<\/b>/);
    assert.match(b.text, /Wingate Data Room – General/);
    assert.match(b.text, /Wingate Data Room – South 20 Acres/);
    assert.match(b.text, /Wingate Data Room – North 40 Acres/);
    const gen = folder('wingate', 'Wingate Data Room – General');
    const fiber = folder('wingate', 'Fiber Optics');
    const r = await rep.post('/dataroom/wingate', { company: 'Contoso', item: [gen.key, fiber.files[0].key] });
    assert.equal(r.status, 303); noBasic(r);
    doneUrl = r.headers.location;
    assert.match(doneUrl, /^\/done\/\d+\?k=[A-Za-z0-9_-]{22}$/);
    id = Number(doneUrl.match(/done\/(\d+)/)[1]);
    const d = await rep.get(doneUrl);
    assert.equal(d.status, 200); noBasic(d);
    assert.match(d.text, /<h1>Contoso data room<\/h1>/);
    assert.match(d.text, /Message sent to Brian\. Please text or call him to make sure he&#39;s on it\.|Message sent to Brian\. Please text or call him to make sure he's on it\./);
    assert.doesNotMatch(d.text, /data-copy|Alfred|<textarea|Copy/, 'rep never sees or copies the prompt');
    assert.doesNotMatch(d.text, /\/delete/, 'no delete on the public page');
  });

  await t.test('confirmation pages are not enumerable', async () => {
    assert.equal((await rep.get(`/done/${id}`)).status, 404);
    assert.equal((await rep.get(`/done/${id}?k=${'A'.repeat(22)}`)).status, 404);
    assert.equal((await rep.get(`/done/${id + 1}?k=${doneUrl.split('k=')[1]}`)).status, 404);
  });

  await t.test('admin pages stay locked; delete stays admin-only', async () => {
    for (const u of ['/admin/requests', '/admin/requests.json', '/dev/outbox']) assert.equal((await request(app).get(u)).status, 401, u);
    assert.equal((await request(app).get('/admin/brians-jobs')).status, 200, 'Brian\'s Jobs is open without password');
    assert.equal((await request(app).get('/admin/prompts')).status, 200, '/admin/prompts alias is open without password');
    const row = await ctx.db.get('SELECT prompt_deleted_at FROM sales_requests WHERE id = ?', id);
    assert.equal(row.prompt_deleted_at, null);
  });

  await t.test('per-IP rate limit on submit', async () => {
    const env = folder('wingate', 'Environmental Reports');
    let last;
    for (let i = 0; i < 10; i++) last = await rep.post('/dataroom/wingate', { company: `Rate ${i}`, item: [env.key] });
    assert.equal(last.status, 429, '10 per 10 minutes (1 already used above)');
  });

  await t.test('team sign-in pages still work', async () => {
    assert.equal((await rep.get('/staff/login')).status, 200);
    const a = await rep.get('/app');
    assert.equal(a.status, 302);
    assert.equal(a.headers.location, '/staff/login');
  });
});

test('sales link flow', async (t) => {
  const { app, ctx } = await setup({ SALES_LINK_TOKEN: TOKEN, OUTBOX_PASSWORD: PW });
  const rep = actor(app);
  const base = `/s/${TOKEN}`;

  await t.test('wrong token is a plain 404', async () => {
    assert.equal((await rep.get('/s/not-the-right-token-at-all-xxxxxxxx')).status, 404);
  });

  await t.test('secret link opens the client-name screen first', async () => {
    const r = await rep.get(base);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes(`action="${base}/dataroom"`));
    assert.match(r.text, /name="client"[^>]* value=""[^>]*><span class="dr-label">data room<\/span>/);
    assert.equal(r.headers['cache-control'], 'no-store');
  });

  await t.test('client name -> project picker (The Hill, Wingate, Domes)', async () => {
    const r = await rep.get(`${base}/dataroom?client=Microsoft`);
    for (const n of ['The Hill', 'Wingate', 'Domes']) assert.ok(r.text.includes(n), n);
    assert.match(r.text, /value="wingate" required/);
    assert.doesNotMatch(r.text, /Example|checked/);
    const go = await rep.get(`${base}/dataroom?client=Microsoft&project=wingate`);
    assert.equal(go.status, 302);
    assert.equal(go.headers.location, `${base}/dataroom/wingate?client=Microsoft`);
  });

  await t.test('checklist shows Wingate views, real Drive names, extras below, no Drive links', async () => {
    const r = await rep.get(`${base}/dataroom/wingate?client=Microsoft`);
    assert.equal(r.status, 200);
    assert.match(r.text, /name="company"[^>]* value="Microsoft"/);
    assert.ok(r.text.includes('Wingate Data Room – General'));
    assert.ok(r.text.includes('Wingate Data Room – South 20 Acres'));
    assert.ok(r.text.includes('Wingate Data Room – North 40 Acres'));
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
    const loose = folder('wingate', 'Wingate Data Room – South 20 Acres').files.find((f) => f.name === 'Project Greenlit Incentives Overview.pdf');
    const fiber = folder('wingate', 'Fiber Optics').files[0];
    const logo = sec('hill-logo').tree; // whole extra section
    const r = await rep.post(`${base}/dataroom/wingate`, {
      company: '  Microsoft ', rep_name: 'Sam Rep', note: 'Met at the expo',
      item: [env.key, childOfEnv.key, loose.key, fiber.key, logo.key, 'bogus~f~x'],
    });
    assert.equal(r.status, 303);
    id = Number(r.headers.location.match(/done\/(\d+)/)[1]);
    const done = await rep.get(r.headers.location);
    assert.match(done.text, /<h1>Microsoft data room<\/h1>/);
    assert.match(done.text, /Message sent to Brian\. Please text or call him to make sure he(&#39;|')s on it\./);
    assert.doesNotMatch(done.text, /data-copy|Alfred|<textarea|Do not share/, 'no prompt on the rep page');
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
    assert.doesNotMatch(page.text, /data-copy="sum-/);
    assert.match(page.text, /drive\.google\.com/);
    const j = await request(app).get('/admin/requests.json').set('Authorization', basic(PW));
    assert.equal(j.status, 200);
    assert.equal(j.body.count, 1);
    assert.equal(j.body.requests[0].roomName, 'Microsoft DataRoom');
    assert.match(j.body.requests[0].summary, /\[Folder\] Wingate DATA Room \/ Wingate Data Room – General\/Environmental Reports/);
    const prompt = j.body.requests[0].alfredPrompt;
    const lines = prompt.split('\n');
    assert.equal(lines[0], 'Alfred, build a client data room.');
    assert.equal(lines[1], 'Client: Microsoft data room');
    assert.equal(lines[2], 'Project: Wingate');
    assert.match(lines[3], /^Request #\d+, submitted [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M ET by Sam Rep$/);
    assert.equal(lines[4], 'Create a new folder named "Microsoft data room" in brian@rocksoup.tv Drive.');
    assert.ok(lines.includes('- Wingate Data Room – General'));
    assert.ok(lines.includes('- Wingate Data Room – South 20 Acres'));
    assert.ok(!lines.includes('- Wingate Data Room – North 40 Acres'));
    const env = folder('wingate', 'Environmental Reports');
    assert.ok(lines.includes(`- Wingate Data Room – General/Environmental Reports (Drive id ${env.id}, ${env.fileTotal} files)`));
    assert.ok(lines.includes(`- The hill logo / (entire folder) (Drive id ${sec('hill-logo').tree.id}, 2 files)`));
    assert.ok(lines.includes(`- Wingate Data Room – General/Fiber Optics / ${folder('wingate', 'Fiber Optics').files[0].name} (Drive id ${folder('wingate', 'Fiber Optics').files[0].id})`));
    assert.ok(lines.includes(`- Wingate Data Room – South 20 Acres / Project Greenlit Incentives Overview.pdf (Drive id ${folder('wingate', 'Wingate Data Room – South 20 Acres').files.find((f) => f.name.startsWith('Project Greenlit')).id})`));
    assert.ok(!prompt.includes(env.files[0].id), 'file inside a ticked folder is folded away');
    assert.equal(lines.at(-2), 'Rep note: Met at the expo');
    assert.equal(lines.at(-1), 'Do not share it with the client until I approve the share link.');
    assert.doesNotMatch(prompt, /\*\*|`|^#|^\s*[*]\s/m, 'plain text, no markdown');
    assert.doesNotMatch(page.text, /Prompt for Alfred|data-copy="prompt-|<textarea|class="tabs"/);
    // Brian's Jobs (/admin/brians-jobs, alias /admin/prompts): open without password, single tab, tap to reveal prompt + Copy + Delete.
    assert.equal((await request(app).get('/admin/jobs')).status, 302, '/admin/jobs is still the demo staff page (sign-in redirect)');
    const admin = actor(app);
    const old = await admin.agent.get('/admin/prompts');
    assert.equal(old.status, 200);
    assert.match(old.text, /Brian(&#39;|')s Jobs/);
    const ap = await admin.agent.get('/admin/brians-jobs');
    assert.equal(ap.status, 200);
    assert.match(ap.text, /<h1>Brian(&#39;|')s Jobs<\/h1>/);
    assert.doesNotMatch(ap.text, /class="tabs"|Prompt for Data Room/);
    assert.match(ap.text, new RegExp(`<details class="card job" id="p-${id}">\\s*<summary><b class="job-name">Microsoft data room</b> <span class="muted small">from Sam Rep · Wingate`));
    assert.match(ap.text, new RegExp(`data-copy="prompt-${id}"`));
    assert.ok(ap.text.indexOf(`</summary>`) < ap.text.indexOf(`data-copy="prompt-${id}"`), 'prompt sits inside the expandable job');
    assert.match(ap.text, new RegExp(`action="/admin/prompts/${id}/delete"[^>]*data-confirm=`));
    const csrf = ap.text.match(/name="_csrf" value="([^"]+)"/)[1];
    const noCsrf = await admin.agent.post(`/admin/prompts/${id}/delete`).type('form').send({});
    assert.equal(noCsrf.status, 403, 'delete needs the CSRF token');
    const del = await admin.agent.post(`/admin/prompts/${id}/delete`).type('form').send({ _csrf: csrf });
    assert.equal(del.status, 303);
    const after = await admin.agent.get(del.headers.location);
    assert.doesNotMatch(after.text, new RegExp(`id="p-${id}"`));
    assert.match(after.text, /deleted/);
    const row = await ctx.db.get('SELECT * FROM sales_requests WHERE id = ?', id);
    assert.ok(row.prompt_deleted_at, 'flag stored; row kept');
    const reqPage = await request(app).get('/admin/requests').set('Authorization', basic(PW));
    assert.match(reqPage.text, /Microsoft DataRoom/);
    assert.doesNotMatch(reqPage.text, /data-copy="prompt-|<textarea/, 'no prompt box on requests page');
    const j2 = await request(app).get('/admin/requests.json').set('Authorization', basic(PW));
    assert.equal(j2.body.count, 1, 'JSON unchanged');
    assert.equal(j2.body.requests[0].alfredPrompt, prompt);
    const since = await request(app).get(`/admin/requests.json?since_id=${id}`).set('Authorization', basic(PW));
    assert.equal(since.body.count, 0);
  });
});
