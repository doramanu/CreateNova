// The published video a project became, and dated snapshots of how it is doing: imported from a YouTube Studio
// CSV (here or on the Insights page) or typed in here.
import { api } from '../api.js';
import { h, mount, toast, icon, timeAgo } from '../dom.js';
import { watchUrl } from '/shared/youtube.js';
import { OUTCOMES } from '/shared/experiments.js';
import { WINDOW_HOURS, TRACK_HOURS } from '/shared/early.js';
import { SOURCE_LABEL } from './research.js';

const SOURCE = { 'studio-csv': 'Studio CSV', manual: 'Typed in', 'youtube-analytics': 'YouTube Analytics' };
const int = (n) => (n == null ? '–' : Math.round(n).toLocaleString());
const mmss = (s) => (s == null ? '–' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const shortDay = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const compact = (n) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const MAX_CSV = 2 * 1024 * 1024;

const SVG = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, String(v));
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/** A step of 1, 2, 2.5 or 5 times a power of ten, so the axis reads in round numbers. */
function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map((f) => f * p).find((x) => x >= raw);
}

/**
 * Views at each dated snapshot, as a line. Drawn only from real snapshots with a view count; returns null with
 * fewer than two, where a line would say nothing the table does not.
 */
function viewsChart(stats) {
  const pts = stats.filter((x) => x.views != null)
    .map((x) => ({ t: Date.parse(`${x.capturedOn}T00:00:00Z`), day: x.capturedOn, v: x.views }))
    .sort((a, b) => a.t - b.t || a.v - b.v);
  if (pts.length < 2) return null;
  const W = 440, H = 230, L = 54, R = 28, T = 14, B = 34;
  const top = Math.max(...pts.map((p) => p.v));
  const step = niceStep(top / 5);
  const n = Math.max(1, Math.ceil(top / step));
  const max = step * n;
  const t0 = pts[0].t, t1 = pts.at(-1).t;
  const x = (t) => (t1 === t0 ? (L + W - R) / 2 : L + ((t - t0) / (t1 - t0)) * (W - L - R));
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const days = [...new Set(pts.map((p) => p.day))];
  const shown = days.length <= 5 ? days : [0, 1, 2, 3, 4].map((i) => days[Math.round((i * (days.length - 1)) / 4)]);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(t1).toFixed(1)},${y(0)} L${x(t0).toFixed(1)},${y(0)} Z`;
  const first = pts[0], last = pts.at(-1);
  const label = `Line chart of views at ${pts.length} snapshots: ${int(first.v)} on ${shortDay(first.day)}, ${int(last.v)} on ${shortDay(last.day)}.`;
  return s('svg', { class: 'snap-chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label },
    s('defs', null, s('linearGradient', { id: 'snap-fill', x1: 0, y1: 0, x2: 0, y2: 1 },
      s('stop', { offset: '0%', class: 'snap-stop-top' }), s('stop', { offset: '100%', class: 'snap-stop-bottom' }))),
    Array.from({ length: n + 1 }, (_, i) => s('g', null,
      s('line', { class: 'snap-grid', x1: L, x2: W - R, y1: y(i * step), y2: y(i * step) }),
      s('text', { class: 'snap-tick', x: L - 8, y: y(i * step) + 4, 'text-anchor': 'end' }, compact(i * step)))),
    shown.map((d) => {
      const tx = x(Date.parse(`${d}T00:00:00Z`));
      return s('g', null,
        s('line', { class: 'snap-grid v', x1: tx, x2: tx, y1: T, y2: H - B }),
        s('text', { class: 'snap-tick', x: tx, y: H - B + 20, 'text-anchor': 'middle' }, shortDay(d)));
    }),
    s('text', { class: 'snap-axis', x: 12, y: (T + H - B) / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${(T + H - B) / 2})` }, 'Views'),
    s('path', { class: 'snap-area', d: area, fill: 'url(#snap-fill)' }),
    s('path', { class: 'snap-line', d: line }),
    pts.map((p) => s('circle', { class: 'snap-dot', cx: x(p.t), cy: y(p.v), r: 4.5 })));
}

