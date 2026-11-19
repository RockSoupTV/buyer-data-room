// Drive adapter. Every provider implements the same interface:
//
//   listTree(folderId)                         -> [{ fileId, name, path, mimeType, size, modifiedTime }]
//   getSource({ file_id, mime_type })          -> { bytes, mimeType }   (server-side only; buyers never get a Drive link)
//   createFolder({ name, parentId })           -> { folderId, url }
//   copyFile({ fileId, mimeType, name, folderId }) -> { fileId, mimeType }
//   shareWith({ folderId, email, role })       -> { permissionId }
//   unshare({ folderId, permissionId })        -> void
//   listPermissions(folderId)                  -> [{ id, emailAddress, role, type }]
//
// Providers:
// - "gdrive": real Google Drive through googleapis, with WRITE access (drive scope). Production.
// - "local":  a mock Drive on the local disk (job folders under LOCAL_STORAGE_ROOT, room folders
//             and permissions under DATA_DIR/mock-drive). Used for the test version. Never touches Google.
import { LocalStorage } from './local.js';
export { isViewable, NotViewableError, GOOGLE_EXPORTABLE } from './common.js';

export async function makeStorage(config) {
  if (config.storage === 'gdrive') {
    const { DriveStorage } = await import('./gdrive.js');
    return new DriveStorage(config);
  }
  if (config.storage === 'local') return new LocalStorage(config);
  throw new Error(`Unknown STORAGE "${config.storage}" (use gdrive or local)`);
}
