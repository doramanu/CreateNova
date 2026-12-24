// YouTube identifiers and formats. Shared by the browser (instant validation) and the server.
// Only documented URL shapes are recognised; anything else is rejected rather than guessed.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE = /^@[A-Za-z0-9._-]{3,30}$/;
const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);

/** "https://youtu.be/abc", ".../watch?v=abc", ".../shorts/abc", ".../embed/abc", ".../live/abc" or a bare id -> id, else null. */
export function parseVideoRef(input) {
  const value = String(input ?? '').trim();
  if (VIDEO_ID.test(value)) return value;
  let url;
  try { url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const id = url.pathname.split('/')[1];
    return VIDEO_ID.test(id) ? id : null;
  }
  if (!YT_HOSTS.has(host)) return null;
  if (url.pathname === '/watch') {
    const id = url.searchParams.get('v');
    return VIDEO_ID.test(id || '') ? id : null;
  }
  const m = url.pathname.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/);
  return m && VIDEO_ID.test(m[2]) ? m[2] : null;
}

/** "@handle", "youtube.com/@handle", "youtube.com/channel/UC…" -> { handle } or { channelId }, else null. */
export function parseChannelRef(input) {
  const value = String(input ?? '').trim();
  if (HANDLE.test(value)) return { handle: value.toLowerCase() };
  if (CHANNEL_ID.test(value)) return { channelId: value };
  let url;
  try { url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`); } catch { return null; }
  if (!YT_HOSTS.has(url.hostname.toLowerCase())) return null;
  const [rawFirst, second] = url.pathname.split('/').filter(Boolean);
  let first = rawFirst;
  try { first = rawFirst && decodeURIComponent(rawFirst); } catch { return null; } // "%E0" is not a handle
  if (first && HANDLE.test(first)) return { handle: first.toLowerCase() };
  if (first === 'channel' && CHANNEL_ID.test(second || '')) return { channelId: second };
  return null;
}

export function watchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

/** ISO 8601 durations as the Data API returns them ("PT1H2M3S", "P1DT2H") -> seconds, else null. */
export function parseIsoDuration(value) {
  const m = String(value ?? '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m || !/\d/.test(value)) return null;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

/** 1234567 -> "1.2M", 45200 -> "45K". */
export function compactCount(n) {
  if (n == null || !Number.isFinite(Number(n))) return '';
  const v = Number(n);
  if (v >= 1e9) return `${(v / 1e9).toFixed(v >= 1e10 ? 0 : 1).replace(/\.0$/, '')}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(v);
}
