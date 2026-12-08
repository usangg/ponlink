import path from 'node:path';
import { loadEnv, readConfig } from './config.js';
import { Store } from './store.js';
import { Poller } from './poller.js';
import { createApp } from './app.js';
import { liveAdapter } from './snmp.js';
import { createDemoAdapter, demoDevices } from './demo.js';

loadEnv();
const config = readConfig();

const dataFile = config.demo ? null : path.resolve(config.dataDir, 'devices.json');
const store = new Store(dataFile, {
  seed: config.demo ? demoDevices() : undefined,
});
const adapter = config.demo
  ? createDemoAdapter({ historyPoints: config.historyPoints })
  : liveAdapter;
const poller = new Poller(store, { adapter, historyPoints: config.historyPoints });

poller.start();

const app = createApp({
  store,
  poller,
  adapter,
  demo: config.demo,
  auth: config.auth,
});

const server = app.listen(config.port, config.host, () => {
  const where = `http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`;
  console.log(`ponlink ${config.demo ? '[DEMO]' : ''} → ${where}`);
  if (config.demo) console.log('демо-данные: реальный SNMP не опрашивается');
  if (config.auth) console.log(`basic auth: пользователь "${config.auth.username}"`);
  if (!config.demo) console.log(`конфиг: ${dataFile}`);
});

server.on('error', (error) => {
  console.error('[ponlink] не удалось запустить сервер:', error.message);
  process.exitCode = 1;
});

function shutdown(signal) {
  console.log(`\nponlink: ${signal}, останавливаюсь…`);
  poller.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (error) => {
  console.error('[ponlink] unhandled rejection:', error);
});