const EARLY_ICON = { ahead: 'check-circle', usual: 'chart', behind: 'alert', learning: 'chart', waiting: 'eye', late: 'alert' };

/** This video's views over its first two days (solid) against the median of earlier uploads at each age (dashed). */
function earlyChart(read) {
  const own = read.curve, usual = read.usualCurve;
  if (own.length < 2) return null;
  const W = 440, H = 220, L = 54, R = 20, T = 14, B = 34;
  const top = Math.max(...own.map((p) => p.views), ...usual.map((p) => p.views), 1);
  const step = niceStep(top / 4);
  const n = Math.max(1, Math.ceil(top / step));
  const max = step * n;
  const x = (hh) => L + (hh / WINDOW_HOURS) * (W - L - R);
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const path = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.h).toFixed(1)},${y(p.views).toFixed(1)}`).join(' ');
  const last = own.at(-1);
  const label = `Line chart of views by hours since publishing: ${int(last.views)} at ${Math.round(last.h)} hours`
    + (read.usualAtCompare != null ? `, against a usual of ${int(read.usualAtCompare)} at the same age.` : '.');
  return s('svg', { class: 'snap-chart early-chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label },
    s('defs', null, s('linearGradient', { id: 'early-fill', x1: 0, y1: 0, x2: 0, y2: 1 },
      s('stop', { offset: '0%', class: 'snap-stop-top' }), s('stop', { offset: '100%', class: 'snap-stop-bottom' }))),
    Array.from({ length: n + 1 }, (_, i) => s('g', null,
      s('line', { class: 'snap-grid', x1: L, x2: W - R, y1: y(i * step), y2: y(i * step) }),
      s('text', { class: 'snap-tick', x: L - 8, y: y(i * step) + 4, 'text-anchor': 'end' }, compact(i * step)))),
    [0, 12, 24, 36, 48].map((hh) => s('text', { class: 'snap-tick', x: x(hh), y: H - B + 20, 'text-anchor': 'middle' }, `${hh}h`)),
    s('text', { class: 'snap-axis', x: 12, y: (T + H - B) / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${(T + H - B) / 2})` }, 'Views'),
    usual.length > 1 ? s('path', { class: 'early-usual', d: path(usual) }) : null,
    s('path', { class: 'snap-area', d: `${path(own)} L${x(last.h).toFixed(1)},${y(0)} L${x(0)},${y(0)} Z`, fill: 'url(#early-fill)' }),
    s('path', { class: 'snap-line', d: path(own) }),
    s('circle', { class: 'snap-dot', cx: x(last.h), cy: y(last.views), r: 5 }));
}

