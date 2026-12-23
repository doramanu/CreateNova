import path from 'node:path';

export function loadConfig(env = process.env) {
  const hasOpenAI = Boolean(env.OPENAI_API_KEY);
  return {
    port: Number(env.PORT) || 3000,
    host: env.HOST || '127.0.0.1',
    dataDir: path.resolve(env.DATA_DIR || 'data'),
    // Demo mode is the default: deterministic fixtures, no keys, no network.
    textProvider: env.TEXT_PROVIDER || (hasOpenAI ? 'openai' : 'fixture'),
    imageProvider: env.IMAGE_PROVIDER || 'fixture',
    openai: {
      apiKey: env.OPENAI_API_KEY || '',
      model: env.OPENAI_MODEL || 'gpt-4o-mini',
      baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1'
    },
    // Comma-separated slots (0-2) the fixture provider fails on, to rehearse partial failures.
    fixtureFailSlots: (env.FIXTURE_FAIL_SLOTS || '').split(',').filter(Boolean).map(Number),
    seedDemo: env.SEED_DEMO !== 'false',
    generateLimitPerHour: Number(env.GENERATE_LIMIT_PER_HOUR) || 60
  };
}
