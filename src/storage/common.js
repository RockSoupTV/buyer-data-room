// Shared by the storage providers.
export const GOOGLE_EXPORTABLE = {
  'application/vnd.google-apps.document': 'application/pdf',
  'application/vnd.google-apps.spreadsheet': 'application/pdf',
  'application/vnd.google-apps.presentation': 'application/pdf',
  'application/vnd.google-apps.drawing': 'application/pdf',
};

// Types the viewer can show. Everything else is listed in the index but marked
// "not viewable" so Brian knows to upload a PDF version.
export function isViewable(mimeType) {
  return mimeType === 'application/pdf'
    || mimeType === 'image/png'
    || mimeType === 'image/jpeg'
    || Boolean(GOOGLE_EXPORTABLE[mimeType]);
}

export class NotViewableError extends Error {}
