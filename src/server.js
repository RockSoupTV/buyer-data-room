// Start script: node src/server.js (npm start).
import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { setBanner } from './views.js';

const config = loadConfig();
if (config.mail === 'console' || config.storage === 'local') {
  setBanner(`TEST VERSION: ${config.mail === 'console' ? 'no real emails (see /dev/outbox)' : 'real email ON'} · ${config.storage === 'local' ? 'mock Drive on local disk' : 'Google Drive'}`);
}
const { app, reindexAll, sweepExpired } = await createApp(config);

const server = app.listen(config.port, () => {
  console.log(`Data room listening on ${config.baseUrl} (storage=${config.storage}, mail=${config.mail}, db=${config.databaseUrl ? 'postgres' : 'sqlite'})`);
});

// Re-read every job folder every few minutes, and drop Drive shares on expired rooms.
const tick = async () => {
  try { await reindexAll(); await sweepExpired(); } catch (e) { console.error('background job failed:', e.message); }
};
setTimeout(tick, 2000);
const timer = setInterval(tick, Math.max(1, config.indexIntervalMin) * 60000);

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { clearInterval(timer); server.close(() => process.exit(0)); });
