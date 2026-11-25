// No-login sales path, public at the site root (/ and /start), and still at the old secret link /s/<SALES_LINK_TOKEN>.
// A rep picks a project (The Hill, Wingate, Domes), ticks whole folders or single files from that
// project's Drive checklist (manifest/projects.json, names only, read-only), enters the client
// company, and submits. The request ("<Company> DataRoom", with every ticked folder/file and its
// Drive id) is saved to the database and listed at /admin/requests (+ /admin/requests.json),
// password-protected. No email, no file storage, no Drive API: Brian assembles the room himself.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { now } from './db.js';
import * as SV from './sales-views.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const asArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const WINGATE_VIEWS = [
  'Wingate Data Room – General',
  'Wingate Data Room – South 20 Acres',
  'Wingate Data Room – North 40 Acres',
];

export const keyOf = (section, type, id) => `${section}~${type}~${id}`;

export function loadManifest(file) {
  const m = JSON.parse(fs.readFileSync(file || path.join(ROOT, 'manifest', 'projects.json'), 'utf8'));
  for (const sec of m.sections) {
    sec.index = new Map(); // key -> { type, node, path, parent }
    const visit = (folder, folderKey) => {
      folder.key = folderKey;
      folder.fileTotal = folder.files.length;
      for (const f of folder.files) { f.key = keyOf(sec.slug, 'f', f.id); sec.index.set(f.key, { type: 'file', node: f, path: folder.path, parent: folderKey }); }
      for (const sub of folder.folders) {
        const key = keyOf(sec.slug, 'd', sub.id);
        sec.index.set(key, { type: 'folder', node: sub, path: sub.path, parent: folderKey });
        visit(sub, key);
        folder.fileTotal += sub.fileTotal;
      }
    };
    const rootKey = keyOf(sec.slug, 'd', sec.tree.id);
    sec.index.set(rootKey, { type: 'folder', node: sec.tree, path: '', parent: null, root: true });
    visit(sec.tree, rootKey);
  }
  m.projects = m.sections.filter((x) => x.kind === 'project');
  m.extras = m.sections.filter((x) => x.kind === 'extra');
  return m;
}

// Company name -> cleaned value and room name. Returns { error } when invalid.
export function roomNameFor(input) {
  const company = String(input ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!company) return { error: 'Enter the client\'s company name.' };
  if (company.length < 2) return { error: 'The company name is too short.' };
  if (company.length > 80) return { error: 'Keep the company name under 80 characters.' };
  const room = /\bdata\s*room$/i.test(company) ? company.replace(/\s*data\s*room$/i, ' DataRoom').trim() : `${company} DataRoom`;
  return { company, roomName: room };
}

// Ticked keys -> normalized selection across all sections. A ticked folder covers everything
// inside it, so ticked descendants of a ticked folder are dropped. Unknown keys are ignored.
export function resolveSelection(manifest, keys) {
  const items = [];
  let files = 0;
  const all = [...new Set((Array.isArray(keys) ? keys : keys === undefined ? [] : [keys]).map(String))];
  for (const sec of manifest.sections) {
    const picked = new Set(all.filter((k) => sec.index.has(k)));
    if (sec.tree.synthetic && picked.has(sec.tree.key)) {
      picked.delete(sec.tree.key);
      for (const sub of sec.tree.folders) picked.add(sub.key);
    }
    const covered = (key) => { let p = sec.index.get(key).parent; while (p) { if (picked.has(p)) return true; p = sec.index.get(p).parent; } return false; };
    const secItems = [];
    for (const key of picked) {
      if (covered(key)) continue;
      const it = sec.index.get(key);
      const where = { section: sec.slug, sectionName: sec.driveFolderName, account: sec.account };
      if (it.type === 'folder') {
        secItems.push({ ...where, type: 'folder', id: it.node.id, name: it.node.name, path: it.root ? '' : it.node.path, wholeSection: !!it.root, url: it.node.url, fileCount: it.node.fileTotal });
        files += it.node.fileTotal;
      } else {
        secItems.push({ ...where, type: 'file', id: it.node.id, name: it.node.name, path: it.path, url: it.node.url, mimeType: it.node.mimeType });
        files += 1;
      }
    }
    secItems.sort((a, b) => (a.type === b.type ? `${a.path}/${a.name}`.localeCompare(`${b.path}/${b.name}`) : a.type === 'folder' ? -1 : 1));
    items.push(...secItems);
  }
  return { items, folderCount: items.filter((i) => i.type === 'folder').length, fileCount: files };
}