/** The "First 48 hours" card: fetched on its own so a slow YouTube read never holds up the rest of the page. */
function earlyCard(projectId) {
  const el = h('div', { class: 'card card-pad stack-sm early-card', 'aria-labelledby': 'early-h' });
  const head = (pill) => h('div', { class: 'row' }, h('h2', { id: 'early-h' }, `First ${WINDOW_HOURS} hours`), h('span', { class: 'spacer' }), pill);

  function paint(res) {
    const read = res.read;
    if (!res.video) {
      mount(el, head(null), h('p', { class: 'faint small' }, 'YouTube has no public video with that id, so its views can\'t be followed.'));
      return;
    }
    const demo = res.source === 'fixture';
    const chart = read.curve.length > 1 ? earlyChart(read) : null;
    const how = demo
      ? 'Demo data: a fictional channel with its uploads\' first-week views.'
      : `Read from the public view count, ${res.samples} time${res.samples === 1 ? '' : 's'}${res.lastSampleAt ? `, last ${timeAgo(res.lastSampleAt)}` : ''}. CreateNova reads it about hourly for ${TRACK_HOURS / 24} days after publishing while it is running (1 quota unit each). YouTube's policies allow public counts to be kept for 30 days, so your usual covers the last month's uploads.`;
    mount(el,
      head(h('span', { class: 'data-pill' }, SOURCE_LABEL[res.source] || res.source)),
      h('div', { class: `early-verdict ${read.verdict}` },
        h('span', { class: 'verdict-mark' }, icon(EARLY_ICON[read.verdict] || 'chart')),
        h('div', { class: 'verdict-text' }, h('strong', null, read.label), h('span', null, read.summary))),
      read.reasons.length ? h('ul', { class: 'early-reasons' }, read.reasons.map((x) => h('li', null, x))) : null,
      chart ? h('figure', { class: 'snap-figure' }, chart,
        h('figcaption', { class: 'faint small early-legend' },
          h('span', { class: 'key own' }), 'This video',
          read.usualCurve.length > 1 ? [h('span', { class: 'key usual' }), `Your usual (median of ${read.baseline.count})`] : null)) : null,
      read.verdict === 'learning'
        ? h('p', { class: 'faint small' }, 'Your usual builds up as CreateNova follows your uploads from their first hours: link each one on its Results page soon after publishing.')
        : null,
      res.sampleError ? h('p', { class: 'status err small' }, `The latest read failed: ${res.sampleError}`) : null,
      h('p', { class: 'faint small' }, how, ' The comparison and views an hour are calculated by CreateNova from view counts; they are not YouTube figures.'));
  }

  el.load = async () => {
    mount(el, head(null), h('div', { class: 'row muted small' }, h('span', { class: 'spinner' }), 'Reading views…'));
    try { paint(await api.earlyPerformance(projectId)); } catch (err) {
      mount(el, head(null), h('p', { class: 'status err small' }, err.message));
    }
  };
  return el;
}

