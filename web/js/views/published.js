// The published video a project became, and dated snapshots of how it is doing: imported from a YouTube Studio
// CSV (on the Insights page) or typed in here.
import { api } from '../api.js';
import { h, mount, toast } from '../dom.js';
import { watchUrl } from '/shared/youtube.js';

const SOURCE = { 'studio-csv': 'Studio CSV', manual: 'Typed in' };
const int = (n) => (n == null ? '–' : Math.round(n).toLocaleString());
const mmss = (s) => (s == null ? '–' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

/** Returns an element that renders itself; `onChange` runs after the project or its stats change. */
export function publishedCard(ctx, onChange) {
  const el = h('section', { class: 'card card-pad stack-sm', 'aria-label': 'Published video' });
  const projectId = ctx.bundle.project.id;

  async function link(value) {
    try {
      ctx.bundle = await api.setPublishedVideo(projectId, value || null);
      paint();
      onChange?.();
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
      ctx.bundle.stats = [stat, ...ctx.bundle.stats.filter((s) => s.id !== stat.id)].sort((a, b) => b.capturedOn.localeCompare(a.capturedOn));
      paint();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function removeSnapshot(s) {
    try {
      await api.deleteStat(s.id);
      ctx.bundle.stats = ctx.bundle.stats.filter((x) => x.id !== s.id);
      paint();
    } catch (err) { toast(err.message, { error: true }); }
  }

  function paint() {
    const { project, stats } = ctx.bundle;
    const input = h('input', { class: 'input', value: project.publishedVideoId ? watchUrl(project.publishedVideoId) : '', placeholder: 'https://youtu.be/…',
      'aria-label': 'Published video link' });
    const form = {
      capturedOn: h('input', { class: 'input small', type: 'date', 'aria-label': 'Snapshot date' }),
      period: h('input', { class: 'input small', placeholder: 'e.g. First 7 days', maxlength: 40, 'aria-label': 'Period' }),
      views: h('input', { class: 'input small', inputmode: 'numeric', 'aria-label': 'Views' }),
      impressions: h('input', { class: 'input small', inputmode: 'numeric', 'aria-label': 'Impressions' }),
      ctr: h('input', { class: 'input small', inputmode: 'decimal', placeholder: '%', 'aria-label': 'CTR (%)' }),
      watchHours: h('input', { class: 'input small', inputmode: 'decimal', 'aria-label': 'Watch hours' }),
      avgViewSeconds: h('input', { class: 'input small', placeholder: 'm:ss', 'aria-label': 'Average view duration' })
    };
    mount(el,
      h('div', { class: 'row' }, h('h2', null, 'Published video'), h('span', { class: 'spacer' }),
        project.publishedVideoId ? h('a', { class: 'small', href: watchUrl(project.publishedVideoId), target: '_blank', rel: 'noopener noreferrer' }, 'Open on YouTube') : null),
      h('div', { class: 'row' }, input,
        h('button', { class: 'btn', type: 'button', onclick: () => link(input.value.trim()) }, project.publishedVideoId ? 'Update' : 'Link'),
        project.publishedVideoId ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => link(null) }, 'Unlink') : null),
      project.publishedVideoId
        ? [
          h('p', { class: 'faint small' }, 'Import numbers from a Studio CSV on the ', h('a', { href: '#/insights' }, 'Insights'), ' page, or type a snapshot in. Each is dated and keeps its source.'),
          stats.length ? h('table', { class: 'data' },
            h('thead', null, h('tr', null, ['Date', 'Period', 'Source', 'Views', 'Impressions', 'CTR', 'Watch h', 'Avg view', ''].map((x, i) => h('th', { class: i > 2 && i < 8 ? 'num' : null }, x)))),
            h('tbody', null, stats.map((s) => h('tr', null,
              h('td', null, s.capturedOn), h('td', null, s.period || '–'), h('td', { class: 'faint' }, SOURCE[s.source] || s.source),
              h('td', { class: 'num' }, int(s.views)), h('td', { class: 'num' }, int(s.impressions)), h('td', { class: 'num' }, s.ctr == null ? '–' : `${s.ctr}%`),
              h('td', { class: 'num' }, s.watchHours == null ? '–' : s.watchHours.toLocaleString()), h('td', { class: 'num' }, mmss(s.avgViewSeconds)),
              h('td', null, h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Delete snapshot of ${s.capturedOn}`, onclick: () => removeSnapshot(s) }, '×')))))) : null,
          h('details', null, h('summary', { class: 'small' }, 'Type in a snapshot'),
            h('div', { class: 'stat-form' }, Object.entries(form).map(([k, input]) => h('label', null, h('span', null, input.getAttribute('aria-label')), input)),
              h('button', { class: 'btn small primary', type: 'button', onclick: () => addSnapshot(form) }, 'Add')))]
        : h('p', { class: 'faint small' }, 'Once the video is live, link it here to track how it does.'));
  }

  paint();
  return el;
}
