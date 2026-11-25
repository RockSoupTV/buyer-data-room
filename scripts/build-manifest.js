// Builds manifest/projects.json: the folder/file tree (names, Drive ids, links, MIME types) of each
// sales-path project's Drive folder. READ-ONLY: it only lists folders, never changes Drive.
//
// Two ways to run it:
//   A) From saved Drive listings (what was used on Nov 19, 2026, via the Google Drive connector):
//        node scripts/build-manifest.js --from-raw /dir1 [/dir2 ...]
//      where the dirs hold <folderId>.json files (one dir per Google account is fine), each a Drive files.list / list_folder response
//      ({ "files": [{ id, name, mimeType, webViewLink, size, modifiedTime }] }).
//   B) Live from Google Drive (read-only scope), with the account that can see the folders:
//        GOOGLE_OAUTH_CLIENT_ID=... GOOGLE_OAUTH_CLIENT_SECRET=... GOOGLE_OAUTH_REFRESH_TOKEN=... \
//        node scripts/build-manifest.js --live
//      (or GOOGLE_SERVICE_ACCOUNT_JSON for a service account the folders are shared with).
//      One credential must be able to see every section's folder (src/projects.js lists the owner
//      account of each); sections it cannot read are written as clearly marked placeholders.
// Then commit manifest/projects.json and redeploy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECTIONS } from '../src/projects.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'manifest', 'projects.json');
const FOLDER = 'application/vnd.google-apps.folder';
const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

function rawLister(dirs) {
  return async (folderId) => {
    const f = dirs.map((d) => path.join(d, `${folderId}.json`)).find((x) => fs.existsSync(x));
    if (!f) throw new Error(`Missing listing for folder ${folderId}`);
    const t = fs.readFileSync(f, 'utf8');
    const start = t.indexOf('{');
    // Tolerate wrappers around the JSON (tool output files): parse the first JSON object.
    let depth = 0, end = -1, inStr = false, esc = false;
    for (let i = start; i < t.length; i++) {
      const c = t[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) { end = i + 1; break; }
    }
    const d = JSON.parse(t.slice(start, end));
    if (d.nextPageToken) throw new Error(`Listing for ${folderId} has more pages; save all pages into one file`);
    return d.files;
  };
}

async function liveLister() {
  const { drive: makeDrive, auth: gauth } = await import('@googleapis/drive');
  const scope = 'https://www.googleapis.com/auth/drive.readonly';
  let auth;
  if (process.env.GOOGLE_OAUTH_REFRESH_TOKEN) {
    auth = new gauth.OAuth2(process.env.GOOGLE_OAUTH_CLIENT_ID, process.env.GOOGLE_OAUTH_CLIENT_SECRET);
    auth.setCredentials({ refresh_token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN });
  } else if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    const c = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    auth = new gauth.JWT({ email: c.client_email, key: c.private_key, scopes: [scope] });
  } else throw new Error('--live needs GOOGLE_OAUTH_REFRESH_TOKEN (+ client id/secret) or GOOGLE_SERVICE_ACCOUNT_JSON');
  const drive = makeDrive({ version: 'v3', auth });
  return async (folderId) => {
    const out = []; let pageToken;
    do {
      const r = await drive.files.list({ q: `'${folderId}' in parents and trashed = false`, pageSize: 1000, pageToken,
        fields: 'nextPageToken, files(id, name, mimeType, webViewLink, size, modifiedTime)', supportsAllDrives: true, includeItemsFromAllDrives: true });
      out.push(...r.data.files); pageToken = r.data.nextPageToken;
    } while (pageToken);
    return out;
  };
}

const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });

async function walk(list, folderId, name, relPath) {
  const items = await list(folderId);
  const node = { id: folderId, name: name.trim(), path: relPath, url: folderUrl(folderId), folders: [], files: [] };
  for (const it of items.filter((x) => x.mimeType === FOLDER).sort(byName)) {
    node.folders.push(await walk(list, it.id, it.name, relPath ? `${relPath}/${it.name.trim()}` : it.name.trim()));
  }
  for (const it of items.filter((x) => x.mimeType !== FOLDER).sort(byName)) {
    node.files.push({ id: it.id, name: it.name.trim(), mimeType: it.mimeType, url: it.webViewLink || `https://drive.google.com/file/d/${it.id}/view`,
      size: it.size != null ? Number(it.size) : null, modifiedTime: it.modifiedTime || null });
  }
  return node;
}
const count = (n) => n.folders.reduce((a, f) => { const c = count(f); return { folders: a.folders + 1 + c.folders, files: a.files + c.files }; }, { folders: 0, files: n.files.length });

export async function buildManifest(list, { source }) {
  const sections = [];
  for (const p of SECTIONS) {
    const base = { slug: p.slug, kind: p.kind, name: p.name, featured: !!p.featured, account: p.account, driveFolderId: p.driveFolderId,
      driveFolderName: p.driveFolderName, driveFolderUrl: folderUrl(p.driveFolderId) };
    try {
      let tree;
      if (Array.isArray(p.viewFolders) && p.viewFolders.length) {
        const folders = [];
        for (const vf of p.viewFolders) folders.push(await walk(list, vf.id, vf.name, vf.name.trim()));
        tree = { id: `${p.slug}-views-root`, name: p.driveFolderName, path: '', url: folderUrl(p.driveFolderId), synthetic: true, folders, files: [] };
      } else {
        tree = await walk(list, p.driveFolderId, p.driveFolderName, '');
      }
      sections.push({ ...base, placeholder: false, counts: count(tree), tree });
    } catch (e) {
      sections.push({ ...base, placeholder: true, placeholderReason: e.message, counts: { folders: 0, files: 0 },
        tree: { id: p.driveFolderId, name: p.driveFolderName, path: '', url: folderUrl(p.driveFolderId), folders: [], files: [] } });
    }
  }
  return { generatedAt: new Date().toISOString(), source, readOnly: true, sections };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf('--from-raw');
  const list = i > 0 ? rawLister(process.argv.slice(i + 1).filter((a) => !a.startsWith('--')).map((d) => path.resolve(d))) : process.argv.includes('--live') ? await liveLister() : null;
  if (!list) { console.error('Usage: node scripts/build-manifest.js --from-raw <dir> | --live'); process.exit(2); }
  const m = await buildManifest(list, { source: i > 0 ? 'Google Drive listings saved by the Drive connector (brian@rocksoup.tv and rocksoupagency@gmail.com), read-only' : 'Google Drive API (read-only)' });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(m, null, 2) + '\n');
  for (const p of m.sections) console.log(`${p.name} [${p.kind}]: ${p.placeholder ? 'PLACEHOLDER (' + p.placeholderReason + ')' : `${p.counts.folders} folders, ${p.counts.files} files`}`);
  console.log(`Wrote ${OUT}`);
}
