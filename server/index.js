import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Store } from './store.js';
import { JobRunner } from './jobs.js';
import { createApp } from './app.js';
import { createLogger } from './lib/log.js';
import { createDemoProject } from './demo.js';
import { createFixtureTextProvider } from './providers/fixtureText.js';
import { createOpenAITextProvider } from './providers/openaiText.js';
import { createFixtureImageProvider, createPollinationsImageProvider } from './providers/images.js';
import { createYouTubeDataProvider, createFixtureYouTubeProvider } from './providers/youtube.js';
import { YouTubeService } from './youtube.js';

export function createProviders(config) {
  const text = config.textProvider === 'openai'
    ? createOpenAITextProvider(config.openai)
    : createFixtureTextProvider({ failSlots: config.fixtureFailSlots });
  const image = config.imageProvider === 'pollinations'
    ? createPollinationsImageProvider({ assetsDir: path.join(config.dataDir, 'assets') })
    : createFixtureImageProvider();
  const youtube = config.youtubeProvider === 'youtube' ? createYouTubeDataProvider(config.youtube) : createFixtureYouTubeProvider();
  return { text, image, youtube };
}

/** Wires everything together. Tests call this with injected providers and a temp data dir. */
export function createServer(config, overrides = {}) {
  const log = overrides.log || createLogger();
  const db = openDb(path.join(config.dataDir, 'createnova.db'));
  const store = new Store(db);
  const interrupted = store.interruptStaleJobs();
  if (interrupted) log.warn('marked interrupted jobs', { count: interrupted });
  if (config.seedDemo && store.listProjects().length === 0) createDemoProject(store);

  const providers = { ...createProviders(config), ...overrides.providers };
  const runner = new JobRunner({ store, textProvider: providers.text, imageProvider: providers.image, log, ...overrides.runner });
  const youtube = new YouTubeService({ provider: providers.youtube, store, dailyUnits: config.youtube.dailyUnits, log });
  const app = createApp({ store, runner, youtube, config, log, dataDir: config.dataDir });
  return { app, store, runner, youtube, db, log };
}
