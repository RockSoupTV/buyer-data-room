// MOCK Drive on the local disk, for the test version. Same interface as gdrive.js.
// - Job folders: a folder name under LOCAL_STORAGE_ROOT (e.g. "demo-job"). Read-only source files.
// - Room folders, copied files and permissions: DATA_DIR/mock-drive (drive.json + files/).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isViewable, NotViewableError } from './common.js';

const MIME = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.txt': 'text/plain' };
const FOLDER = 'application/vnd.google-apps.folder';

export class LocalStorage {
  constructor(config) {
    this.kind = 'local';
    this.root = path.resolve(config.localStorageRoot);
    this.mockRoot = path.join(path.resolve(config.dataDir), 'mock-drive');
    this.stateFile = path.join(this.mockRoot, 'drive.json');
    fs.mkdirSync(path.join(this.mockRoot, 'files'), { recursive: true });
  }

  #resolve(rel) {
    const full = path.resolve(this.root, rel);
    if (full !== this.root && !full.startsWith(this.root + path.sep)) throw new Error('Path outside storage root');
    return full;
  }
  #state() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return { files: {}, permissions: {} }; }
  }
  #save(s) { fs.writeFileSync(this.stateFile, JSON.stringify(s, null, 2)); }
  #newId() { return `mock_${crypto.randomBytes(9).toString('base64url')}`; }

  async listTree(folderId) {
    const base = this.#resolve(folderId);
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) throw new Error(`Folder not found: ${folderId}`);
    const out = [];
    const walk = (dir, rel) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (ent.name.startsWith('.')) continue;
        const relPath = rel ? `${rel}/${ent.name}` : ent.name;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) { walk(full, relPath); continue; }
        const st = fs.statSync(full);
        out.push({
          fileId: Buffer.from(path.posix.join(folderId, relPath)).toString('base64url'),
          name: ent.name,
          path: rel,
          mimeType: MIME[path.extname(ent.name).toLowerCase()] || 'application/octet-stream',
          size: st.size,
          modifiedTime: st.mtime.toISOString(),
        });
      }
    };
    walk(base, '');
    return out;
  }

  #bytesOf(fileId) {
    if (fileId.startsWith('mock_')) {
      const f = this.#state().files[fileId];
      if (!f || f.trashed) throw new Error(`File not found: ${fileId}`);
      return fs.readFileSync(path.join(this.mockRoot, 'files', fileId));
    }
    return fs.readFileSync(this.#resolve(Buffer.from(fileId, 'base64url').toString()));
  }

  async getSource(doc) {
    if (!isViewable(doc.mime_type)) throw new NotViewableError(doc.mime_type);
    return { bytes: this.#bytesOf(doc.file_id), mimeType: doc.mime_type };
  }

  async createFolder({ name, parentId = 'root' }) {
    const s = this.#state();
    const id = this.#newId();
    s.files[id] = { id, name, mimeType: FOLDER, parent: parentId, createdAt: new Date().toISOString() };
    s.permissions[id] = [{ id: 'owner', emailAddress: 'app-owner@mock.local', role: 'owner', type: 'user' }];
    this.#save(s);
    return { folderId: id, url: `mock-drive://folders/${id}` };
  }

  async copyFile({ fileId, mimeType, name, folderId }) {
    const s = this.#state();
    if (!s.files[folderId]) throw new Error(`Folder not found: ${folderId}`);
    const id = this.#newId();
    fs.writeFileSync(path.join(this.mockRoot, 'files', id), this.#bytesOf(fileId));
    s.files[id] = { id, name, mimeType, parent: folderId, copiedFrom: fileId, copyRequiresWriterPermission: true, createdAt: new Date().toISOString() };
    this.#save(s);
    return { fileId: id, mimeType };
  }

  async shareWith({ folderId, email, role = 'reader' }) {
    const s = this.#state();
    if (!s.files[folderId]) throw new Error(`Folder not found: ${folderId}`);
    const id = `perm_${crypto.randomBytes(6).toString('hex')}`;
    s.permissions[folderId].push({ id, emailAddress: email, role, type: 'user' });
    this.#save(s);
    return { permissionId: id };
  }

  async unshare({ folderId, permissionId }) {
    const s = this.#state();
    s.permissions[folderId] = (s.permissions[folderId] || []).filter((p) => p.id !== permissionId);
    this.#save(s);
  }

  async listPermissions(folderId) {
    return this.#state().permissions[folderId] || [];
  }

  // Test helper: what is inside a mock folder.
  async listFolder(folderId) {
    return Object.values(this.#state().files).filter((f) => f.parent === folderId);
  }
}
