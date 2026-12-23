import { loadConfig } from './config.js';
import { createServer } from './index.js';

const config = loadConfig();
const { app, log, runner, db } = createServer(config);
const server = app.listen(config.port, config.host, () => {
  log.info('CreateNova ready', { url: `http://${config.host}:${config.port}`, text: runner.textProvider.name, image: runner.imageProvider.name });
});

async function shutdown() {
  server.close();
  await Promise.all([...runner.running.values()]);
  db.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
