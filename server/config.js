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
    // IMAGE_PROVIDER=openai: backgrounds from OpenAI's image API with OPENAI_API_KEY (billed to that key).
    openaiImage: {
      model: env.OPENAI_IMAGE_MODEL || 'gpt-image-2',
      size: env.OPENAI_IMAGE_SIZE || '1536x1024',
      quality: env.OPENAI_IMAGE_QUALITY || 'medium'
    },
    // IMAGE_PROVIDER=pollinations: the free tier allows one image every 45 seconds per network.
    pollinationsIntervalMs: env.POLLINATIONS_INTERVAL_MS != null && env.POLLINATIONS_INTERVAL_MS !== '' ? Math.max(0, Number(env.POLLINATIONS_INTERVAL_MS) || 0) : 46_000,
    openai: {
      apiKey: env.OPENAI_API_KEY || '',
      model: env.OPENAI_MODEL || 'gpt-4o-mini',
      baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com/v1'
    },
    // Research board metadata: the documented YouTube Data API with a key, demo fixtures without one.
    youtubeProvider: env.YOUTUBE_PROVIDER || (env.YOUTUBE_API_KEY ? 'youtube' : 'fixture'),
    youtube: {
      apiKey: env.YOUTUBE_API_KEY || '',
      baseUrl: env.YOUTUBE_BASE_URL || 'https://www.googleapis.com/youtube/v3',
      // Local budget, below YouTube's default 10,000 units a day, so research can't starve other uses of the key.
      dailyUnits: Number(env.YOUTUBE_DAILY_UNITS) || 2000,
      // With accounts on, each account may spend at most this much of the daily budget, so one can't use up
      // everyone's day. A quarter of it by default (four new search phrases). Without accounts there is one user.
      accountUnits: env.YOUTUBE_ACCOUNT_UNITS != null && env.YOUTUBE_ACCOUNT_UNITS !== ''
        ? Math.max(0, Number(env.YOUTUBE_ACCOUNT_UNITS) || 0)
        : env.AUTH === 'on' ? Math.floor((Number(env.YOUTUBE_DAILY_UNITS) || 2000) / 4) : 0
    },
    // YouTube Analytics through Google sign-in (read-only). Off unless a client is configured; the refresh token is
    // sealed with GOOGLE_TOKEN_KEY (32 random bytes, base64 or hex). The redirect URI must match the one registered.
    google: {
      clientId: env.GOOGLE_CLIENT_ID || '',
      clientSecret: env.GOOGLE_CLIENT_SECRET || '',
      tokenKey: env.GOOGLE_TOKEN_KEY || '',
      redirectUri: env.GOOGLE_REDIRECT_URI || '',
      urls: Object.fromEntries(Object.entries({ auth: env.GOOGLE_AUTH_URL, token: env.GOOGLE_TOKEN_URL, revoke: env.GOOGLE_REVOKE_URL,
        data: env.GOOGLE_DATA_URL, analytics: env.GOOGLE_ANALYTICS_URL }).filter(([, v]) => v))
    },
    // How often linked videos in their first three days get their public view count read (0 turns it off).
    earlySampleMinutes: env.EARLY_SAMPLE_MINUTES == null || env.EARLY_SAMPLE_MINUTES === '' ? 15 : Math.max(0, Number(env.EARLY_SAMPLE_MINUTES) || 0),
    // Comma-separated slots (0-2) the fixture provider fails on, to rehearse partial failures.
    fixtureFailSlots: (env.FIXTURE_FAIL_SLOTS || '').split(',').filter(Boolean).map(Number),
    seedDemo: env.SEED_DEMO !== 'false',
    // Named on the privacy policy (/privacy). A contact is required once the YouTube Analytics connection is configured.
    privacy: { operator: (env.OPERATOR_NAME || '').trim(), contact: (env.PRIVACY_CONTACT || '').trim() },
    // Accounts. Off: a single-user local app (only answers to localhost). On: sign-in, per-account data.
    auth: env.AUTH === 'on',
    signup: ['open', 'invite', 'closed'].includes(env.SIGNUP) ? env.SIGNUP : 'invite',
    inviteCode: env.INVITE_CODE || '',
    secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : env.AUTH === 'on' && env.NODE_ENV === 'production',
    trustProxy: env.TRUST_PROXY ? (/^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY) : false,
    checkHost: env.CHECK_HOST !== 'false',
    allowedHosts: (env.ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
    authAttemptsPer15Min: Number(env.AUTH_ATTEMPTS_PER_15_MIN) || 20,
    generateLimitPerHour: Number(env.GENERATE_LIMIT_PER_HOUR) || 60
  };
}
