// All settings come from environment variables. See .env.example.
import path from 'node:path';
import crypto from 'node:crypto';

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const baseUrl = (env.BASE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, '');
  let sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret) {
    if (production) throw new Error('SESSION_SECRET is required in production');
    sessionSecret = crypto.randomBytes(32).toString('hex');
  }
  // DEMO_MODE=1 lets a public demo run in production with the test outbox and mock Drive.
  // In that case the outbox must be locked behind OUTBOX_PASSWORD.
  const demoMode = env.DEMO_MODE === '1';
  const outboxPassword = env.OUTBOX_PASSWORD || '';
  if (production && !demoMode && (env.MAIL || 'console') === 'console') throw new Error('MAIL=resend is required in production');
  if (production && !demoMode && (env.STORAGE || 'local') === 'local') throw new Error('STORAGE=gdrive is required in production');
  if (production && demoMode && (env.MAIL || 'console') === 'console' && outboxPassword.length < 16) {
    throw new Error('DEMO_MODE with MAIL=console needs OUTBOX_PASSWORD (16+ chars) in production');
  }
  return {
    production,
    demoMode,
    outboxPassword,
    // Unguessable path segment for the no-login sales path (/s/<token>). Unset or short = sales path off.
    salesLinkToken: (env.SALES_LINK_TOKEN || '').length >= 24 ? env.SALES_LINK_TOKEN : '',
    port: Number(env.PORT || 3000),
    baseUrl,
    secureCookies: baseUrl.startsWith('https://'),
    sessionSecret,
    dataDir: path.resolve(env.DATA_DIR || './data'),
    storage: env.STORAGE || 'local',
    localStorageRoot: env.LOCAL_STORAGE_ROOT || './demo-files',
    databaseUrl: env.DATABASE_URL || '',
    googleServiceAccountJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
    googleImpersonateUser: env.GOOGLE_IMPERSONATE_USER || '',
    googleOAuthClientId: env.GOOGLE_OAUTH_CLIENT_ID || '',
    googleOAuthClientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET || '',
    googleOAuthRefreshToken: env.GOOGLE_OAUTH_REFRESH_TOKEN || '',
    googleRoomsParentFolderId: env.GOOGLE_ROOMS_PARENT_FOLDER_ID || '',
    // after_nda (default): share the buyer's room folder with their email once they sign the NDA.
    // never: keep the folder private to the Drive owner; buyers only ever see the app's viewer.
    driveShareWithBuyer: env.DRIVE_SHARE_WITH_BUYER === 'never' ? 'never' : 'after_nda',
    mail: env.MAIL || 'console',
    quietOutbox: env.QUIET_OUTBOX === '1',
    defaultExpiryDays: Number(env.DEFAULT_ROOM_DAYS || 30),
    resendApiKey: env.RESEND_API_KEY || '',
    manifestPath: env.MANIFEST_PATH || '',
    resendApiUrl: env.RESEND_API_URL || '',
    mailFrom: env.MAIL_FROM || '',
    adminEmails: (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    indexIntervalMin: Number(env.INDEX_INTERVAL_MIN || 10),
    trustProxy: env.TRUST_PROXY !== undefined ? env.TRUST_PROXY === '1' : production,
  };
}