const itemLine = (i) => (i.type === 'folder'
  ? `[Folder] ${i.sectionName}${i.wholeSection ? ' (whole folder)' : ` / ${i.path}`} - ${i.fileCount} files - id ${i.id}`
  : `[File] ${i.sectionName} / ${i.path ? `${i.path}/` : ''}${i.name} - id ${i.id}`);

export function summaryText(r, items) {
  return [
    `DataRoom request #${r.id}: ${r.room_name}`,
    `Project: ${r.project_name}`, `Client company: ${r.company}`, `Requested by: ${r.rep_name || '(not given)'}`,
    ...(r.note ? [`Note: ${r.note}`] : []),
    `When: ${new Date(r.created_at).toLocaleString('en-US', { timeZone: 'America/New_York' })} ET (${r.created_at} UTC)`,
    `Selection: ${items.length} items, ${r.file_count} files in total`, '',
    ...items.map(itemLine),
  ].join('\n');
}

// Ready-to-paste plain-text instructions for Alfred (Brian's assistant). Items are already folded
// (files inside a ticked folder are left out) and carry the source Drive ids from the manifest.
export function alfredPrompt(r, items) {
  const when = new Date(r.created_at).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
  const folders = items.filter((i) => i.type === 'folder');
  const files = items.filter((i) => i.type === 'file');
  const n = (c) => `${c} file${c === 1 ? '' : 's'}`;
  const isWingate = r.project_slug === 'wingate' || r.project_name === 'Wingate';
  if (isWingate) {
    const pickedViews = new Set(
      items
        .filter((i) => i.section === 'wingate')
        .map((i) => String(i.path || i.name || '').split('/')[0])
        .filter(Boolean)
    );
    const views = WINGATE_VIEWS.filter((v) => pickedViews.has(v));
    for (const v of pickedViews) if (!views.includes(v)) views.push(v);
    const folderLine = (i) => (i.section === 'wingate'
      ? `- ${i.path || i.name} (Drive id ${i.id}, ${n(i.fileCount)})`
      : `- ${i.sectionName} / ${i.wholeSection ? '(entire folder)' : i.path} (Drive id ${i.id}, ${n(i.fileCount)})`);
    const fileLine = (i) => (i.section === 'wingate'
      ? `- ${i.path ? `${i.path} / ` : ''}${i.name} (Drive id ${i.id})`
      : `- ${i.sectionName} / ${i.path ? `${i.path} / ` : ''}${i.name} (Drive id ${i.id})`);
    return [
      'Alfred, build a client data room.',
      `Client: ${r.company} data room`,
      `Project: ${r.project_name}`,
      `Request #${r.id}, submitted ${when} by ${r.rep_name || 'unnamed rep'}`,
      `Create a new folder named "${r.company} data room" in brian@rocksoup.tv Drive.`,
      ...(views.length ? [
        'Inside it, create only these view folder(s) and copy the ticked items into the matching view folder (preserving subfolders):',
        ...views.map((v) => `- ${v}`),
      ] : []),
      'FOLDERS (copy whole folder into its matching view folder):',
      ...(folders.length ? folders.map(folderLine) : ['- none']),
      'FILES (copy into matching view folder):',
      ...(files.length ? files.map(fileLine) : ['- none']),
      'Skip "PENDING - City-signed Second Amendment (awaiting City Clerk)" unless I ask to include the placeholder; it is not the executed amendment.',
      `Rep note: ${r.note || 'none'}`,
      'Do not share it with the client until I approve the share link.',
    ].join('\n');
  }
  return [
    'Alfred, build a client data room.',
    `Client: ${r.company} data room`,
    `Project: ${r.project_name}`,
    `Request #${r.id}, submitted ${when} by ${r.rep_name || 'unnamed rep'}`,
    `Create a new folder named "${r.company} data room" in brian@rocksoup.tv Drive and copy in exactly these items:`,
    'FOLDERS (copy whole folder):',
    ...(folders.length ? folders.map((i) => `- ${i.sectionName} / ${i.wholeSection ? '(entire folder)' : i.path} (Drive id ${i.id}, ${n(i.fileCount)})`) : ['- none']),
    'FILES:',
    ...(files.length ? files.map((i) => `- ${i.sectionName} / ${i.path ? `${i.path} / ` : ''}${i.name} (Drive id ${i.id})`) : ['- none']),
    `Rep note: ${r.note || 'none'}`,
    'Do not share it with the client until I approve the share link.',
  ].join('\n');
}

