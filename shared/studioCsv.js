// Reads the "Table data.csv" that YouTube Studio exports from Analytics (Advanced mode, by Content). The creator
// downloads it themselves, so no account connection is needed. Columns are matched by name, case-insensitively,
// because Studio lets people add, remove and reorder metrics; anything unrecognised is ignored and reported.

export const MAX_CSV_BYTES = 2 * 1024 * 1024;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes, CRLF, a leading BOM. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
  return rows;
}

const COLUMNS = {
  videoId: ['content', 'video', 'video id'],
  title: ['video title', 'title'],
  publishedAt: ['video publish time', 'publish time'],
  views: ['views'],
  watchHours: ['watch time (hours)'],
  impressions: ['impressions'],
  ctr: ['impressions click-through rate (%)', 'impressions ctr (%)'],
  avgViewSeconds: ['average view duration']
};
export const METRICS = ['views', 'impressions', 'ctr', 'watchHours', 'avgViewSeconds'];

function number(v) {
  const t = String(v ?? '').trim().replace(/,/g, '').replace(/%$/, '');
  if (!t || t === '-' || t === '—') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

/** "0:04:12", "4:12" or plain seconds to seconds. */
export function durationSeconds(v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t));
  const m = t.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  return m ? (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) : NaN;
}

/**
 * Parses a Studio table export. Returns per-video rows plus which columns were recognised, which useful ones
 * were missing, and problems (rows skipped and why). The "Total" row is returned separately.
 */
export function parseStudioTable(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { rows: [], total: null, recognized: [], missing: Object.keys(COLUMNS), problems: ['The file is empty.'] };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const index = {};
  for (const [key, names] of Object.entries(COLUMNS)) {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) index[key] = i;
  }
  const recognized = Object.keys(index);
  const missing = Object.keys(COLUMNS).filter((k) => !(k in index));
  if (!('videoId' in index)) {
    return { rows: [], total: null, recognized, missing, problems: ['No "Content" (video id) column. Export the table grouped by Content.'] };
  }
  const out = [];
  const problems = [];
  let total = null;
  for (const [n, r] of rows.slice(1).entries()) {
    const id = (r[index.videoId] || '').trim();
    const rec = {
      title: index.title != null ? (r[index.title] || '').trim() : '',
      publishedAt: index.publishedAt != null ? (r[index.publishedAt] || '').trim() || null : null
    };
    for (const k of METRICS) {
      if (index[k] == null) { rec[k] = null; continue; }
      rec[k] = k === 'avgViewSeconds' ? durationSeconds(r[index[k]]) : number(r[index[k]]);
    }
    const bad = METRICS.filter((k) => Number.isNaN(rec[k]) || (rec[k] != null && rec[k] < 0));
    if (/^total$/i.test(id)) { if (!bad.length) total = rec; continue; }
    if (!VIDEO_ID.test(id)) { problems.push(`Row ${n + 2}: "${id.slice(0, 20)}" is not a video id`); continue; }
    if (bad.length) { problems.push(`Row ${n + 2}: unreadable ${bad.join(', ')}`); continue; }
    if (rec.ctr != null && rec.ctr > 100) { problems.push(`Row ${n + 2}: CTR over 100%`); continue; }
    for (const k of ['views', 'impressions']) if (rec[k] != null) rec[k] = Math.round(rec[k]);
    out.push({ videoId: id, ...rec });
  }
  return { rows: out, total, recognized, missing, problems };
}
