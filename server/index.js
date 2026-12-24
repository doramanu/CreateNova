import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Store } from './store.js';
import { JobRunner } from './jobs.js';
import { createApp } from './app.js';
import { createLogger } from './lib/log.js';
import { createDemoProject } from './demo.js';
import { LOCAL_USER_ID } from './db.js';
import { createFixtureTextProvider } from './providers/fixtureText.js';
import { createOpenAITextProvider } from './providers/openaiText.js';
import { createFixtureImageProvider, createPollinationsImageProvider, createOpenAIImageProvider } from './providers/images.js';
import { createYouTubeDataProvider, createFixtureYouTubeProvider } from './providers/youtube.js';
import { YouTubeService } from './youtube.js';
import { EarlyTracker } from './early.js';
import { AnalyticsConnection } from './analyticsConnection.js';
import { Retention } from './retention.js';
import { createGoogleClient } from './providers/google.js';
import { parseKey } from './lib/secretBox.js';

export function createProviders(config) {
  const text = config.textProvider === 'openai'
    ? createOpenAITextProvider(config.openai)
    : createFixtureTextProvider({ failSlots: config.fixtureFailSlots });
  const assetsDir = path.join(config.dataDir, 'assets');
  const image = config.imageProvider === 'pollinations'
    ? createPollinationsImageProvider({ assetsDir, minIntervalMs: config.pollinationsIntervalMs })
    : config.imageProvider === 'openai'
      ? createOpenAIImageProvider({ apiKey: config.openai.apiKey, baseUrl: config.openai.baseUrl, ...config.openaiImage, assetsDir })
      : createFixtureImageProvider();
  const youtube = config.youtubeProvider === 'youtube' ? createYouTubeDataProvider(config.youtube) : createFixtureYouTubeProvider();
  return { text, image, youtube };
}

/** Wires everything together. Tests call this with injected providers and a temp data dir. */
/** Settings that would leave a shared deployment open are refused at startup, not discovered later. */
export function checkConfig(config) {
  const problems = [];
  if (!['fixture', 'pollinations', 'openai'].includes(config.imageProvider)) problems.push(`IMAGE_PROVIDER=${config.imageProvider} is not one of fixture, pollinations, openai`);
  if (config.imageProvider === 'openai' && !config.openai?.apiKey) problems.push('IMAGE_PROVIDER=openai needs OPENAI_API_KEY');
  if (config.auth && config.signup === 'invite' && config.inviteCode.length < 12) problems.push('AUTH=on with SIGNUP=invite needs an INVITE_CODE of at least 12 characters');
  if (!config.auth && !['127.0.0.1', 'localhost', '::1'].includes(config.host) && !config.allowedHosts.length && config.checkHost) {
    problems.push(`HOST=${config.host} without AUTH=on: other machines would be refused anyway. Set AUTH=on for a shared deployment, or ALLOWED_HOSTS for a trusted network`);
  }
  if (config.google?.clientId) {
    if (!config.google.clientSecret) problems.push('GOOGLE_CLIENT_ID needs GOOGLE_CLIENT_SECRET');
    if (!config.privacy?.contact) problems.push('GOOGLE_CLIENT_ID needs PRIVACY_CONTACT: an email address or web page for privacy questions, shown on /privacy (YouTube\'s policies require one)');
    if (!parseKey(config.google.tokenKey)) problems.push('GOOGLE_CLIENT_ID needs GOOGLE_TOKEN_KEY: 32 random bytes as base64 or hex (for example: openssl rand -base64 32)');
  }
  return problems;
}

export function createServer(config, overrides = {}) {
  const log = overrides.log || createLogger();
  const problems = checkConfig(config).filter((p) => config.auth || !p.startsWith('HOST='));
  if (problems.length) throw new Error(`Configuration: ${problems.join('; ')}`);
  for (const p of checkConfig(config).filter((x) => x.startsWith('HOST='))) log.warn(p);
  const db = openDb(path.join(config.dataDir, 'createnova.db'));
  const store = new Store(db);
  const interrupted = store.interruptStaleJobs();
  if (interrupted) log.warn('marked interrupted jobs', { count: interrupted });
  // Accounts get their own demo project when they sign up; the local user gets one on first start only, so a
  // creator who deleted everything doesn't find the demo back after a restart.
  if (config.seedDemo && !config.auth && db.created && store.listProjects(LOCAL_USER_ID).length === 0) createDemoProject(store, LOCAL_USER_ID, { assetsDir: path.join(config.dataDir, 'assets') });
  const expired = store.deleteExpiredSessions();
  if (expired) log.info('expired sessions removed', { count: expired });

  const providers = { ...createProviders(config), ...overrides.providers };
  const runner = new JobRunner({ store, textProvider: providers.text, imageProvider: providers.image, log, ...overrides.runner });
  const youtube = new YouTubeService({ provider: providers.youtube, store, dailyUnits: config.youtube.dailyUnits, accountUnits: config.youtube.accountUnits, log });
  const early = new EarlyTracker({ store, youtube, log });
  const retention = new Retention({ store, youtube, log, dataDir: config.dataDir });
  const g = config.google || {};
  const redirectUri = g.redirectUri || `http://${['0.0.0.0', '::'].includes(config.host) ? 'localhost' : config.host}:${config.port}/api/google/callback`;
  const connection = new AnalyticsConnection({ store, log, key: parseKey(g.tokenKey),
    client: overrides.google || createGoogleClient({ clientId: g.clientId, clientSecret: g.clientSecret, redirectUri, urls: g.urls }) });
  const app = createApp({ store, runner, youtube, config, log, dataDir: config.dataDir, early, connection });
  return { app, store, runner, youtube, early, connection, retention, db, log };
}
