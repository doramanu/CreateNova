// Google OAuth and the read-only YouTube calls a connected account allows: the authorization-code flow with
// PKCE, token refresh and revocation, the creator's own channel and uploads (Data API with their token) and
// per-video daily numbers from the YouTube Analytics API (reports.query). Only documented endpoints; nothing is
// written to YouTube. Every URL can be pointed elsewhere, which is how the tests stub Google.

import { ProviderError } from '../lib/errors.js';

export const SCOPES = [
  'https://www.googleapis.com/auth/yt-analytics.readonly', // views, watch time and view duration per video
  'https://www.googleapis.com/auth/youtube.readonly'       // the channel's own uploads, to match them to projects
];
export const ANALYTICS_METRICS = ['views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage'];

export const GOOGLE_URLS = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  data: 'https://www.googleapis.com/youtube/v3',
  analytics: 'https://youtubeanalytics.googleapis.com/v2'
};

export function createGoogleClient({ clientId, clientSecret, redirectUri, urls = {}, fetchImpl = fetch, timeoutMs = 15_000 }) {
  const u = { ...GOOGLE_URLS, ...urls };

  async function send(url, init = {}) {
    let res;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json', ...init.headers } });
    } catch (err) {
      throw new ProviderError(`Google didn't respond (${err.name === 'TimeoutError' ? 'timed out' : 'network error'}).`, { code: 'google_unavailable', retryable: true });
    }
    const body = await res.json().catch(() => null);
    if (res.ok) return body || {};
    const reason = body?.error?.errors?.[0]?.reason || (typeof body?.error === 'string' ? body.error : '') || '';
    if (reason === 'invalid_grant') throw new ProviderError('Google says this connection was removed or has expired. Connect again to keep syncing.', { code: 'google_revoked' });
    if (['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded'].includes(reason)) throw new ProviderError('The YouTube quota for today is used up. Syncing resumes tomorrow.', { code: 'quota_exceeded' });
    if (res.status === 401) throw new ProviderError('Google refused the access token.', { code: 'google_unauthorized' });
    if (res.status === 403) throw new ProviderError('Google refused the request. Check the client has the YouTube Analytics and YouTube Data APIs enabled.', { code: 'google_forbidden' });
    throw new ProviderError(`Google returned ${res.status}.`, { code: 'google_unavailable', retryable: res.status >= 500 });
  }

  const form = (fields) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
  const withParams = (base, params) => { const url = new URL(base); for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v); return url; };

  return {
    configured: Boolean(clientId && clientSecret),

    /** Where to send the creator: Google's consent screen, read-only scopes, offline access for a refresh token. */
    authUrl({ state, challenge }) {
      return withParams(u.auth, {
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '),
        access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state, code_challenge: challenge, code_challenge_method: 'S256'
      }).toString();
    },

    async exchange(code, verifier) {
      const t = await send(u.token, form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri }));
      return { accessToken: t.access_token, refreshToken: t.refresh_token || null, scopes: String(t.scope || '').split(/\s+/).filter(Boolean) };
    },

    async refresh(refreshToken) {
      const t = await send(u.token, form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }));
      return t.access_token;
    },

    /** Revokes at Google. A token Google already forgot counts as revoked. */
    async revoke(token) {
      try { await send(u.revoke, form({ token })); } catch (err) { if (err.code !== 'google_revoked' && !/400/.test(err.message)) throw err; }
    },

    /** The signed-in account's channel: id, title and uploads playlist (channels.list mine=true, 1 unit). */
    async myChannel(accessToken) {
      const c = (await send(withParams(`${u.data}/channels`, { part: 'snippet,contentDetails', mine: 'true' }), bearer(accessToken))).items?.[0];
      return c ? { channelId: c.id, title: c.snippet?.title || '', uploads: c.contentDetails?.relatedPlaylists?.uploads || null } : null;
    },

    /** The latest uploads in a playlist with their publish times (playlistItems.list, 1 unit). */
    async recentUploads(accessToken, playlistId, max = 12) {
      const body = await send(withParams(`${u.data}/playlistItems`, { part: 'snippet,contentDetails', playlistId, maxResults: String(max) }), bearer(accessToken));
      return (body.items || []).map((i) => ({ videoId: i.contentDetails?.videoId, title: i.snippet?.title || '', publishedAt: i.contentDetails?.videoPublishedAt || i.snippet?.publishedAt }))
        .filter((v) => v.videoId && v.publishedAt);
    },

    /** Which of these videos still exist (videos.list, 1 unit per 50 ids): stored data for deleted videos must go. */
    async existing(accessToken, ids) {
      const found = new Set();
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const body = await send(withParams(`${u.data}/videos`, { part: 'id', id: batch.join(','), maxResults: String(batch.length) }), bearer(accessToken));
        for (const item of body.items || []) found.add(item.id);
      }
      return found;
    },

    /** One video's numbers per day (Pacific-time days, as YouTube reports them). */
    async dailyNumbers(accessToken, videoId, startDate, endDate) {
      const body = await send(withParams(`${u.analytics}/reports`, {
        ids: 'channel==MINE', startDate, endDate, metrics: ANALYTICS_METRICS.join(','), dimensions: 'day', filters: `video==${videoId}`, sort: 'day'
      }), bearer(accessToken));
      const cols = (body.columnHeaders || []).map((c) => c.name);
      const at = (row, name) => row[cols.indexOf(name)];
      return (body.rows || []).map((r) => ({ day: at(r, 'day'), views: at(r, 'views') ?? 0, minutes: at(r, 'estimatedMinutesWatched') ?? 0,
        avgViewSeconds: at(r, 'averageViewDuration') ?? null, avgViewPercent: at(r, 'averageViewPercentage') ?? null }));
    }
  };
}