/** Returns an element that renders itself; `onChange` runs after the project or its stats change. */
export function publishedCard(ctx, onChange) {
  const el = h('section', { class: 'published stack', 'aria-label': 'Published video' });
  const projectId = ctx.bundle.project.id;
  let importNote = null; // the last import's outcome, kept across repaints
  const early = earlyCard(projectId);
  if (ctx.bundle.project.publishedVideoId) early.load();

  async function link(value) {
    try {
      ctx.bundle = await api.setPublishedVideo(projectId, value || null);
      paint();
      if (ctx.bundle.project.publishedVideoId) early.load();
      await onChange?.();
      ctx.markSaved?.();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function addSnapshot(form) {
    const body = Object.fromEntries(Object.entries(form).map(([k, input]) => [k, input.value.trim()]));
    if (body.avgViewSeconds) {
      const m = body.avgViewSeconds.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
      body.avgViewSeconds = m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : body.avgViewSeconds;
    }
    try {
      const stat = await api.addStat(projectId, body);
      ctx.bundle.stats = [stat, ...ctx.bundle.stats.filter((x) => x.id !== stat.id)].sort((a, b) => b.capturedOn.localeCompare(a.capturedOn));
      paint();
      ctx.markSaved?.();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function removeSnapshot(snap) {
    try {
      await api.deleteStat(snap.id);
      ctx.bundle.stats = ctx.bundle.stats.filter((x) => x.id !== snap.id);
      paint();
      ctx.markSaved?.();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function importCsv(file, period) {
    if (!file) return;
    if (file.size > MAX_CSV) { toast('That file is larger than 2 MB. Export only the Content table.', { error: true }); return; }
    importNote = h('div', { class: 'row muted small' }, h('span', { class: 'spinner' }), 'Reading…');
    paint();
    try {
      const r = await api.importStudioCsv(file, { period });
      const mine = r.matched.some((x) => x.projectId === projectId);
      importNote = h('div', { class: `notice ${mine ? 'ok' : 'warn'}` },
        `${r.rows} video${r.rows === 1 ? '' : 's'} read; ${r.matched.length} matched to your projects and saved as "${r.period || 'no period'}" on ${r.capturedOn}.`,
        mine ? '' : ' None of the rows is this project\'s linked video.');
      const fresh = await api.project(projectId);
      ctx.bundle.stats = fresh.stats;
      paint();
      if (r.matched.length) ctx.markSaved?.();
    } catch (err) {
      importNote = h('div', { class: 'notice err' }, err.message);
      paint();
    }
  }

  // The video: the test's winning thumbnail and title stand in for it, labelled as such; CreateNova never fetches from YouTube.
  function videoTile(project) {
    const exp = ctx.bundle.experiments.find((e) => e.outcome && OUTCOMES[e.outcome].decisive);
    const arm = exp?.arms.find((a) => a.option === exp.winnerOption);
    const hasFile = arm && ctx.bundle.exports.some((m) => m.exportId === exp.exportId);
    return h('div', { class: 'pub-video' },
      hasFile
        ? h('img', { class: 'pub-thumb', src: `/api/exports/${exp.exportId}/files/${encodeURIComponent(arm.file)}`, alt: `Winning thumbnail from the test, option ${arm.option}`, loading: 'lazy' })
        : h('span', { class: 'pub-thumb placeholder', 'aria-hidden': 'true' }, icon('play', 'ico big')),
      h('div', { class: 'pub-info' },
        h('strong', null, arm ? arm.title : project.title),
        h('span', { class: 'faint small' }, arm ? `Test winner, option ${arm.option}` : 'Linked video'),
        h('span', { class: 'faint small mono' }, project.publishedVideoId)));
  }

  function paint() {
    const { project, stats } = ctx.bundle;
    const linked = Boolean(project.publishedVideoId);
    const input = h('input', { class: 'input', value: linked ? watchUrl(project.publishedVideoId) : '', placeholder: 'https://youtu.be/…',
      'aria-label': 'Published video link' });
    const linkRow = h('div', { class: 'row' }, input,
      h('button', { class: 'btn', type: 'button', onclick: () => link(input.value.trim()) }, linked ? 'Update' : 'Link'),
      linked ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => link(null) }, 'Unlink') : null);

    const videoCard = h('div', { class: 'card card-pad stack-sm pub-card' },
      h('div', { class: 'row' }, h('h2', null, 'Published video'), h('span', { class: 'spacer' }),
        linked ? h('a', { class: 'small pub-open', href: watchUrl(project.publishedVideoId), target: '_blank', rel: 'noopener noreferrer' }, 'Open on YouTube', icon('external')) : null),
      linked
        ? [videoTile(project), h('details', { class: 'pub-change' }, h('summary', { class: 'small' }, 'Change or unlink'), linkRow)]
        : [h('p', { class: 'faint small' }, 'Once the video is live, link it here to track how it does.'), linkRow]);

    const fileIn = h('input', { type: 'file', class: 'sr-only', accept: '.csv,text/csv', 'aria-label': 'Studio CSV to import',
      onchange: (e) => importCsv(e.target.files[0], periodIn.value.trim()) });
    const periodIn = h('input', { class: 'input small', value: 'Last 28 days', maxlength: 40, 'aria-label': 'Period the export covers' });
    const drop = h('label', { class: 'csv-drop',
      ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); },
      ondragleave: () => drop.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); importCsv(e.dataTransfer.files[0], periodIn.value.trim()); } },
    fileIn, icon('upload', 'ico csv-ico'), h('span', null, 'Drop a CSV or ', h('span', { class: 'csv-browse' }, 'browse files')));
    const importCard = h('div', { class: 'card card-pad stack-sm' },
      h('h2', null, 'Import Studio CSV'),
      drop,
      h('label', { class: 'row small csv-period' }, h('span', { class: 'muted' }, 'Period'), periodIn),
      importNote,
      h('p', { class: 'faint small' }, 'In Studio: Analytics → Advanced mode → Content → Export current view → Comma-separated values. Rows are matched to projects by their published video.'));

    const form = {
      capturedOn: h('input', { class: 'input small', type: 'date', 'aria-label': 'Snapshot date' }),
      period: h('input', { class: 'input small', placeholder: 'e.g. First 7 days', maxlength: 40, 'aria-label': 'Period' }),
      views: h('input', { class: 'input small', inputmode: 'numeric', 'aria-label': 'Views' }),
      impressions: h('input', { class: 'input small', inputmode: 'numeric', 'aria-label': 'Impressions' }),
      ctr: h('input', { class: 'input small', inputmode: 'decimal', placeholder: '%', 'aria-label': 'CTR (%)' }),
      watchHours: h('input', { class: 'input small', inputmode: 'decimal', 'aria-label': 'Watch hours' }),
      avgViewSeconds: h('input', { class: 'input small', placeholder: 'm:ss', 'aria-label': 'Average view duration' })
    };
    const chart = linked ? viewsChart(stats) : null;
    const snapCard = h('div', { class: 'card card-pad stack-sm snap-card' },
      h('div', { class: 'row' }, h('h2', null, 'View snapshots'), h('span', { class: 'spacer' }),
        stats.length ? h('span', { class: 'faint small' }, `${stats.length} dated snapshot${stats.length === 1 ? '' : 's'}`) : null),
      !linked ? h('p', { class: 'faint small' }, 'Link the published video above, then import a Studio CSV or type a snapshot in. Each is dated and keeps its source.')
        : [
          chart ? h('figure', { class: 'snap-figure' }, chart, h('figcaption', { class: 'faint small' }, 'Views at each snapshot, by the date it was taken')) : null,
          !chart && stats.length ? h('p', { class: 'faint small' }, 'The chart appears once there are two snapshots with a view count.') : null,
          stats.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'data snap-table' },
            h('thead', null, h('tr', null,
              ['Date', 'Views', h('abbr', { title: 'Impressions' }, 'Impr.'), 'CTR', h('abbr', { title: 'Watch hours' }, 'Watch h'), h('abbr', { title: 'Average view duration' }, 'Avg view')]
                .map((x, i) => h('th', { class: i ? 'num' : null }, x)),
              h('th', null, h('span', { class: 'sr-only' }, 'Delete')))),
            h('tbody', null, stats.map((x) => h('tr', null,
              h('td', null, h('span', { class: 'snap-day' }, x.capturedOn), h('span', { class: 'faint snap-src' }, `${x.period || '–'} · ${SOURCE[x.source] || x.source}`)),
              h('td', { class: 'num' }, int(x.views)), h('td', { class: 'num' }, int(x.impressions)), h('td', { class: 'num' }, x.ctr == null ? '–' : `${x.ctr}%`),
              h('td', { class: 'num' }, x.watchHours == null ? '–' : x.watchHours.toLocaleString()), h('td', { class: 'num' }, mmss(x.avgViewSeconds)),
              h('td', null, h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Delete snapshot of ${x.capturedOn}`, onclick: () => removeSnapshot(x) }, '×'))))))) : null,
          !stats.length ? h('p', { class: 'faint small' }, 'No snapshots yet. Import a Studio CSV above or on the ', h('a', { href: '#/insights' }, 'Insights'), ' page, or type one in.') : null,
          h('details', null, h('summary', { class: 'small' }, 'Type in a snapshot'),
            h('div', { class: 'stat-form' }, Object.entries(form).map(([k, inp]) => h('label', null, h('span', null, inp.getAttribute('aria-label')), inp)),
              h('button', { class: 'btn small primary', type: 'button', onclick: () => addSnapshot(form) }, 'Add')))]);

    mount(el, videoCard, linked ? early : null, importCard, snapCard);
  }

  paint();
  return el;
}
