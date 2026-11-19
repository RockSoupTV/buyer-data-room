// REAL Google Drive provider (googleapis), with WRITE access.
//
// Scope: https://www.googleapis.com/auth/drive (full Drive). drive.readonly is not enough
// because the app creates one folder per buyer room, copies the ticked files into it and
// shares that folder with the one buyer. drive.file is not enough either, because the app has
// to read job folders Brian created himself.
//
// Auth (pick one; see .env.example):
//  A) OAuth refresh token for the Google account that owns the job folders (recommended for a
//     personal Gmail account such as rocksoupagency@gmail.com):
//       GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN
//     The room folders are then owned by that same account, inside GOOGLE_ROOMS_PARENT_FOLDER_ID.
//  B) Service account JSON (GOOGLE_SERVICE_ACCOUNT_JSON, raw JSON or base64). Only works if
//     the job folders AND the rooms parent folder are in a Google Workspace shared drive the
//     service account is a member of (service accounts have no My Drive storage of their own),
//     or with domain-wide delegation via GOOGLE_IMPERSONATE_USER (Workspace only).
//
// Buyers never get a Drive link from the app. Files are fetched server-side, watermarked and
// streamed to the viewer. Copied files are marked copyRequiresWriterPermission (no download,
// print or copy for readers) and sharing never sends Google's own notification email.
import { drive as makeDrive, auth as gauth } from '@googleapis/drive';
import { GOOGLE_EXPORTABLE, isViewable, NotViewableError } from './common.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';

export function makeDriveAuth(config) {
  if (config.googleOAuthRefreshToken) {
    if (!config.googleOAuthClientId || !config.googleOAuthClientSecret) throw new Error('GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are required with GOOGLE_OAUTH_REFRESH_TOKEN');
    const client = new gauth.OAuth2(config.googleOAuthClientId, config.googleOAuthClientSecret);
    client.setCredentials({ refresh_token: config.googleOAuthRefreshToken });
    return client;
  }
  if (config.googleServiceAccountJson) {
    const raw = config.googleServiceAccountJson;
    const creds = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    return new gauth.JWT({ email: creds.client_email, key: creds.private_key, scopes: [DRIVE_SCOPE], subject: config.googleImpersonateUser || undefined });
  }
  throw new Error('STORAGE=gdrive needs GOOGLE_OAUTH_REFRESH_TOKEN (+ client id/secret) or GOOGLE_SERVICE_ACCOUNT_JSON');
}

export class DriveStorage {
  // opts.driveClient lets tests inject a fake googleapis drive client.
  constructor(config, { driveClient } = {}) {
    this.kind = 'gdrive';
    this.drive = driveClient || makeDrive({ version: 'v3', auth: makeDriveAuth(config) });
    this.roomsParent = config.googleRoomsParentFolderId || 'root';
  }

  async #retry(fn) {
    for (let attempt = 0; ; attempt++) {
      try { return await fn(); } catch (e) {
        const status = e.code || e.status || e.response?.status;
        const rate = status === 429 || status >= 500 || (status === 403 && /rate|quota/i.test(e.message || ''));
        if (!rate || attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, (2 ** attempt) * 500 + Math.random() * 500));
      }
    }
  }

  async #children(folderId) {
    const files = [];
    let pageToken;
    do {
      const { data } = await this.#retry(() => this.drive.files.list({
        q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, shortcutDetails)',
        pageSize: 1000, supportsAllDrives: true, includeItemsFromAllDrives: true, orderBy: 'folder,name', pageToken,
      }));
      files.push(...(data.files || []));
      pageToken = data.nextPageToken || undefined;
    } while (pageToken);
    return files;
  }

  async listTree(folderId) {
    const out = [];
    const seen = new Set();
    const walk = async (id, rel, depth) => {
      if (depth > 20 || seen.has(id)) return;
      seen.add(id);
      for (const f of await this.#children(id)) {
        let file = f;
        if (f.mimeType === SHORTCUT && f.shortcutDetails) file = { ...f, id: f.shortcutDetails.targetId, mimeType: f.shortcutDetails.targetMimeType };
        if (file.mimeType === FOLDER) { await walk(file.id, rel ? `${rel}/${file.name}` : file.name, depth + 1); continue; }
        out.push({ fileId: file.id, name: file.name, path: rel, mimeType: file.mimeType, size: file.size ? Number(file.size) : null, modifiedTime: file.modifiedTime || null });
      }
    };
    await walk(folderId, '', 0);
    return out;
  }

  async getSource(doc) {
    if (!isViewable(doc.mime_type)) throw new NotViewableError(doc.mime_type);
    const exportType = GOOGLE_EXPORTABLE[doc.mime_type];
    if (exportType) {
      const { data } = await this.#retry(() => this.drive.files.export({ fileId: doc.file_id, mimeType: exportType }, { responseType: 'arraybuffer' }));
      return { bytes: Buffer.from(data), mimeType: 'application/pdf' };
    }
    const { data } = await this.#retry(() => this.drive.files.get({ fileId: doc.file_id, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' }));
    return { bytes: Buffer.from(data), mimeType: doc.mime_type };
  }

  async createFolder({ name, parentId }) {
    const { data } = await this.#retry(() => this.drive.files.create({
      requestBody: { name, mimeType: FOLDER, parents: [parentId || this.roomsParent] },
      fields: 'id, webViewLink', supportsAllDrives: true,
    }));
    return { folderId: data.id, url: data.webViewLink || '' };
  }

  async copyFile({ fileId, name, folderId }) {
    const { data } = await this.#retry(() => this.drive.files.copy({
      fileId, supportsAllDrives: true, fields: 'id, mimeType',
      requestBody: { name, parents: [folderId], copyRequiresWriterPermission: true },
    }));
    return { fileId: data.id, mimeType: data.mimeType };
  }

  async shareWith({ folderId, email, role = 'reader' }) {
    const { data } = await this.#retry(() => this.drive.permissions.create({
      fileId: folderId, supportsAllDrives: true, sendNotificationEmail: false, fields: 'id',
      requestBody: { type: 'user', role, emailAddress: email },
    }));
    return { permissionId: data.id };
  }

  async unshare({ folderId, permissionId }) {
    try {
      await this.#retry(() => this.drive.permissions.delete({ fileId: folderId, permissionId, supportsAllDrives: true }));
    } catch (e) {
      if ((e.code || e.status) !== 404) throw e; // already gone is fine
    }
  }

  async listPermissions(folderId) {
    const { data } = await this.#retry(() => this.drive.permissions.list({ fileId: folderId, supportsAllDrives: true, fields: 'permissions(id, emailAddress, role, type)' }));
    return data.permissions || [];
  }
}
