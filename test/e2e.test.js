// End-to-end: team code sign-in -> salesperson builds a room -> Brian approves (Drive folder
// created + files copied) -> buyer one-time code -> details -> NDA typed-name signature ->
// watermarked view -> activity log -> CSV -> signed NDA PDF -> revoke (Drive share removed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { setup, actor, staffSignIn, lastTo, codeIn, outbox, pdfText } from './helpers.js';
import { DEMO } from '../scripts/seed-demo.js';

test('full buyer data room flow', async (t) => {
  const { ctx, app } = await setup();
  const { db, storage } = ctx;
  const sales = actor(app), brian = actor(app), buyer = actor(app), stranger = actor(app);
  let room, token, docIds, folderId;

  await t.test('signed-out staff pages redirect to sign-in', async () => {
    const r = await sales.get('/app');
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, '/staff/login');
  });

  await t.test('unknown email gets no code', async () => {
    await stranger.post('/staff/login', { email: 'nobody@example.com' });
    assert.equal(lastTo(ctx, 'nobody@example.com'), undefined);
  });

  await t.test('salesperson signs in with an emailed one-time code', async () => {
    await sales.get('/staff/login');
    await sales.post('/staff/login', { email: DEMO.sales.email });
    const code = codeIn(lastTo(ctx, DEMO.sales.email));
    const bad = await sales.post('/staff/verify', { email: DEMO.sales.email, code: code === '000000' ? '111111' : '000000' });
    assert.equal(bad.status, 400);
    const ok = await sales.post('/staff/verify', { email: DEMO.sales.email, code });
    assert.equal(ok.status, 302);
    const reuse = await stranger.post('/staff/verify', { email: DEMO.sales.email, code });
    assert.equal(reuse.status, 400, 'a code works only once');
    const home = await sales.get('/app');
    assert.match(home.text, /My rooms/);
  });

  await t.test('salesperson ticks documents and creates a pending room', async () => {
    const page = await sales.get('/app/rooms/new?job=1');
    assert.match(page.text, /Offering Memorandum\.pdf/);
    assert.match(page.text, /not viewable/); // the .docx
    const all = (await db.all('SELECT * FROM documents WHERE job_id = 1 AND viewable = 1 ORDER BY name'));
    assert.equal(all.length, 4);
    docIds = all.filter((d) => ['Offering Memorandum.pdf', 'Rent Roll 2026.pdf'].includes(d.name)).map((d) => d.id);
    const res = await sales.post('/app/rooms', { job_id: 1, buyer_name: DEMO.buyer.name, buyer_email: DEMO.buyer.email, buyer_company: DEMO.buyer.company, doc: docIds.map(String), note: 'Met at the Boca event' });
    assert.equal(res.status, 302);
    room = await db.get('SELECT * FROM rooms ORDER BY id DESC LIMIT 1');
    token = room.token;
    assert.equal(room.status, 'pending');
    assert.ok(lastTo(ctx, DEMO.admin.email).subject.startsWith('Approval needed'));
    assert.equal(lastTo(ctx, DEMO.buyer.email), undefined, 'nothing reaches the buyer before approval');
  });

  await t.test('pending room is invisible to the buyer; salesperson cannot approve', async () => {
    assert.equal((await buyer.get(`/r/${token}`)).status, 404);
    const r = await sales.post(`/admin/rooms/${room.id}/approve`, { buyer_email: DEMO.buyer.email, expires_days: 30, doc: docIds.map(String) });
    assert.equal(r.status, 403);
    assert.equal(await db.get('SELECT COUNT(*) AS n FROM room_drive').then((x) => x.n), 0, 'no Drive folder before approval');
  });

  await t.test('Brian approves: Drive folder built with only the ticked files, invite logged to outbox', async () => {
    await staffSignIn(ctx, brian, DEMO.admin.email);
    const dash = await brian.get('/app');
    assert.match(dash.text, /Waiting for your approval/);
    assert.match(dash.text, /Pat Buyer/);
    const r = await brian.post(`/admin/rooms/${room.id}/approve`, { buyer_email: DEMO.buyer.email, expires_days: 14, doc: docIds.map(String) });
    assert.equal(r.status, 302);
    room = await db.get('SELECT * FROM rooms WHERE id = ?', room.id);
    assert.equal(room.status, 'approved');
    const rd = await db.get('SELECT * FROM room_drive WHERE room_id = ?', room.id);
    folderId = rd.folder_id;
    const files = await storage.listFolder(folderId);
    assert.deepEqual(files.map((f) => f.name).sort(), ['Offering Memorandum.pdf', 'Rent Roll 2026.pdf']);
    assert.ok(files.every((f) => f.copyRequiresWriterPermission));
    const perms = await storage.listPermissions(folderId);
    assert.deepEqual(perms.map((p) => p.role), ['owner'], 'buyer has no Drive access before signing the NDA');
    const invite = lastTo(ctx, DEMO.buyer.email);
    assert.match(invite.subject, /Confidential materials/);
    assert.ok(invite.text.includes(`/r/${token}`));
    assert.ok(!/drive\.google|mock-drive/.test(invite.text), 'invite never contains a Drive link');
  });

  await t.test('buyer: wrong email gets nothing; right email gets a one-time code', async () => {
    const start = await buyer.get(`/r/${token}`);
    assert.match(start.text, /Enter the email address/);
    const before = outbox(ctx).length;
    await buyer.post(`/r/${token}/email`, { email: 'someone.else@example.com' });
    assert.equal(outbox(ctx).length, before);
    await buyer.post(`/r/${token}/email`, { email: DEMO.buyer.email.toUpperCase() });
    const msg = lastTo(ctx, DEMO.buyer.email);
    assert.match(msg.subject, /access code/);
    const wrong = await buyer.post(`/r/${token}/verify`, { email: DEMO.buyer.email, code: '12345x' });
    assert.equal(wrong.status, 400);
    const ok = await buyer.post(`/r/${token}/verify`, { email: DEMO.buyer.email, code: codeIn(msg) });
    assert.equal(ok.status, 302);
  });

  await t.test('buyer cannot see documents before details + NDA', async () => {
    const r = await buyer.get(`/r/${token}`);
    assert.equal(r.headers.location, `/r/${token}/details`);
    const f = await buyer.get(`/r/${token}/doc/${docIds[0]}/file`);
    assert.equal(f.status, 302);
    assert.notEqual(f.headers['content-type'], 'application/pdf');
  });

  await t.test('buyer enters details, reads NDA, signs by typed name', async () => {
    await buyer.get(`/r/${token}/details`);
    const d = await buyer.post(`/r/${token}/details`, { name: DEMO.buyer.name, company: DEMO.buyer.company });
    assert.equal(d.headers.location, `/r/${token}/nda`);
    const nda = await buyer.get(`/r/${token}/nda`);
    assert.match(nda.text, /Demo Holdings LLC, a Florida limited liability company/);
    assert.match(nda.text, /Pat Buyer, individually and on behalf of Example Capital Partners/);
    const noBox = await buyer.post(`/r/${token}/nda`, { typed_name: DEMO.buyer.name });
    assert.equal(noBox.status, 400);
    const badName = await buyer.post(`/r/${token}/nda`, { typed_name: 'P. Buyer', agree: '1' });
    assert.equal(badName.status, 400);
    const ok = await buyer.agent.post(`/r/${token}/nda`).set('User-Agent', 'TestBrowser/1.0').type('form')
      .send({ _csrf: (await buyer.get(`/r/${token}/nda`)).text.match(/name="_csrf" value="([^"]+)"/)[1], typed_name: '  pat   buyer ', agree: '1' });
    assert.equal(ok.status, 302);
    const a = await db.get('SELECT * FROM nda_acceptances WHERE room_id = ?', room.id);
    assert.equal(a.typed_name, 'pat buyer');
    assert.equal(a.email, DEMO.buyer.email);
    assert.equal(a.company, DEMO.buyer.company);
    assert.equal(a.user_agent, 'TestBrowser/1.0');
    assert.ok(a.ip, 'IP stored');
    assert.match(a.nda_label, /DRAFT/);
    assert.equal(a.rendered_sha256.length, 64);
    const perms = await storage.listPermissions(folderId);
    assert.ok(perms.some((p) => p.emailAddress === DEMO.buyer.email && p.role === 'reader'), 'Drive folder shared with the buyer after NDA');
    assert.equal(perms.length, 2, 'only owner + this buyer');
  });

  await t.test('buyer sees only their documents, watermarked with name and email', async () => {
    const r = await buyer.get(`/r/${token}`);
    assert.match(r.text, /Offering Memorandum\.pdf/);
    assert.match(r.text, /Rent Roll 2026\.pdf/);
    assert.doesNotMatch(r.text, /Site Plan|Operating Statement/);
    assert.doesNotMatch(r.text, /drive\.google|mock_/);
    const other = await db.get(`SELECT id FROM documents WHERE name = 'Site Plan.pdf'`);
    assert.equal((await buyer.get(`/r/${token}/doc/${other.id}/file`)).status, 404);
    const viewer = await buyer.get(`/r/${token}/doc/${docIds[0]}`);
    assert.match(viewer.text, /viewer\.js/);
    const f = await buyer.raw(`/r/${token}/doc/${docIds[0]}/file`);
    assert.equal(f.status, 200);
    assert.equal(f.headers['content-type'], 'application/pdf');
    assert.match(f.headers['cache-control'], /no-store/);
    const pdf = await PDFDocument.load(f.body);
    assert.equal(pdf.getPageCount(), 2);
    const text = pdfText(f.body);
    assert.match(text, /Pat Buyer <buyer\.demo@example\.com>/);
    assert.match(text, /CONFIDENTIAL - viewed by Pat Buyer/);
    // Served from the room's own Drive copy, not the job original.
    const copy = await db.get('SELECT * FROM room_files WHERE room_id = ? AND document_id = ?', room.id, docIds[0]);
    assert.match(copy.copy_file_id, /^mock_/);
  });

  await t.test('another buyer session or a stranger cannot open the room', async () => {
    const r = await stranger.get(`/r/${token}/doc/${docIds[0]}/file`);
    assert.equal(r.status, 302);
  });

  await t.test('admin: activity log, CSV export, signed NDA PDF', async () => {
    const act = await brian.get('/admin/activity');
    for (const k of ['room requested', 'room approved', 'drive folder created', 'drive files copied', 'invite sent', 'buyer signed in', 'nda accepted', 'drive shared', 'document viewed', 'access denied']) assert.match(act.text, new RegExp(k));
    const detail = await brian.get(`/app/rooms/${room.id}`);
    assert.match(detail.text, /Accepted by pat buyer/);
    assert.match(detail.text, /Download signed NDA/);
    assert.match(detail.text, /Shared with the buyer/);
    const csv = await brian.raw('/admin/acceptances.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'], /text\/csv/);
    const lines = csv.body.toString().split('\r\n');
    assert.equal(lines.length, 2);
    assert.match(lines[1], /buyer\.demo@example\.com/);
    assert.match(lines[1], /Demo Holdings LLC/);
    const a = await db.get('SELECT id FROM nda_acceptances WHERE room_id = ?', room.id);
    const pdf = await brian.raw(`/admin/acceptances/${a.id}/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.match(pdf.headers['content-disposition'], /attachment; filename="NDA-/);
    const text = pdfText(pdf.body);
    assert.match(text, /SIGNED NON-DISCLOSURE AGREEMENT/);
    assert.match(text, /\/s\/ pat buyer/);
    assert.match(text, /buyer\.demo@example\.com/);
    assert.match(text, /Broward\s+County/);
    assert.equal((await sales.get('/admin/acceptances.csv')).status, 403, 'salespeople cannot export');
  });

  await t.test('revoke is instant: buyer signed out, link dead, Drive share removed', async () => {
    const r = await brian.post(`/admin/rooms/${room.id}/revoke`);
    assert.equal(r.status, 302);
    assert.match(decodeURIComponent(r.headers.location), /Drive share is removed/);
    const f = await buyer.raw(`/r/${token}/doc/${docIds[0]}/file`);
    assert.equal(f.status, 403);
    assert.equal((await buyer.get(`/r/${token}`)).status, 403);
    const perms = await storage.listPermissions(folderId);
    assert.deepEqual(perms.map((p) => p.role), ['owner']);
    const act = await brian.get('/admin/activity');
    assert.match(act.text, /room revoked/);
    assert.match(act.text, /drive unshared/);
  });
});

test('reject, expiry and code lockout', async () => {
  const { ctx, app } = await setup();
  const { db, storage } = ctx;
  const sales = actor(app), brian = actor(app), buyer = actor(app);
  await staffSignIn(ctx, sales, DEMO.sales.email);
  await staffSignIn(ctx, brian, DEMO.admin.email);
  const doc = await db.get(`SELECT id FROM documents WHERE name = 'Site Plan.pdf'`);
  const mk = async (email) => {
    await sales.post('/app/rooms', { job_id: 1, buyer_name: 'Pretend Two', buyer_email: email, buyer_company: 'Example Co', doc: String(doc.id) });
    return db.get('SELECT * FROM rooms ORDER BY id DESC LIMIT 1');
  };
  // Reject: no folder, buyer never hears anything.
  const r1 = await mk('two@example.com');
  await brian.post(`/admin/rooms/${r1.id}/reject`);
  assert.equal((await db.get('SELECT status FROM rooms WHERE id = ?', r1.id)).status, 'rejected');
  assert.equal(await db.get('SELECT * FROM room_drive WHERE room_id = ?', r1.id), undefined);
  assert.equal((await buyer.get(`/r/${r1.token}`)).status, 404);
  assert.equal(lastTo(ctx, 'two@example.com'), undefined);

  // Lockout after 5 wrong codes.
  const r2 = await mk('three@example.com');
  await brian.post(`/admin/rooms/${r2.id}/approve`, { buyer_email: 'three@example.com', expires_days: 1, doc: String(doc.id) });
  await buyer.post(`/r/${r2.token}/email`, { email: 'three@example.com' });
  const good = codeIn(lastTo(ctx, 'three@example.com'));
  const wrong = good === '999999' ? '888888' : '999999';
  for (let i = 0; i < 5; i++) await buyer.post(`/r/${r2.token}/verify`, { email: 'three@example.com', code: wrong });
  const locked = await buyer.post(`/r/${r2.token}/verify`, { email: 'three@example.com', code: good });
  assert.equal(locked.status, 400);
  assert.match(locked.text, /Too many wrong tries/);

  // Expiry: past end date -> access ended, Drive share swept.
  await buyer.post(`/r/${r2.token}/email`, { email: 'three@example.com' });
  await buyer.post(`/r/${r2.token}/verify`, { email: 'three@example.com', code: codeIn(lastTo(ctx, 'three@example.com')) });
  await buyer.post(`/r/${r2.token}/details`, { name: 'Pretend Three', company: 'Example Co' });
  await buyer.post(`/r/${r2.token}/nda`, { typed_name: 'Pretend Three', agree: '1' });
  const rd = await db.get('SELECT * FROM room_drive WHERE room_id = ?', r2.id);
  assert.ok(rd.buyer_permission_id);
  await db.run('UPDATE rooms SET expires_at = ? WHERE id = ?', '2000-01-01T00:00:00.000Z', r2.id);
  assert.equal(await ctx.sweepExpired(), 1);
  assert.equal((await storage.listPermissions(rd.folder_id)).length, 1);
  assert.equal((await buyer.get(`/r/${r2.token}`)).status, 403);
});

test('CSRF: a form post without the token is refused', async () => {
  const { app } = await setup();
  const a = actor(app);
  await a.get('/staff/login');
  const r = await a.agent.post('/staff/login').type('form').send({ email: DEMO.admin.email });
  assert.equal(r.status, 403);
});

test('DRIVE_SHARE_WITH_BUYER=never keeps the folder private to the owner', async () => {
  const { ctx, app } = await setup({ DRIVE_SHARE_WITH_BUYER: 'never' });
  const { db, storage } = ctx;
  const sales = actor(app), brian = actor(app), buyer = actor(app);
  await staffSignIn(ctx, sales, DEMO.sales.email);
  await staffSignIn(ctx, brian, DEMO.admin.email);
  const doc = await db.get(`SELECT id FROM documents WHERE name = 'Site Plan.pdf'`);
  await sales.post('/app/rooms', { job_id: 1, buyer_name: 'Pat Buyer', buyer_email: DEMO.buyer.email, buyer_company: 'X', doc: String(doc.id) });
  const room = await db.get('SELECT * FROM rooms ORDER BY id DESC LIMIT 1');
  await brian.post(`/admin/rooms/${room.id}/approve`, { buyer_email: DEMO.buyer.email, expires_days: 5, doc: String(doc.id) });
  await buyer.post(`/r/${room.token}/email`, { email: DEMO.buyer.email });
  await buyer.post(`/r/${room.token}/verify`, { email: DEMO.buyer.email, code: codeIn(lastTo(ctx, DEMO.buyer.email)) });
  await buyer.post(`/r/${room.token}/details`, { name: 'Pat Buyer', company: 'X' });
  await buyer.post(`/r/${room.token}/nda`, { typed_name: 'Pat Buyer', agree: '1' });
  const rd = await db.get('SELECT * FROM room_drive WHERE room_id = ?', room.id);
  assert.equal((await storage.listPermissions(rd.folder_id)).length, 1);
  const f = await buyer.raw(`/r/${room.token}/doc/${doc.id}/file`);
  assert.equal(f.status, 200, 'viewer still works without a Drive share');
});
