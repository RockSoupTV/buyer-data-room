// Database layer. One small async interface (get / all / run / tx) with two drivers:
// - SQLite (Node's built-in node:sqlite), one file in DATA_DIR. Used for local testing.
// - Postgres (pg), used when DATABASE_URL is set (Render's smallest Postgres plan).
// All route code goes through this interface, so switching is a config change, not a rewrite.
// SQL is written in the common subset of both: "?" placeholders (rewritten to $1.. for
// Postgres), COALESCE instead of IFNULL, INSERT .. ON CONFLICT .. DO UPDATE.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_SQLITE = `

CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','sales')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nda_versions (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  body TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  project_name TEXT NOT NULL,
  disclosing_party TEXT NOT NULL DEFAULT '',
  disclosing_state TEXT NOT NULL DEFAULT '',
  folder_id TEXT NOT NULL,
  nda_version_id INTEGER REFERENCES nda_versions(id),
  active INTEGER NOT NULL DEFAULT 1,
  last_indexed_at TEXT,
  index_error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  size INTEGER,
  modified_time TEXT,
  viewable INTEGER NOT NULL DEFAULT 0,
  present INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  UNIQUE (job_id, file_id)
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  token TEXT NOT NULL UNIQUE,
  buyer_name TEXT NOT NULL,
  buyer_email TEXT NOT NULL,
  buyer_company TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','revoked')),
  note TEXT NOT NULL DEFAULT '',
  expires_days INTEGER NOT NULL DEFAULT 30,
  requested_by INTEGER REFERENCES staff(id),
  requested_at TEXT NOT NULL,
  approved_by INTEGER REFERENCES staff(id),
  approved_at TEXT,
  expires_at TEXT,
  invite_sent_at TEXT,
  closed_by INTEGER REFERENCES staff(id),
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS room_documents (
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  document_id INTEGER NOT NULL REFERENCES documents(id),
  PRIMARY KEY (room_id, document_id)
);

CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('staff','buyer')),
  email TEXT NOT NULL,
  room_id INTEGER REFERENCES rooms(id),
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,          -- sha256 of the cookie value
  kind TEXT NOT NULL CHECK (kind IN ('staff','buyer')),
  staff_id INTEGER REFERENCES staff(id),
  room_id INTEGER REFERENCES rooms(id),
  email TEXT NOT NULL,
  ip TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS buyer_profiles (
  room_id INTEGER PRIMARY KEY REFERENCES rooms(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nda_acceptances (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  nda_version_id INTEGER NOT NULL REFERENCES nda_versions(id),
  nda_label TEXT NOT NULL,
  nda_sha256 TEXT NOT NULL,
  rendered_text TEXT NOT NULL,
  rendered_sha256 TEXT NOT NULL,
  typed_name TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT NOT NULL,
  disclosing_party TEXT NOT NULL,
  project_name TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  accepted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  room_id INTEGER,
  job_id INTEGER,
  document_id INTEGER,
  ip TEXT,
  user_agent TEXT,
  detail TEXT NOT NULL DEFAULT ''
);

-- Per-room copies in Google Drive (write-access mode). One folder per approved room,
-- one copied file per ticked document, one permission for the buyer.
CREATE TABLE IF NOT EXISTS room_drive (
  room_id INTEGER PRIMARY KEY REFERENCES rooms(id),
  folder_id TEXT NOT NULL,
  folder_url TEXT NOT NULL DEFAULT '',
  buyer_permission_id TEXT,
  shared_at TEXT,
  unshared_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_files (
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  document_id INTEGER NOT NULL REFERENCES documents(id),
  copy_file_id TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (room_id, document_id)
);

-- Sales-link DataRoom requests: a rep ticks folders/files from a project's Drive checklist
-- (manifest/projects.json) for a client company. Saved here and listed at /admin/requests.
CREATE TABLE IF NOT EXISTS sales_requests (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  project_slug TEXT NOT NULL,
  project_name TEXT NOT NULL,
  company TEXT NOT NULL,
  room_name TEXT NOT NULL,
  rep_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL,
  folder_count INTEGER NOT NULL DEFAULT 0,
  file_count INTEGER NOT NULL DEFAULT 0,
  ip TEXT,
  user_agent TEXT,
  prompt_deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_room ON events(room_id, at);
CREATE INDEX IF NOT EXISTS idx_events_at ON events(at);
CREATE INDEX IF NOT EXISTS idx_docs_job ON documents(job_id, present);
CREATE INDEX IF NOT EXISTS idx_codes_email ON codes(email, purpose, created_at);
`;


// Columns added after a table already existed in a live database. Each runs on every start and
// is ignored if the column is already there.
const MIGRATIONS = [
  'ALTER TABLE sales_requests ADD COLUMN prompt_deleted_at TEXT',
];

// Postgres: same tables, with SERIAL ids.
const SCHEMA_PG = SCHEMA_SQLITE.replace(/id INTEGER PRIMARY KEY,/g, 'id SERIAL PRIMARY KEY,');
// Tables whose INSERTs return a numeric id (Postgres needs RETURNING id for that).
const SERIAL_TABLES = new Set(['staff', 'nda_versions', 'jobs', 'documents', 'rooms', 'codes', 'nda_acceptances', 'events', 'sales_requests']);

export const now = () => new Date().toISOString();

export function addDays(iso, days) {
  return new Date(new Date(iso).getTime() + days * 86400000).toISOString();
}

// ---------- SQLite ----------
function sqliteDriver(dataDir, file = 'dataroom.sqlite') {
  fs.mkdirSync(dataDir, { recursive: true });
  const raw = new DatabaseSync(file === ':memory:' ? ':memory:' : path.join(dataDir, file));
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  raw.exec(SCHEMA_SQLITE);
  for (const m of MIGRATIONS) { try { raw.exec(m); } catch { /* column exists */ } }
  const conv = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const h = {
    dialect: 'sqlite',
    async get(sql, ...p) { return raw.prepare(sql).get(...conv(p)); },
    async all(sql, ...p) { return raw.prepare(sql).all(...conv(p)); },
    async run(sql, ...p) { const r = raw.prepare(sql).run(...conv(p)); return { lastInsertRowid: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
  };
  // node:sqlite is synchronous and single-connection. Transactions are serialised with a
  // promise chain so two requests can never interleave statements inside one transaction.
  let chain = Promise.resolve();
  h.tx = (fn) => {
    const next = chain.then(async () => {
      raw.exec('BEGIN');
      try { const r = await fn(h); raw.exec('COMMIT'); return r; } catch (e) { raw.exec('ROLLBACK'); throw e; }
    });
    chain = next.catch(() => {});
    return next;
  };
  h.close = async () => raw.close();
  return h;
}

// ---------- Postgres ----------
export function toPg(sql) {
  let i = 0;
  let out = sql.replace(/\?/g, () => `$${++i}`);
  const m = out.match(/^\s*INSERT\s+INTO\s+(\w+)/i);
  if (m && SERIAL_TABLES.has(m[1].toLowerCase()) && !/\bRETURNING\b/i.test(out)) out += ' RETURNING id';
  return out;
}

async function pgDriver(databaseUrl, { Pool } = {}) {
  if (!Pool) {
    const pg = (await import('pg')).default;
    pg.types.setTypeParser(20, (v) => Number(v)); // COUNT(*) and BIGINT come back as numbers
    Pool = pg.Pool;
  }
  const pool = new Pool({ connectionString: databaseUrl, max: 5, ssl: /sslmode=require|render\.com/.test(databaseUrl) ? { rejectUnauthorized: false } : undefined });
  const wrap = (c) => ({
    dialect: 'postgres',
    async get(sql, ...p) { return (await c.query(toPg(sql), p)).rows[0]; },
    async all(sql, ...p) { return (await c.query(toPg(sql), p)).rows; },
    async run(sql, ...p) { const r = await c.query(toPg(sql), p); return { lastInsertRowid: r.rows?.[0]?.id ?? null, changes: r.rowCount }; },
  });
  await pool.query(SCHEMA_PG);
  for (const m of MIGRATIONS) { try { await pool.query(m.replace('ADD COLUMN', 'ADD COLUMN IF NOT EXISTS')); } catch { /* column exists */ } }
  const h = wrap(pool);
  h.tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await fn(wrap(client));
      await client.query('COMMIT');
      return r;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  };
  h.close = () => pool.end();
  return h;
}

// DATABASE_URL set -> Postgres; otherwise SQLite file in dataDir.
export async function openDb({ dataDir, databaseUrl, sqliteFile, pgPool } = {}) {
  if (databaseUrl) return pgDriver(databaseUrl, { Pool: pgPool });
  return sqliteDriver(dataDir, sqliteFile);
}

export { SCHEMA_SQLITE, SCHEMA_PG };
