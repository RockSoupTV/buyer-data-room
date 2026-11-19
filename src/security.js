// One-time codes, sessions, cookies, CSRF and rate limits.
import crypto from 'node:crypto';
import { now } from './db.js';

export const CODE_TTL_MIN = 10;
export const CODE_MAX_ATTEMPTS = 5;
const STAFF_SESSION_HOURS = 12;
const BUYER_SESSION_HOURS = 8;

export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e) && e.length <= 254;
export const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function makeSecurity(db, config) {
  const hmac = (s) => crypto.createHmac('sha256', config.sessionSecret).update(s).digest('hex');

  async function issueCode({ purpose, email, roomId = null }) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const created = now();
    // Only the newest code for this email/room works.
    await db.run(`UPDATE codes SET used_at = ? WHERE purpose = ? AND email = ? AND COALESCE(room_id,0) = COALESCE(CAST(? AS INTEGER),0) AND used_at IS NULL`,
      created, purpose, email, roomId);
    await db.run(`INSERT INTO codes (purpose, email, room_id, code_hash, created_at, expires_at) VALUES (?,?,?,?,?,?)`,
      purpose, email, roomId, hmac(`${purpose}:${email}:${roomId ?? ''}:${code}`), created,
      new Date(Date.now() + CODE_TTL_MIN * 60000).toISOString());
    return code;
  }

  // Returns true if the code is right. Wrong guesses count against the code.
  async function checkCode({ purpose, email, roomId = null, code }) {
    const row = await db.get(`SELECT * FROM codes WHERE purpose = ? AND email = ? AND COALESCE(room_id,0) = COALESCE(CAST(? AS INTEGER),0)
      AND used_at IS NULL ORDER BY id DESC LIMIT 1`, purpose, email, roomId);
    if (!row) return { ok: false, reason: 'none' };
    if (row.expires_at < now()) return { ok: false, reason: 'expired' };
    if (row.attempts >= CODE_MAX_ATTEMPTS) return { ok: false, reason: 'locked' };
    const want = Buffer.from(row.code_hash);
    const got = Buffer.from(hmac(`${purpose}:${email}:${roomId ?? ''}:${String(code || '').replace(/\D/g, '')}`));
    if (want.length === got.length && crypto.timingSafeEqual(want, got)) {
      await db.run('UPDATE codes SET used_at = ? WHERE id = ?', now(), row.id);
      return { ok: true };
    }
    await db.run('UPDATE codes SET attempts = attempts + 1 WHERE id = ?', row.id);
    return { ok: false, reason: row.attempts + 1 >= CODE_MAX_ATTEMPTS ? 'locked' : 'wrong' };
  }

  async function createSession({ kind, staffId = null, roomId = null, email, ip }) {
    const token = randomToken(32);
    const hours = kind === 'staff' ? STAFF_SESSION_HOURS : BUYER_SESSION_HOURS;
    await db.run(`INSERT INTO sessions (id, kind, staff_id, room_id, email, ip, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)`,
      sha(token), kind, staffId, roomId, email, ip, now(), new Date(Date.now() + hours * 3600000).toISOString());
    return { token, maxAge: hours * 3600 };
  }

  async function getSession(token, kind) {
    if (!token) return null;
    const s = await db.get('SELECT * FROM sessions WHERE id = ? AND kind = ?', sha(token), kind);
    if (!s || s.expires_at < now()) return null;
    return s;
  }

  async function endSession(token) {
    if (token) await db.run('DELETE FROM sessions WHERE id = ?', sha(token));
  }

  async function endRoomSessions(roomId) {
    await db.run(`DELETE FROM sessions WHERE kind = 'buyer' AND room_id = ?`, roomId);
  }

  return { issueCode, checkCode, createSession, getSession, endSession, endRoomSessions };
}

// Fixed-window in-memory limiter: fine for a single small server.
export function makeLimiter() {
  const hits = new Map();
  return function allow(key, max, windowMs) {
    const t = Date.now();
    const h = hits.get(key);
    if (!h || t > h.reset) { hits.set(key, { n: 1, reset: t + windowMs }); return true; }
    h.n += 1;
    if (hits.size > 50_000) for (const [k, v] of hits) if (t > v.reset) hits.delete(k);
    return h.n <= max;
  };
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) { try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore bad cookie */ } }
  }
  return out;
}

export function cookie(name, value, { maxAge, secure, path = '/' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax`;
  if (maxAge !== undefined) c += `; Max-Age=${maxAge}`;
  if (secure) c += '; Secure';
  return c;
}
