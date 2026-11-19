// Seeds the TEST version: pretend admin (stands in for Brian), one pretend salesperson,
// one pretend job with sample PDFs. All addresses are @example.com. Nothing is emailed.
//   npm run seed-demo
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { now } from '../src/db.js';
import { createApp } from '../src/app.js';
import { makeDemoFiles } from './make-demo-files.js';

export const DEMO = {
  admin: { email: 'brian.demo@example.com', name: 'Brian (demo admin)' },
  sales: { email: 'sales1.demo@example.com', name: 'Sam Seller (demo salesperson)' },
  buyer: { email: 'buyer.demo@example.com', name: 'Pat Buyer', company: 'Example Capital Partners' },
  job: { name: 'Demo Job', project_name: 'Demo Studio Campus (pretend)', disclosing_party: 'Demo Holdings LLC', disclosing_state: 'Florida', folder_id: 'demo-job' },
};

export async function seed(config, ctx) {
  await makeDemoFiles(path.resolve(config.localStorageRoot));
  const { db, reindexJob } = ctx || await createApp(config);
  for (const [who, role] of [['admin', 'admin'], ['sales', 'sales']]) {
    const s = DEMO[who];
    if (!await db.get('SELECT id FROM staff WHERE email = ?', s.email)) {
      await db.run('INSERT INTO staff (email, name, role, created_at) VALUES (?,?,?,?)', s.email, s.name, role, now());
    }
  }
  let job = await db.get('SELECT * FROM jobs WHERE name = ?', DEMO.job.name);
  if (!job) {
    const v = await db.get('SELECT MAX(id) AS id FROM nda_versions');
    const j = DEMO.job;
    const r = await db.run('INSERT INTO jobs (name, project_name, disclosing_party, disclosing_state, folder_id, nda_version_id, active, created_at) VALUES (?,?,?,?,?,?,1,?)',
      j.name, j.project_name, j.disclosing_party, j.disclosing_state, j.folder_id, v.id, now());
    job = await db.get('SELECT * FROM jobs WHERE id = ?', r.lastInsertRowid);
  }
  const res = await reindexJob(job);
  return { job, indexed: res };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  if (config.storage !== 'local' || config.mail !== 'console') throw new Error('seed-demo is for the test version only (STORAGE=local, MAIL=console)');
  const out = await seed(config);
  console.log(`Seeded ${DEMO.job.name}: ${out.indexed.count} files indexed.`);
  console.log(`Admin (pretend Brian): ${DEMO.admin.email}\nSalesperson: ${DEMO.sales.email}\nPretend buyer: ${DEMO.buyer.email}`);
  console.log('Sign in at /staff/login; codes appear at /dev/outbox.');
  process.exit(0);
}
