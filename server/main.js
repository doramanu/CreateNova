import { loadConfig } from './config.js';
import { createServer } from './index.js';

const config = loadConfig();
const { app, log, runner, db, early, connection, retention } = createServer(config);
// Public view counts for linked videos in their first three days, read hourly while the server runs.
const stopSampling = config.earlySampleMinutes > 0 ? early.start(config.earlySampleMinutes * 60 * 1000) : () => {};
// The connected YouTube Analytics accounts, synced daily (only when a Google client is configured).
const stopSync = connection.startDaily();
// YouTube's 30-day rule: research-board details refreshed before day 30 or cleared, old cached responses deleted.
const stopRetention = retention.start();
const server = app.listen(config.port, config.host, () => {
  log.info('CreateNova ready', { url: `http://${config.host}:${config.port}`, text: runner.textProvider.name, image: runner.imageProvider.name });
});

async function shutdown() {
  stopSampling();
  stopSync();
  stopRetention();
  server.close();
  await Promise.all([...runner.running.values()]);
  db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// A last resort: a background promise nobody awaited must not take the server down for every user.
// Request errors never reach here (Express 5 handles them); this is logged so the cause gets fixed.
process.on('unhandledRejection', (err) => {
  log.error('unhandled rejection', { error: err?.message ?? String(err), stack: err?.stack?.split('\n').slice(0, 4).join(' | ') });
});
