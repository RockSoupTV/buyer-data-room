import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, now, addDays } from './db.js';
import { makeStorage, isViewable, NotViewableError } from './storage/index.js';
import { makeMailer, templates } from './mail/index.js';
import { makeSecurity, makeLimiter, parseCookies, cookie, normEmail, validEmail, randomToken } from './security.js';
import { DEFAULT_NDA_BODY, DEFAULT_NDA_LABEL, renderNda, sha256 } from './nda.js';
import { watermark } from './watermark.js';
import { ndaPdf } from './nda-pdf.js';
import * as V from './views.js';
import { mountSales } from './sales.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PDFJS = path.join(ROOT, 'node_modules', 'pdfjs-dist');

const sameName = (a, b) => String(a).trim().replace(/\s+/g, ' ').toLowerCase() === String(b).trim().replace(/\s+/g, ' ').toLowerCase();
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const asArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

// Accepts a raw Drive folder id or a pasted Drive folder link.
export function parseFolderId(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/folders\/([A-Za-z0-9_-]+)/) || s.match(/[?&]id=([A-Za-z0-9_-]+)/);
  return m ? m[1] : s;
}

export async function createApp(config, { storage, mailer, db } = {}) {
  db = db || await openDb({ dataDir: config.dataDir, databaseUrl: config.databaseUrl });
  storage = storage || await makeStorage(config);
  mailer = mailer || makeMailer(config);
  const sec = makeSecurity(db, config);
  const allow = makeLimiter();

  // ---------- bootstrap ----------
  if (!await db.get('SELECT id FROM nda_versions LIMIT 1')) {
    await db.run('INSERT INTO nda_versions (label, body, sha256, created_at, created_by) VALUES (?,?,?,?,?)',
      DEFAULT_NDA_LABEL, DEFAULT_NDA_BODY, sha256(DEFAULT_NDA_BODY), now(), 'system');
  }
  for (const email of config.adminEmails) {
    if (!await db.get('SELECT id FROM staff WHERE email = ?', email)) {
      await db.run(`INSERT INTO staff (email, name, role, created_at) VALUES (?, '', 'admin', ?)`, email, now());
    }
  }

  async function log(kind, { req, actorType = 'system', actor = '', roomId = null, jobId = null, docId = null, detail = '' } = {}) {
    await db.run(`INSERT INTO events (at, kind, actor_type, actor, room_id, job_id, document_id, ip, user_agent, detail) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      now(), kind, actorType, actor, roomId, jobId, docId, req?.ip || null, req ? clean(req.get('user-agent'), 300) : null, clean(detail, 500));
  }

  // ---------- indexing ----------
  async function reindexJob(job) {
    try {
      const files = await storage.listTree(job.folder_id);
      const stamp = now();
      await db.tx(async (t) => {
        await t.run('UPDATE documents SET present = 0 WHERE job_id = ?', job.id);
        for (const f of files) {
          await t.run(`INSERT INTO documents (job_id, file_id, name, path, mime_type, size, modified_time, viewable, present, updated_at)
            VALUES (?,?,?,?,?,?,?,?,1,?)
            ON CONFLICT(job_id, file_id) DO UPDATE SET name=excluded.name, path=excluded.path, mime_type=excluded.mime_type,
              size=excluded.size, modified_time=excluded.modified_time, viewable=excluded.viewable, present=1, updated_at=excluded.updated_at`,
          job.id, f.fileId, clean(f.name, 300), clean(f.path, 500), f.mimeType, f.size ?? null, f.modifiedTime ?? null, isViewable(f.mimeType) ? 1 : 0, stamp);
        }
        await t.run('UPDATE jobs SET last_indexed_at = ?, index_error = NULL WHERE id = ?', stamp, job.id);
      });
      return { ok: true, count: files.length };
    } catch (e) {
      await db.run('UPDATE jobs SET index_error = ? WHERE id = ?', clean(e.message, 500), job.id);
      return { ok: false, error: e.message };
    }
  }
  async function reindexAll() {
    for (const job of await db.all('SELECT * FROM jobs WHERE active = 1')) await reindexJob(job);
  }

  // ---------- per-room Drive folder (write access) ----------
  // On approval: create a fresh folder for this one buyer, copy only the ticked documents into
  // it. The buyer gets no Drive access yet. After the buyer signs the NDA, the folder is shared
  // with that buyer's email only (DRIVE_SHARE_WITH_BUYER=after_nda) or never (=never). Revoke and
  // expiry remove the permission. The app always serves the buyer from these copies, watermarked.
  const folderName = (room, job) => clean(`${job.name} - ${room.buyer_company || room.buyer_name} - ${room.buyer_name} (room ${room.id})`, 200);

  async function provisionRoomDrive(room, job, docIds) {
    let rd = await db.get('SELECT * FROM room_drive WHERE room_id = ?', room.id);
    if (!rd) {
      const f = await storage.createFolder({ name: folderName(room, job), parentId: config.googleRoomsParentFolderId || undefined });
      await db.run('INSERT INTO room_drive (room_id, folder_id, folder_url, created_at) VALUES (?,?,?,?)', room.id, f.folderId, f.url || '', now());
      rd = await db.get('SELECT * FROM room_drive WHERE room_id = ?', room.id);
      await log('drive_folder_created', { roomId: room.id, jobId: job.id, detail: f.folderId });
    }
    const have = new Set((await db.all('SELECT document_id FROM room_files WHERE room_id = ?', room.id)).map((r) => r.document_id));
    let copied = 0;
    for (const id of docIds) {
      if (have.has(id)) continue;
      const d = await db.get('SELECT * FROM documents WHERE id = ?', id);
      const c = await storage.copyFile({ fileId: d.file_id, mimeType: d.mime_type, name: d.name, folderId: rd.folder_id });
      await db.run('INSERT INTO room_files (room_id, document_id, copy_file_id, mime_type, created_at) VALUES (?,?,?,?,?)', room.id, id, c.fileId, c.mimeType || d.mime_type, now());
      copied++;
    }
    // Brian may have unticked documents at approval: drop those copies from the room.
    for (const id of have) if (!docIds.includes(id)) await db.run('DELETE FROM room_files WHERE room_id = ? AND document_id = ?', room.id, id);
    if (copied) await log('drive_files_copied', { roomId: room.id, jobId: job.id, detail: `${copied} files copied into ${rd.folder_id}` });
    return rd;
  }

  async function shareRoomDrive(req, room) {
    if (config.driveShareWithBuyer !== 'after_nda') return;
    const rd = await db.get('SELECT * FROM room_drive WHERE room_id = ?', room.id);
    if (!rd || rd.buyer_permission_id) return;
    try {
      const p = await storage.shareWith({ folderId: rd.folder_id, email: room.buyer_email, role: 'reader' });
      await db.run('UPDATE room_drive SET buyer_permission_id = ?, shared_at = ?, unshared_at = NULL WHERE room_id = ?', p.permissionId, now(), room.id);
      await log('drive_shared', { req, roomId: room.id, jobId: room.job_id, detail: `reader access for ${room.buyer_email}` });
    } catch (e) {
      await log('drive_share_failed', { req, roomId: room.id, jobId: room.job_id, detail: e.message });
    }
  }

  async function unshareRoomDrive(req, room, why) {
    const rd = await db.get('SELECT * FROM room_drive WHERE room_id = ?', room.id);
    if (!rd || !rd.buyer_permission_id) return true;
    try {
      await storage.unshare({ folderId: rd.folder_id, permissionId: rd.buyer_permission_id });
      await db.run('UPDATE room_drive SET buyer_permission_id = NULL, unshared_at = ? WHERE room_id = ?', now(), room.id);
      await log('drive_unshared', { req, roomId: room.id, jobId: room.job_id, detail: `${why}: removed ${room.buyer_email}` });
      return true;
    } catch (e) {
      await log('drive_unshare_failed', { req, roomId: room.id, jobId: room.job_id, detail: e.message });
      return false;
    }
  }

  // Rooms past their end date lose Drive access too. Run on a timer and on any buyer visit.
  async function sweepExpired() {
    const rows = await db.all(`SELECT r.* FROM rooms r JOIN room_drive d ON d.room_id = r.id
      WHERE r.status = 'approved' AND r.expires_at < ? AND d.buyer_permission_id IS NOT NULL`, now());
    for (const r of rows) await unshareRoomDrive(null, r, 'expired');
    return rows.length;
  }

  // ---------- app + middleware ----------
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex, nofollow',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (config.secureCookies) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.use('/static/vendor', express.static(path.join(PDFJS, 'build'), { maxAge: '7d', index: false }));
  app.use('/static/vendor/wasm', express.static(path.join(PDFJS, 'wasm'), { maxAge: '7d', index: false }));
  app.use('/static/vendor/standard_fonts', express.static(path.join(PDFJS, 'standard_fonts'), { maxAge: '7d', index: false }));
  app.use('/static/vendor/cmaps', express.static(path.join(PDFJS, 'cmaps'), { maxAge: '7d', index: false }));
  app.use('/static', express.static(path.join(ROOT, 'public'), { maxAge: '1h', index: false }));
  app.get('/healthz', async (req, res) => res.type('text').send('ok'));

  app.use(express.urlencoded({ extended: false, limit: '300kb', parameterLimit: 5000 }));

  // CSRF: double-submit cookie. Every form carries _csrf equal to the dr_csrf cookie.
  app.use((req, res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    let token = req.cookies.dr_csrf;
    if (!token || token.length < 20) {
      token = randomToken(18);
      res.append('Set-Cookie', cookie('dr_csrf', token, { secure: config.secureCookies }));
    }
    req.csrf = token;
    if (req.method === 'POST' && (!req.cookies.dr_csrf || req.body?._csrf !== req.cookies.dr_csrf)) {
      return res.status(403).send(String(V.message({ title: 'Please try again', text: 'This form expired. Go back, reload the page and try again.', csrf: token })));
    }
    next();
  });

  const send = (res, page, status = 200) => res.status(status).type('html').send(String(page));
  const tooMany = (res, csrf) => send(res, V.message({ title: 'Slow down', text: 'Too many tries. Wait 15 minutes and try again.', csrf }), 429);

  // ---------- staff auth ----------
  async function staffFromReq(req) {
    const s = await sec.getSession(req.cookies.dr_staff, 'staff');
    if (!s) return null;
    const user = await db.get('SELECT * FROM staff WHERE id = ? AND active = 1', s.staff_id);
    return user || null;
  }
  const requireStaff = async (req, res, next) => {
    const user = await staffFromReq(req);
    if (!user) return res.redirect('/staff/login');
    req.user = user;
    next();
  };
  const requireAdmin = (req, res, next) => {
    if (req.user?.role !== 'admin') return send(res, V.message({ title: 'Not allowed', text: 'Only an approver can do that.', user: req.user, csrf: req.csrf }), 403);
    next();
  };

  // The site root (/) is the public sales flow (src/sales.js). Team members go to /app or /staff/login.
  app.get('/staff/login', async (req, res) => send(res, V.staffLogin({ csrf: req.csrf })));

  app.post('/staff/login', async (req, res) => {
    const email = normEmail(req.body.email);
    if (!validEmail(email)) return send(res, V.staffLogin({ csrf: req.csrf, note: 'Enter a valid email.' }), 400);
    if (!allow(`staff-send:${req.ip}`, 20, 900000) || !allow(`staff-send:${email}`, 5, 900000)) return tooMany(res, req.csrf);
    const user = await db.get('SELECT * FROM staff WHERE email = ? AND active = 1', email);
    if (user) {
      const code = await sec.issueCode({ purpose: 'staff', email });
      try { await mailer.send({ to: email, ...templates.staffCode(code) }); } catch (e) { await log('email_failed', { req, actor: email, detail: e.message }); }
      await log('staff_code_sent', { req, actorType: 'staff', actor: email });
    } else {
      await log('staff_login_unknown', { req, actorType: 'anon', actor: email });
    }
    send(res, V.staffVerify({ csrf: req.csrf, email }));
  });

  app.post('/staff/verify', async (req, res) => {
    const email = normEmail(req.body.email);
    if (!allow(`staff-verify:${req.ip}`, 30, 900000)) return tooMany(res, req.csrf);
    const user = await db.get('SELECT * FROM staff WHERE email = ? AND active = 1', email);
    const result = user ? await sec.checkCode({ purpose: 'staff', email, code: req.body.code }) : { ok: false, reason: 'wrong' };
    if (!result.ok) {
      await log('staff_code_failed', { req, actorType: 'anon', actor: email, detail: result.reason });
      const error = result.reason === 'locked' ? 'Too many wrong tries. Ask for a new code.' : result.reason === 'expired' ? 'That code expired. Ask for a new one.' : 'That code is not right.';
      return send(res, V.staffVerify({ csrf: req.csrf, email, error }), 400);
    }
    const s = await sec.createSession({ kind: 'staff', staffId: user.id, email, ip: req.ip });
    res.append('Set-Cookie', cookie('dr_staff', s.token, { maxAge: s.maxAge, secure: config.secureCookies }));
    await log('staff_signed_in', { req, actorType: 'staff', actor: email });
    res.redirect('/app');
  });

  app.post('/staff/logout', async (req, res) => {
    await sec.endSession(req.cookies.dr_staff);
    res.append('Set-Cookie', cookie('dr_staff', '', { maxAge: 0, secure: config.secureCookies }));
    res.redirect('/staff/login');
  });

  // ---------- staff: rooms ----------
  const ROOM_LIST_SQL = `SELECT r.*, j.name AS job_name, s.name AS requester_name, s.email AS requester_email,
      COALESCE(dc.doc_count, 0) AS doc_count
    FROM rooms r JOIN jobs j ON j.id = r.job_id LEFT JOIN staff s ON s.id = r.requested_by
    LEFT JOIN (SELECT room_id, COUNT(*) AS doc_count FROM room_documents GROUP BY room_id) dc ON dc.room_id = r.id`;
  const withRequester = (rows) => rows.map((r) => ({ ...r, requester: r.requester_name || r.requester_email }));

  app.get('/app', requireStaff, async (req, res) => {
    const isAdmin = req.user.role === 'admin';
    const rooms = withRequester(isAdmin ? await db.all(`${ROOM_LIST_SQL} ORDER BY r.id DESC LIMIT 300`)
      : await db.all(`${ROOM_LIST_SQL} WHERE r.requested_by = ? ORDER BY r.id DESC LIMIT 300`, req.user.id));
    const pending = isAdmin ? rooms.filter((r) => r.status === 'pending') : [];
    send(res, V.dashboard({ user: req.user, csrf: req.csrf, pending, rooms, flash: req.query.ok ? String(req.query.ok).slice(0, 200) : '' }));
  });

  app.get('/app/rooms/new', requireStaff, async (req, res) => {
    const job = req.query.job ? await db.get('SELECT * FROM jobs WHERE id = ? AND active = 1', Number(req.query.job)) : null;
    if (!job) return send(res, V.pickJob({ user: req.user, csrf: req.csrf, jobs: await db.all('SELECT * FROM jobs WHERE active = 1 ORDER BY name') }));
    const docs = await db.all('SELECT * FROM documents WHERE job_id = ? AND present = 1 ORDER BY path, name', job.id);
    send(res, V.newRoom({ user: req.user, csrf: req.csrf, job, docs }));
  });

  app.post('/app/rooms', requireStaff, async (req, res) => {
    const job = await db.get('SELECT * FROM jobs WHERE id = ? AND active = 1', Number(req.body.job_id));
    if (!job) return res.redirect('/app/rooms/new');
    const form = {
      buyer_name: clean(req.body.buyer_name, 120), buyer_email: normEmail(req.body.buyer_email),
      buyer_company: clean(req.body.buyer_company, 160), note: clean(req.body.note, 1000), doc: asArray(req.body.doc),
    };
    const docs = await db.all('SELECT * FROM documents WHERE job_id = ? AND present = 1 ORDER BY path, name', job.id);
    const allowed = new Set(docs.filter((d) => d.viewable).map((d) => d.id));
    const picked = [...new Set(form.doc.map(Number))].filter((id) => allowed.has(id));
    let error = '';
    if (!form.buyer_name || !form.buyer_company) error = 'Fill in the buyer\'s name and company.';
    else if (!validEmail(form.buyer_email)) error = 'Enter a valid buyer email.';
    else if (!picked.length) error = 'Tick at least one document.';
    if (error) return send(res, V.newRoom({ user: req.user, csrf: req.csrf, job, docs, error, form }), 400);

    const roomId = await db.tx(async (t) => {
      const r = await t.run(`INSERT INTO rooms (job_id, token, buyer_name, buyer_email, buyer_company, status, note, expires_days, requested_by, requested_at)
        VALUES (?,?,?,?,?,'pending',?,?,?,?)`, job.id, randomToken(24), form.buyer_name, form.buyer_email, form.buyer_company, form.note, config.defaultExpiryDays, req.user.id, now());
      const id = Number(r.lastInsertRowid);
      for (const d of picked) await t.run('INSERT INTO room_documents (room_id, document_id) VALUES (?,?)', id, d);
      return id;
    });
    await log('room_requested', { req, actorType: 'staff', actor: req.user.email, roomId, jobId: job.id, detail: `${picked.length} documents` });
    for (const admin of await db.all(`SELECT email FROM staff WHERE role = 'admin' AND active = 1`)) {
      try {
        await mailer.send({ to: admin.email, ...templates.approvalNeeded({ requester: req.user.name || req.user.email, buyerName: form.buyer_name,
          buyerCompany: form.buyer_company, projectName: job.project_name, docCount: picked.length, link: `${config.baseUrl}/app/rooms/${roomId}` }) });
      } catch (e) { await log('email_failed', { req, roomId, detail: e.message }); }
    }
    res.redirect(`/app/rooms/${roomId}?ok=${encodeURIComponent('Sent to Brian for approval.')}`);
  });

  async function loadRoomForStaff(req, res) {
    const room = await db.get(`SELECT r.*, s.name AS req_name, s.email AS req_email, a.name AS ap_name, a.email AS ap_email FROM rooms r
      LEFT JOIN staff s ON s.id = r.requested_by LEFT JOIN staff a ON a.id = r.approved_by WHERE r.id = ?`, Number(req.params.id));
    if (!room || (req.user.role !== 'admin' && room.requested_by !== req.user.id)) {
      send(res, V.message({ title: 'Not found', text: 'That room does not exist or is not yours.', user: req.user, csrf: req.csrf, back: '/app' }), 404);
      return null;
    }
    room.requester = room.req_name || room.req_email;
    room.approver = room.ap_name || room.ap_email;
    return room;
  }

  async function roomEvents(roomId) {
    return await db.all(`SELECT e.*, d.name AS doc_name FROM events e LEFT JOIN documents d ON d.id = e.document_id
      WHERE e.room_id = ? ORDER BY e.id DESC LIMIT 500`, roomId);
  }

  async function renderRoom(req, res, room, extra = {}, status = 200) {
    const job = await db.get('SELECT * FROM jobs WHERE id = ?', room.job_id);
    const roomDocIds = new Set((await db.all('SELECT document_id FROM room_documents WHERE room_id = ?', room.id)).map((r) => r.document_id));
    const docs = await db.all('SELECT * FROM documents WHERE job_id = ? AND (present = 1 OR id IN (SELECT document_id FROM room_documents WHERE room_id = ?)) ORDER BY path, name', job.id, room.id);
    const acceptance = await db.get('SELECT * FROM nda_acceptances WHERE room_id = ? ORDER BY id DESC LIMIT 1', room.id);
    const drive = await db.get('SELECT * FROM room_drive WHERE room_id = ?', room.id);
    const roomFiles = await db.all('SELECT * FROM room_files WHERE room_id = ?', room.id);
    send(res, V.roomDetail({ user: req.user, csrf: req.csrf, room, job, docs, roomDocIds, acceptance, drive, roomFiles, storageKind: storage.kind || config.storage, events: await roomEvents(room.id),
      baseUrl: config.baseUrl, flash: req.query.ok ? String(req.query.ok).slice(0, 200) : '', ...extra }), status);
  }

  app.get('/app/rooms/:id', requireStaff, async (req, res) => {
    const room = await loadRoomForStaff(req, res);
    if (room) await renderRoom(req, res, room);
  });

  async function sendInvite(req, room, job) {
    try {
      await mailer.send({ to: room.buyer_email, ...templates.invite({ buyerName: room.buyer_name, projectName: job.project_name,
        disclosingParty: job.disclosing_party, link: `${config.baseUrl}/r/${room.token}`, expiresAt: room.expires_at }) });
      await db.run('UPDATE rooms SET invite_sent_at = ? WHERE id = ?', now(), room.id);
      await log('invite_sent', { req, actorType: 'staff', actor: req.user.email, roomId: room.id, jobId: job.id, detail: room.buyer_email });
      return null;
    } catch (e) {
      await log('email_failed', { req, actorType: 'staff', actor: req.user.email, roomId: room.id, detail: e.message });
      return `The invite email did not send: ${e.message}. Use "Resend invite" to try again.`;
    }
  }

  app.post('/admin/rooms/:id/approve', requireStaff, requireAdmin, async (req, res) => {
    const room = await loadRoomForStaff(req, res);
    if (!room) return;
    if (room.status !== 'pending') return res.redirect(`/app/rooms/${room.id}`);
    const job = await db.get('SELECT * FROM jobs WHERE id = ?', room.job_id);
    const email = normEmail(req.body.buyer_email);
    const days = Math.min(365, Math.max(1, Number(req.body.expires_days) || config.defaultExpiryDays));
    const allowed = new Set((await db.all('SELECT id FROM documents WHERE job_id = ? AND present = 1 AND viewable = 1', job.id)).map((d) => d.id));
    const picked = [...new Set(asArray(req.body.doc).map(Number))].filter((id) => allowed.has(id));
    let error = '';
    if (!job.disclosing_party) error = 'Set the NDA company on this job first.';
    else if (!validEmail(email)) error = 'Enter a valid buyer email.';
    else if (!picked.length) error = 'Tick at least one document.';
    if (error) return await renderRoom(req, res, room, { error }, 400);

    try {
      await provisionRoomDrive(room, job, picked);
    } catch (e) {
      await log('drive_provision_failed', { req, actorType: 'staff', actor: req.user.email, roomId: room.id, jobId: job.id, detail: e.message });
      return renderRoom(req, res, room, { error: `Could not build the buyer's Drive folder: ${e.message}. Nothing was sent. Try again.` }, 502);
    }
    const approvedAt = now();
    await db.tx(async (t) => {
      await t.run(`UPDATE rooms SET status = 'approved', buyer_email = ?, expires_days = ?, approved_by = ?, approved_at = ?, expires_at = ? WHERE id = ? AND status = 'pending'`,
        email, days, req.user.id, approvedAt, addDays(approvedAt, days), room.id);
      await t.run('DELETE FROM room_documents WHERE room_id = ?', room.id);
      for (const d of picked) await t.run('INSERT INTO room_documents (room_id, document_id) VALUES (?,?)', room.id, d);
    });
    await log('room_approved', { req, actorType: 'staff', actor: req.user.email, roomId: room.id, jobId: job.id, detail: `${picked.length} documents, ${days} days` });
    const updated = await db.get('SELECT * FROM rooms WHERE id = ?', room.id);
    const err = await sendInvite(req, updated, job);
    res.redirect(`/app/rooms/${room.id}?ok=${encodeURIComponent(err || `Approved. Invite sent to ${email}.`)}`);
  });

  app.post('/admin/rooms/:id/reject', requireStaff, requireAdmin, async (req, res) => {
    const room = await loadRoomForStaff(req, res);
    if (!room) return;
    await db.run(`UPDATE rooms SET status = 'rejected', closed_by = ?, closed_at = ? WHERE id = ? AND status = 'pending'`, req.user.id, now(), room.id);
    await log('room_rejected', { req, actorType: 'staff', actor: req.user.email, roomId: room.id, jobId: room.job_id });
    res.redirect(`/app/rooms/${room.id}?ok=Rejected.`);
  });

  app.post('/admin/rooms/:id/revoke', requireStaff, requireAdmin, async (req, res) => {
    const room = await loadRoomForStaff(req, res);
    if (!room) return;
    await db.run(`UPDATE rooms SET status = 'revoked', closed_by = ?, closed_at = ? WHERE id = ? AND status = 'approved'`, req.user.id, now(), room.id);
    await sec.endRoomSessions(room.id);
    const driveOk = await unshareRoomDrive(req, room, 'revoked');
    await log('room_revoked', { req, actorType: 'staff', actor: req.user.email, roomId: room.id, jobId: room.job_id });
    res.redirect(`/app/rooms/${room.id}?ok=${encodeURIComponent(driveOk ? 'Access revoked. The buyer is signed out, can no longer get in, and the Drive share is removed.' : 'Access revoked in the app, but removing the Drive share failed. Check the activity log and remove it in Drive.')}`);
  });

  app.post('/admin/rooms/:id/resend', requireStaff, requireAdmin, async (req, res) => {
    const room = await loadRoomForStaff(req, res);
    if (!room) return;
    if (V.roomState(room) !== 'approved') return res.redirect(`/app/rooms/${room.id}`);
    const err = await sendInvite(req, room, await db.get('SELECT * FROM jobs WHERE id = ?', room.job_id));
    res.redirect(`/app/rooms/${room.id}?ok=${encodeURIComponent(err || 'Invite sent again.')}`);
  });

  // ---------- admin: jobs ----------
  app.get('/admin/jobs', requireStaff, requireAdmin, async (req, res) => {
    const jobs = await db.all(`SELECT j.*, COALESCE(dc.doc_count, 0) AS doc_count FROM jobs j
      LEFT JOIN (SELECT job_id, COUNT(*) AS doc_count FROM documents WHERE present = 1 GROUP BY job_id) dc ON dc.job_id = j.id
      ORDER BY j.active DESC, j.name`);
    send(res, V.jobsList({ user: req.user, csrf: req.csrf, jobs, storage: config.storage }));
  });

  const ndaVersions = async () => await db.all('SELECT id, label, created_at FROM nda_versions ORDER BY id DESC');
  async function jobFromForm(body) {
    return {
      name: clean(body.name, 120), project_name: clean(body.project_name, 200),
      disclosing_party: clean(body.disclosing_party, 200), disclosing_state: clean(body.disclosing_state, 60),
      folder_id: config.storage === 'gdrive' ? parseFolderId(body.folder_id) : clean(body.folder_id, 300),
      nda_version_id: Number(body.nda_version_id) || (await db.get('SELECT MAX(id) AS id FROM nda_versions')).id,
      active: body.active ? 1 : 0,
    };
  }

  app.get('/admin/jobs/new', requireStaff, requireAdmin, async (req, res) => send(res, V.jobForm({ user: req.user, csrf: req.csrf, ndaVersions: await ndaVersions(), storage: config.storage })));

  app.post('/admin/jobs', requireStaff, requireAdmin, async (req, res) => {
    const j = await jobFromForm(req.body);
    if (!j.name || !j.project_name || !j.folder_id) return send(res, V.jobForm({ user: req.user, csrf: req.csrf, job: j, ndaVersions: await ndaVersions(), storage: config.storage, error: 'Name, project and folder are required.' }), 400);
    const r = await db.run(`INSERT INTO jobs (name, project_name, disclosing_party, disclosing_state, folder_id, nda_version_id, active, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      j.name, j.project_name, j.disclosing_party, j.disclosing_state, j.folder_id, j.nda_version_id, j.active, now());
    const job = await db.get('SELECT * FROM jobs WHERE id = ?', Number(r.lastInsertRowid));
    await log('job_created', { req, actorType: 'staff', actor: req.user.email, jobId: job.id, detail: job.name });
    const result = await reindexJob(job);
    res.redirect(`/admin/jobs/${job.id}?ok=${encodeURIComponent(result.ok ? `Job saved. ${result.count} files found.` : 'Job saved, but the folder could not be read yet.')}`);
  });

  app.get('/admin/jobs/:id', requireStaff, requireAdmin, async (req, res) => {
    const job = await db.get('SELECT * FROM jobs WHERE id = ?', Number(req.params.id));
    if (!job) return res.redirect('/admin/jobs');
    const docs = await db.all('SELECT * FROM documents WHERE job_id = ? ORDER BY path, name', job.id);
    send(res, V.jobDetail({ user: req.user, csrf: req.csrf, job, docs, flash: req.query.ok ? String(req.query.ok).slice(0, 200) : '' }));
  });

  app.get('/admin/jobs/:id/edit', requireStaff, requireAdmin, async (req, res) => {
    const job = await db.get('SELECT * FROM jobs WHERE id = ?', Number(req.params.id));
    if (!job) return res.redirect('/admin/jobs');
    send(res, V.jobForm({ user: req.user, csrf: req.csrf, job, ndaVersions: await ndaVersions(), storage: config.storage }));
  });

  app.post('/admin/jobs/:id', requireStaff, requireAdmin, async (req, res) => {
    const job = await db.get('SELECT * FROM jobs WHERE id = ?', Number(req.params.id));
    if (!job) return res.redirect('/admin/jobs');
    const j = await jobFromForm(req.body);
    if (!j.name || !j.project_name || !j.folder_id) return send(res, V.jobForm({ user: req.user, csrf: req.csrf, job: { ...job, ...j }, ndaVersions: await ndaVersions(), storage: config.storage, error: 'Name, project and folder are required.' }), 400);
    await db.run(`UPDATE jobs SET name=?, project_name=?, disclosing_party=?, disclosing_state=?, folder_id=?, nda_version_id=?, active=? WHERE id=?`,
      j.name, j.project_name, j.disclosing_party, j.disclosing_state, j.folder_id, j.nda_version_id, j.active, job.id);
    await log('job_updated', { req, actorType: 'staff', actor: req.user.email, jobId: job.id, detail: `NDA company: ${j.disclosing_party}` });
    if (j.folder_id !== job.folder_id) await reindexJob(await db.get('SELECT * FROM jobs WHERE id = ?', job.id));
    res.redirect(`/admin/jobs/${job.id}?ok=Saved.`);
  });

  app.post('/admin/jobs/:id/reindex', requireStaff, requireAdmin, async (req, res) => {
    const job = await db.get('SELECT * FROM jobs WHERE id = ?', Number(req.params.id));
    if (!job) return res.redirect('/admin/jobs');
    const result = await reindexJob(job);
    await log('job_reindexed', { req, actorType: 'staff', actor: req.user.email, jobId: job.id, detail: result.ok ? `${result.count} files` : result.error });
    res.redirect(`/admin/jobs/${job.id}?ok=${encodeURIComponent(result.ok ? `${result.count} files found.` : 'The folder could not be read.')}`);
  });

  // ---------- admin: team, activity, NDA ----------
  app.get('/admin/staff', requireStaff, requireAdmin, async (req, res) => send(res, V.staffList({ user: req.user, csrf: req.csrf, staff: await db.all('SELECT * FROM staff ORDER BY role, email'), flash: req.query.ok })));

  app.post('/admin/staff', requireStaff, requireAdmin, async (req, res) => {
    const email = normEmail(req.body.email);
    const role = req.body.role === 'admin' ? 'admin' : 'sales';
    if (!validEmail(email)) return send(res, V.staffList({ user: req.user, csrf: req.csrf, staff: await db.all('SELECT * FROM staff ORDER BY role, email'), error: 'Enter a valid email.' }), 400);
    if (await db.get('SELECT id FROM staff WHERE email = ?', email)) {
      await db.run('UPDATE staff SET role = ?, active = 1, name = COALESCE(NULLIF(?, \'\'), name) WHERE email = ?', role, clean(req.body.name, 120), email);
    } else {
      await db.run('INSERT INTO staff (email, name, role, created_at) VALUES (?,?,?,?)', email, clean(req.body.name, 120), role, now());
    }
    await log('staff_added', { req, actorType: 'staff', actor: req.user.email, detail: `${email} as ${role}` });
    res.redirect('/admin/staff?ok=Saved.');
  });

  app.post('/admin/staff/:id/toggle', requireStaff, requireAdmin, async (req, res) => {
    const s = await db.get('SELECT * FROM staff WHERE id = ?', Number(req.params.id));
    if (s && s.id !== req.user.id) {
      await db.run('UPDATE staff SET active = ? WHERE id = ?', s.active ? 0 : 1, s.id);
      if (s.active) await db.run(`DELETE FROM sessions WHERE kind = 'staff' AND staff_id = ?`, s.id);
      log(s.active ? 'staff_turned_off' : 'staff_turned_on', { req, actorType: 'staff', actor: req.user.email, detail: s.email });
    }
    res.redirect('/admin/staff');
  });

  app.get('/admin/activity', requireStaff, requireAdmin, async (req, res) => {
    const events = await db.all(`SELECT e.*, d.name AS doc_name, r.buyer_name FROM events e LEFT JOIN documents d ON d.id = e.document_id
      LEFT JOIN rooms r ON r.id = e.room_id ORDER BY e.id DESC LIMIT 500`);
    send(res, V.activity({ user: req.user, csrf: req.csrf, events }));
  });

  app.get('/admin/acceptances.csv', requireStaff, requireAdmin, async (req, res) => {
    const rows = await db.all('SELECT * FROM nda_acceptances ORDER BY id');
    const cols = ['accepted_at', 'typed_name', 'name', 'email', 'company', 'disclosing_party', 'project_name', 'nda_label', 'ip', 'user_agent', 'rendered_sha256', 'room_id'];
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
      return `"${s.replace(/"/g, '""')}"`;
    };
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="nda-acceptances.csv"')
      .send([cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n'));
  });

  app.get('/admin/acceptances/:id', requireStaff, requireAdmin, async (req, res) => {
    const a = await db.get('SELECT * FROM nda_acceptances WHERE id = ?', Number(req.params.id));
    if (!a) return res.redirect('/admin/activity');
    send(res, V.acceptanceRecord({ user: req.user, csrf: req.csrf, a }));
  });

  app.get('/admin/nda', requireStaff, requireAdmin, async (req, res) => {
    send(res, V.ndaPage({ user: req.user, csrf: req.csrf, versions: await ndaVersions(), current: await db.get('SELECT * FROM nda_versions ORDER BY id DESC LIMIT 1'), flash: req.query.ok }));
  });

  app.post('/admin/nda', requireStaff, requireAdmin, async (req, res) => {
    const label = clean(req.body.label, 120);
    const body = String(req.body.body || '').replace(/\r\n/g, '\n').slice(0, 100000).trim();
    if (!label || body.length < 200) return res.redirect('/admin/nda');
    const r = await db.run('INSERT INTO nda_versions (label, body, sha256, created_at, created_by) VALUES (?,?,?,?,?)', label, body, sha256(body), now(), req.user.email);
    if (req.body.apply_all) await db.run('UPDATE jobs SET nda_version_id = ?', Number(r.lastInsertRowid));
    await log('nda_version_added', { req, actorType: 'staff', actor: req.user.email, detail: label });
    res.redirect('/admin/nda?ok=Saved.');
  });

  app.get('/admin/acceptances/:id/pdf', requireStaff, requireAdmin, async (req, res) => {
    const a = await db.get('SELECT * FROM nda_acceptances WHERE id = ?', Number(req.params.id));
    if (!a) return res.redirect('/admin/activity');
    const pdf = await ndaPdf(a);
    await log('nda_pdf_downloaded', { req, actorType: 'staff', actor: req.user.email, roomId: a.room_id, detail: `record ${a.id}` });
    const fname = `NDA-${a.project_name}-${a.name}-${a.accepted_at.slice(0, 10)}`.replace(/[^A-Za-z0-9._-]+/g, '_');
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${fname}.pdf"`, 'Cache-Control': 'no-store, private' }).send(pdf);
  });

  // Password gate (HTTP Basic, any user name, OUTBOX_PASSWORD) for the test outbox and the sales
  // request list. With no password set it is open, which only happens in local dev.
  const want = config.outboxPassword ? crypto.createHash('sha256').update(config.outboxPassword).digest() : null;
  const gate = (req, res, next) => {
    if (!want) return next();
    const m = /^Basic\s+(.+)$/i.exec(req.get('authorization') || '');
    let pass = '';
    if (m) { const dec = Buffer.from(m[1], 'base64').toString('utf8'); pass = dec.slice(dec.indexOf(':') + 1); }
    const got = crypto.createHash('sha256').update(pass).digest();
    if (m && crypto.timingSafeEqual(got, want)) return next();
    res.set('WWW-Authenticate', 'Basic realm="data room admin", charset="UTF-8"').status(401).type('text').send('Password required');
  };

  // ---------- test mode: local outbox (MAIL=console only) ----------
  // In production it is only mounted in DEMO_MODE and only with a password.
  if (mailer.readOutbox && (!config.production || (config.demoMode && config.outboxPassword))) {
    app.get('/dev/outbox', gate, async (req, res) => send(res, V.outbox({ messages: mailer.readOutbox().reverse(), csrf: req.csrf })));
  }

  // ---------- sales link (/s/<token>) + /admin/requests ----------
  mountSales(app, { db, config, send, log, mailer, allow, gate });

  // ---------- buyer ----------
  const BUYER_COOKIE = 'dr_buyer';
  async function loadBuyerRoom(req, res, next) {
    const room = await db.get('SELECT * FROM rooms WHERE token = ?', String(req.params.token || ''));
    const generic = () => send(res, V.message({ title: 'Link not available', text: 'This link is not active. Contact the person who sent it to you.', csrf: req.csrf }), 404);
    if (!room) return generic();
    const state = V.roomState(room);
    if (state === 'pending' || state === 'rejected') return generic();
    if (state === 'expired') await unshareRoomDrive(req, room, 'expired');
    if (state === 'revoked' || state === 'expired') {
      await log('access_denied', { req, actorType: 'buyer', actor: room.buyer_email, roomId: room.id, detail: `room ${state}` });
      return send(res, V.message({ title: 'Access has ended', text: 'Access to this data room has ended. Contact the person who sent it to you if you still need it.', csrf: req.csrf }), 403);
    }
    req.room = room;
    req.job = await db.get('SELECT * FROM jobs WHERE id = ?', room.job_id);
    const s = await sec.getSession(req.cookies[BUYER_COOKIE], 'buyer');
    req.buyer = s && s.room_id === room.id && s.email === room.buyer_email ? s : null;
    next();
  }
  const needBuyer = (req, res, next) => (req.buyer ? next() : res.redirect(`/r/${req.room.token}`));
  const profileOf = async (roomId) => await db.get('SELECT * FROM buyer_profiles WHERE room_id = ?', roomId);
  const acceptanceOf = async (roomId) => await db.get('SELECT * FROM nda_acceptances WHERE room_id = ? ORDER BY id DESC LIMIT 1', roomId);

  async function ndaFor(room, job, profile) {
    const v = await db.get('SELECT * FROM nda_versions WHERE id = ?', job.nda_version_id) || await db.get('SELECT * FROM nda_versions ORDER BY id DESC LIMIT 1');
    const text = renderNda(v.body, {
      DISCLOSING_PARTY: job.disclosing_party, DISCLOSING_STATE: job.disclosing_state || '[state]', PROJECT_NAME: job.project_name,
      RECIPIENT_NAME: profile.name, RECIPIENT_COMPANY: profile.company, RECIPIENT_EMAIL: profile.email,
    });
    return { version: v, text };
  }

  app.get('/r/:token', loadBuyerRoom, async (req, res) => {
    const { room, job } = req;
    if (!req.buyer) return send(res, V.buyerEmail({ csrf: req.csrf, room, job }));
    const profile = await profileOf(room.id);
    if (!profile) return res.redirect(`/r/${room.token}/details`);
    if (!await acceptanceOf(room.id)) return res.redirect(`/r/${room.token}/nda`);
    const docs = await db.all(`SELECT d.* FROM documents d JOIN room_documents rd ON rd.document_id = d.id
      WHERE rd.room_id = ? AND d.present = 1 AND d.viewable = 1 ORDER BY d.path, d.name`, room.id);
    await log('room_opened', { req, actorType: 'buyer', actor: room.buyer_email, roomId: room.id, jobId: job.id });
    send(res, V.buyerRoom({ csrf: req.csrf, room, job, docs, profile }));
  });

  app.post('/r/:token/email', loadBuyerRoom, async (req, res) => {
    const { room, job } = req;
    const email = normEmail(req.body.email);
    if (!validEmail(email)) return send(res, V.buyerEmail({ csrf: req.csrf, room, job, error: 'Enter a valid email.' }), 400);
    if (!allow(`buyer-send:${req.ip}`, 20, 900000) || !allow(`buyer-send:${room.id}`, 6, 900000)) return tooMany(res, req.csrf);
    if (email === room.buyer_email) {
      const code = await sec.issueCode({ purpose: 'buyer', email, roomId: room.id });
      try {
        await mailer.send({ to: email, ...templates.buyerCode(code, job.project_name) });
        await log('buyer_code_sent', { req, actorType: 'buyer', actor: email, roomId: room.id, jobId: job.id });
      } catch (e) { await log('email_failed', { req, roomId: room.id, detail: e.message }); }
    } else {
      await log('access_denied', { req, actorType: 'anon', actor: email, roomId: room.id, jobId: job.id, detail: 'email does not match this room' });
    }
    send(res, V.buyerVerify({ csrf: req.csrf, room, email }));
  });

  app.post('/r/:token/verify', loadBuyerRoom, async (req, res) => {
    const { room } = req;
    const email = normEmail(req.body.email);
    if (!allow(`buyer-verify:${req.ip}`, 30, 900000)) return tooMany(res, req.csrf);
    const result = email === room.buyer_email ? await sec.checkCode({ purpose: 'buyer', email, roomId: room.id, code: req.body.code }) : { ok: false, reason: 'wrong' };
    if (!result.ok) {
      await log('buyer_code_failed', { req, actorType: 'anon', actor: email, roomId: room.id, detail: result.reason });
      const error = result.reason === 'locked' ? 'Too many wrong tries. Start over to get a new code.' : result.reason === 'expired' ? 'That code expired. Start over to get a new one.' : 'That code is not right.';
      return send(res, V.buyerVerify({ csrf: req.csrf, room, email, error }), 400);
    }
    const s = await sec.createSession({ kind: 'buyer', roomId: room.id, email, ip: req.ip });
    res.append('Set-Cookie', cookie(BUYER_COOKIE, s.token, { maxAge: s.maxAge, secure: config.secureCookies, path: `/r/${room.token}` }));
    await log('buyer_signed_in', { req, actorType: 'buyer', actor: email, roomId: room.id, jobId: room.job_id });
    res.redirect(`/r/${room.token}`);
  });

  app.get('/r/:token/details', loadBuyerRoom, needBuyer, async (req, res) => {
    const p = await profileOf(req.room.id);
    send(res, V.buyerDetails({ csrf: req.csrf, room: req.room, email: req.room.buyer_email,
      form: { name: p?.name ?? req.room.buyer_name, company: p?.company ?? req.room.buyer_company } }));
  });

  app.post('/r/:token/details', loadBuyerRoom, needBuyer, async (req, res) => {
    const { room } = req;
    const form = { name: clean(req.body.name, 120), company: clean(req.body.company, 160) };
    if (!form.name || !form.company) return send(res, V.buyerDetails({ csrf: req.csrf, room, email: room.buyer_email, form, error: 'Fill in your name and company.' }), 400);
    await db.run(`INSERT INTO buyer_profiles (room_id, name, email, company, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(room_id) DO UPDATE SET name=excluded.name, company=excluded.company, updated_at=excluded.updated_at`,
    room.id, form.name, room.buyer_email, form.company, now());
    await log('buyer_details_saved', { req, actorType: 'buyer', actor: room.buyer_email, roomId: room.id, detail: `${form.name}, ${form.company}` });
    res.redirect(`/r/${room.token}/nda`);
  });

  app.get('/r/:token/nda', loadBuyerRoom, needBuyer, async (req, res) => {
    const { room, job } = req;
    const profile = await profileOf(room.id);
    if (!profile) return res.redirect(`/r/${room.token}/details`);
    if (await acceptanceOf(room.id)) return res.redirect(`/r/${room.token}`);
    const { version, text } = await ndaFor(room, job, profile);
    await log('nda_viewed', { req, actorType: 'buyer', actor: room.buyer_email, roomId: room.id, detail: version.label });
    send(res, V.buyerNda({ csrf: req.csrf, room, text, label: version.label, name: profile.name }));
  });

  app.post('/r/:token/nda', loadBuyerRoom, needBuyer, async (req, res) => {
    const { room, job } = req;
    const profile = await profileOf(room.id);
    if (!profile) return res.redirect(`/r/${room.token}/details`);
    if (await acceptanceOf(room.id)) return res.redirect(`/r/${room.token}`);
    const { version, text } = await ndaFor(room, job, profile);
    const typed = clean(req.body.typed_name, 120).replace(/\s+/g, ' ');
    let error = '';
    if (!req.body.agree) error = 'Tick the box to agree.';
    else if (!sameName(typed, profile.name)) error = `Type your full name exactly as entered: ${profile.name}`;
    if (error) return send(res, V.buyerNda({ csrf: req.csrf, room, text, label: version.label, name: profile.name, error }), 400);
    const r = await db.run(`INSERT INTO nda_acceptances (room_id, nda_version_id, nda_label, nda_sha256, rendered_text, rendered_sha256, typed_name, name, email, company,
        disclosing_party, project_name, ip, user_agent, accepted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    room.id, version.id, version.label, version.sha256, text, sha256(text), typed, profile.name, room.buyer_email, profile.company,
    job.disclosing_party, job.project_name, req.ip || '', clean(req.get('user-agent'), 300), now());
    await log('nda_accepted', { req, actorType: 'buyer', actor: room.buyer_email, roomId: room.id, jobId: job.id, detail: `record ${r.lastInsertRowid}, ${version.label}` });
    await shareRoomDrive(req, room);
    res.redirect(`/r/${room.token}`);
  });

  async function roomDoc(req, res) {
    const doc = await db.get(`SELECT d.* FROM documents d JOIN room_documents rd ON rd.document_id = d.id
      WHERE rd.room_id = ? AND d.id = ? AND d.present = 1 AND d.viewable = 1`, req.room.id, Number(req.params.docId));
    if (!doc) { send(res, V.message({ title: 'Not found', text: 'That document is not in this room.', csrf: req.csrf, back: `/r/${req.room.token}` }), 404); return null; }
    if (!await profileOf(req.room.id) || !await acceptanceOf(req.room.id)) { res.redirect(`/r/${req.room.token}`); return null; }
    return doc;
  }

  app.get('/r/:token/doc/:docId', loadBuyerRoom, needBuyer, async (req, res) => {
    const doc = await roomDoc(req, res);
    if (doc) send(res, V.buyerViewer({ room: req.room, doc }));
  });

  app.get('/r/:token/doc/:docId/file', loadBuyerRoom, needBuyer, async (req, res) => {
    const doc = await roomDoc(req, res);
    if (!doc) return;
    if (!allow(`buyer-file:${req.room.id}`, 300, 3600000)) return res.status(429).send('Too many requests');
    const profile = await profileOf(req.room.id);
    try {
      const copy = await db.get('SELECT * FROM room_files WHERE room_id = ? AND document_id = ?', req.room.id, doc.id);
      const source = await storage.getSource(copy ? { file_id: copy.copy_file_id, mime_type: copy.mime_type } : doc);
      const when = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }) + ' ET';
      const pdf = await watermark(source, { name: profile.name, email: req.room.buyer_email, company: profile.company, when });
      await log('document_viewed', { req, actorType: 'buyer', actor: req.room.buyer_email, roomId: req.room.id, jobId: req.room.job_id, docId: doc.id });
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="confidential.pdf"', 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
      res.send(pdf);
    } catch (e) {
      await log('document_error', { req, actorType: 'buyer', actor: req.room.buyer_email, roomId: req.room.id, docId: doc.id, detail: e.message });
      res.status(e instanceof NotViewableError ? 415 : 502).type('text').send('This document could not be opened right now.');
    }
  });

  app.post('/r/:token/logout', loadBuyerRoom, async (req, res) => {
    await sec.endSession(req.cookies[BUYER_COOKIE]);
    res.append('Set-Cookie', cookie(BUYER_COOKIE, '', { maxAge: 0, secure: config.secureCookies, path: `/r/${req.room.token}` }));
    res.redirect(`/r/${req.room.token}`);
  });

  app.use(async (req, res) => send(res, V.message({ title: 'Not found', text: 'There is nothing here.', csrf: req.csrf }), 404));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    send(res, V.message({ title: 'Something went wrong', text: 'Please try again.', csrf: req.csrf || '' }), 500);
  });

  return { app, db, storage, mailer, reindexJob, reindexAll, sweepExpired, log };
}