export function mountSales(app, { db, config, send, log, mailer, allow, gate }) {
  const manifest = loadManifest(config.manifestPath);
  const bySlug = (slug) => manifest.projects.find((p) => p.slug === slug) || null;
  const wantKey = config.salesLinkToken ? crypto.createHash('sha256').update(config.salesLinkToken).digest() : null;

  // Unguessable proof that this browser submitted request <id> (the done page is not enumerable).
  const doneKey = (id) => crypto.createHmac('sha256', config.sessionSecret).update(`sales-done:${id}`).digest('base64url').slice(0, 22);

  // The rep flow, mounted under a path prefix ('' = public site root, '/s/:key' = the old secret link).
  // home(req) is where "Sales tools" links point; base(req) prefixes every other link.
  function mountFlow(prefix, guard) {
    const home = (req) => req.base || '/';
    const clientOf = (req) => String(req.query.client ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    const withClient = (url, client) => `${url}?client=${encodeURIComponent(client)}`;
    // Step 1: client name. Step 2: project picker. Step 3: checklist (client carried through).
    app.get(prefix || '/', guard, (req, res) => send(res, SV.home({ csrf: req.csrf, base: req.base })));

    app.get(`${prefix}/dataroom`, guard, (req, res) => {
      const client = clientOf(req);
      if (!client) return res.redirect(home(req));
      const name = roomNameFor(client);
      if (name.error) return send(res, SV.home({ csrf: req.csrf, base: req.base, error: name.error, client }), 400);
      if (req.query.project && bySlug(String(req.query.project))) return res.redirect(withClient(`${req.base}/dataroom/${req.query.project}`, name.company));
      send(res, SV.pickProject({ csrf: req.csrf, base: req.base, home: home(req), client: name.company, projects: manifest.projects }));
    });

    app.get(`${prefix}/dataroom/:slug`, guard, (req, res) => {
      const project = bySlug(req.params.slug);
      const client = clientOf(req);
      if (!client) return res.redirect(home(req));
      if (!project) return res.redirect(withClient(`${req.base}/dataroom`, client));
      send(res, SV.builder({ csrf: req.csrf, base: req.base, project, extras: manifest.extras, form: { company: client } }));
    });

    app.post(`${prefix}/dataroom/:slug`, guard, async (req, res) => {
      const project = bySlug(req.params.slug);
      if (!project) return res.redirect(`${req.base}/dataroom`);
      // Abuse limits per IP: 10 per 10 minutes and 40 per hour (CSRF is checked globally).
      if (!allow(`sales10:${req.ip}`, 10, 600000) || !allow(`sales:${req.ip}`, 40, 3600000)) {
        return send(res, SV.message({ csrf: req.csrf, title: 'Slow down', text: 'Too many requests from here. Try again in a few minutes.' }), 429);
      }
      const oneLine = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
      const form = { company: String(req.body.company ?? '').slice(0, 200), rep_name: oneLine(req.body.rep_name, 80), note: oneLine(req.body.note, 1000), item: asArray(req.body.item).map(String).slice(0, 2000) };
      const name = roomNameFor(form.company);
      const sel = resolveSelection(manifest, form.item);
      const error = name.error || (!sel.items.length ? 'Tick at least one folder or file.' : '');
      if (error) return send(res, SV.builder({ csrf: req.csrf, base: req.base, project, extras: manifest.extras, form, error }), 400);
      const r = await db.run(`INSERT INTO sales_requests (created_at, project_slug, project_name, company, room_name, rep_name, note, items_json, folder_count, file_count, ip, user_agent)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, now(), project.slug, project.name, name.company, name.roomName, form.rep_name, form.note, JSON.stringify(sel.items),
      sel.folderCount, sel.fileCount, req.ip || '', String(req.get('user-agent') || '').slice(0, 300));
      const id = Number(r.lastInsertRowid);
      await log('sales_request', { req, actorType: 'sales', actor: form.rep_name, detail: `#${id} ${name.roomName}: ${project.name}, ${sel.items.length} items, ${sel.fileCount} files` });
      res.redirect(303, `${req.base}/done/${id}?k=${doneKey(id)}`);
    });

    app.get(`${prefix}/done/:id`, guard, async (req, res) => {
      const id = Number(req.params.id);
      const k = String(req.query.k || '');
      const ok = k.length === 22 && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(doneKey(id)));
      const row = ok ? await db.get('SELECT * FROM sales_requests WHERE id = ?', id) : null;
      if (!row) return send(res, SV.notFound({ csrf: req.csrf }), 404);
      send(res, SV.done({ csrf: req.csrf, row }));
    });
  }

  // Public: anyone with the plain link, no login, no token. /start is a friendly alias.
  const publicFlow = (req, res, next) => { res.set('Cache-Control', 'no-store'); req.base = ''; next(); };
  mountFlow('', publicFlow);
  app.get('/start', (req, res) => res.redirect('/'));

  // Old secret link /s/<SALES_LINK_TOKEN>: still works so nothing already shared breaks.
  if (wantKey) {
    const salesKey = (req, res, next) => {
      const got = crypto.createHash('sha256').update(String(req.params.key || '')).digest();
      if (!crypto.timingSafeEqual(got, wantKey)) return send(res, SV.notFound({ csrf: req.csrf }), 404);
      res.set('Cache-Control', 'no-store');
      req.base = `/s/${req.params.key}`;
      next();
    };
    mountFlow('/s/:key', salesKey);
  }

  const parse = (r) => { const items = JSON.parse(r.items_json); return { ...r, items, summary: summaryText(r, items), prompt: alfredPrompt(r, items) }; };

  // "Brian's Jobs" tab (/admin/brians-jobs, alias /admin/prompts): open without password per Brian's order.
  // Delete only hides the job here (prompt_deleted_at); the permanent record stays in sales_requests.
  app.get(['/admin/prompts', '/admin/brians-jobs'], async (req, res) => {
    const rows = await db.all('SELECT * FROM sales_requests WHERE prompt_deleted_at IS NULL ORDER BY id DESC LIMIT 500');
    res.set('Cache-Control', 'no-store');
    send(res, SV.prompts({ csrf: req.csrf, rows: rows.map(parse), flash: req.query.ok ? String(req.query.ok).slice(0, 100) : '' }));
  });
  app.post('/admin/prompts/:id/delete', async (req, res) => {
    const id = Number(req.params.id);
    const r = await db.run('UPDATE sales_requests SET prompt_deleted_at = ? WHERE id = ? AND prompt_deleted_at IS NULL', now(), id);
    if (r.changes) await log('sales_prompt_deleted', { req, actorType: 'admin', actor: 'admin', detail: `prompt for request #${id}` });
    res.redirect(303, `/admin/brians-jobs?ok=${encodeURIComponent(r.changes ? `Job for request #${id} deleted.` : 'Nothing to delete.')}`);
  });

  // Archive & JSON export (password: OUTBOX_PASSWORD; open only in local dev).
  if (config.outboxPassword || !config.production) {
    app.get('/admin/requests', gate, async (req, res) => {
      const rows = await db.all('SELECT * FROM sales_requests ORDER BY id DESC LIMIT 500');
      res.set('Cache-Control', 'no-store');
      send(res, SV.requests({ csrf: req.csrf, rows: rows.map(parse) }));
    });

    // JSON export for scripts: GET /admin/requests.json[?since_id=N] (same password, HTTP Basic).
    app.get('/admin/requests.json', gate, async (req, res) => {
      const since = Math.max(0, Number(req.query.since_id) || 0);
      const rows = await db.all('SELECT * FROM sales_requests WHERE id > ? ORDER BY id ASC LIMIT 1000', since);
      res.set('Cache-Control', 'no-store').json({
        generatedAt: new Date().toISOString(), manifestGeneratedAt: manifest.generatedAt, count: rows.length,
        requests: rows.map((r) => { const p = parse(r); return { id: p.id, createdAt: p.created_at, project: p.project_slug, projectName: p.project_name,
          company: p.company, roomName: p.room_name, repName: p.rep_name, note: p.note, folderCount: p.folder_count, fileCount: p.file_count, items: p.items, summary: p.summary, alfredPrompt: p.prompt }; }),
      });
    });
  }
  return { manifest };
}
