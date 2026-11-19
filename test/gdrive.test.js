// The real Google Drive adapter, exercised against a fake googleapis client (no network,
// no real Drive). Checks it asks Google for exactly the right things.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DriveStorage, makeDriveAuth, DRIVE_SCOPE } from '../src/storage/gdrive.js';
import { toPg } from '../src/db.js';

function fakeDrive() {
  const calls = [];
  const rec = (name, data) => async (params, opts) => { calls.push({ name, params, opts }); return { data: typeof data === 'function' ? data(params) : data }; };
  return {
    calls,
    files: {
      list: rec('files.list', (p) => (p.q.startsWith("'job1'")
        ? { files: [{ id: 'f1', name: 'OM.pdf', mimeType: 'application/pdf', size: '10' }, { id: 'sub', name: 'Financials', mimeType: 'application/vnd.google-apps.folder' },
          { id: 's1', name: 'Short', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'g1', targetMimeType: 'application/vnd.google-apps.document' } }] }
        : { files: [{ id: 'f2', name: 'Rent roll.pdf', mimeType: 'application/pdf' }] })),
      get: rec('files.get', new Uint8Array([37, 80, 68, 70]).buffer),
      export: rec('files.export', new Uint8Array([37, 80, 68, 70]).buffer),
      create: rec('files.create', { id: 'room-folder', webViewLink: 'https://drive.google.com/drive/folders/room-folder' }),
      copy: rec('files.copy', { id: 'copy-1', mimeType: 'application/pdf' }),
    },
    permissions: {
      create: rec('permissions.create', { id: 'perm-1' }),
      delete: rec('permissions.delete', {}),
      list: rec('permissions.list', { permissions: [{ id: 'perm-1', emailAddress: 'buyer@example.com', role: 'reader', type: 'user' }] }),
    },
  };
}

test('Drive adapter: index, copy into a new room folder, share and unshare', async () => {
  const drive = fakeDrive();
  const s = new DriveStorage({ googleRoomsParentFolderId: 'rooms-parent' }, { driveClient: drive });
  const tree = await s.listTree('job1');
  assert.deepEqual(tree.map((f) => `${f.path}|${f.name}|${f.fileId}`).sort(), ['Financials|Rent roll.pdf|f2', '|OM.pdf|f1', '|Short|g1'].sort());

  const src = await s.getSource({ file_id: 'g1', mime_type: 'application/vnd.google-apps.document' });
  assert.equal(src.mimeType, 'application/pdf');
  assert.equal(drive.calls.at(-1).name, 'files.export');

  const folder = await s.createFolder({ name: 'Demo Job - Example Co - Pat (room 1)' });
  assert.equal(folder.folderId, 'room-folder');
  const create = drive.calls.find((c) => c.name === 'files.create').params;
  assert.deepEqual(create.requestBody.parents, ['rooms-parent']);
  assert.equal(create.requestBody.mimeType, 'application/vnd.google-apps.folder');

  await s.copyFile({ fileId: 'f1', name: 'OM.pdf', folderId: 'room-folder' });
  const copy = drive.calls.find((c) => c.name === 'files.copy').params;
  assert.equal(copy.fileId, 'f1');
  assert.deepEqual(copy.requestBody.parents, ['room-folder']);
  assert.equal(copy.requestBody.copyRequiresWriterPermission, true);

  const p = await s.shareWith({ folderId: 'room-folder', email: 'buyer@example.com' });
  assert.equal(p.permissionId, 'perm-1');
  const share = drive.calls.find((c) => c.name === 'permissions.create').params;
  assert.equal(share.sendNotificationEmail, false, 'Google never emails the buyer');
  assert.deepEqual(share.requestBody, { type: 'user', role: 'reader', emailAddress: 'buyer@example.com' });

  await s.unshare({ folderId: 'room-folder', permissionId: 'perm-1' });
  assert.deepEqual(drive.calls.at(-1).params, { fileId: 'room-folder', permissionId: 'perm-1', supportsAllDrives: true });
});

test('Drive auth needs credentials and uses the full drive scope', () => {
  assert.throws(() => makeDriveAuth({}), /GOOGLE_OAUTH_REFRESH_TOKEN/);
  assert.equal(DRIVE_SCOPE, 'https://www.googleapis.com/auth/drive');
  const oauth = makeDriveAuth({ googleOAuthClientId: 'id', googleOAuthClientSecret: 'secret', googleOAuthRefreshToken: 'rt' });
  assert.equal(oauth.credentials.refresh_token, 'rt');
});

test('Postgres SQL translation', () => {
  assert.equal(toPg('SELECT * FROM rooms WHERE id = ? AND token = ?'), 'SELECT * FROM rooms WHERE id = $1 AND token = $2');
  assert.equal(toPg('INSERT INTO rooms (a) VALUES (?)'), 'INSERT INTO rooms (a) VALUES ($1) RETURNING id');
  assert.equal(toPg('INSERT INTO room_documents (a, b) VALUES (?,?)'), 'INSERT INTO room_documents (a, b) VALUES ($1,$2)');
  assert.equal(toPg('INSERT INTO sessions (id) VALUES (?)'), 'INSERT INTO sessions (id) VALUES ($1)');
});
