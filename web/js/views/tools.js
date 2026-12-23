// The original CreateNova quick tools, kept for one-off use outside a project.
import { api } from '../api.js';
import { h, mount, toast, timeAgo, icon } from '../dom.js';
import { scoreTitle } from '/shared/titleScore.js';
import { clusterPhrases } from '/shared/keywords.js';
import { compactCount } from '/shared/youtube.js';
import { SMALL_CHANNEL } from '/shared/demand.js';
import { SOURCE_LABEL } from './research.js';
import { ideaDialog } from './radar.js';

const VERDICT_ICON = { opening: 'check-circle', mixed: 'alert', crowded: 'x', thin: 'search' };
const age = (days) => (days == null ? '–' : days < 60 ? `${Math.round(days)} d` : days < 730 ? `${Math.round(days / 30.4)} mo` : `${+(days / 365).toFixed(1)} yr`);
const SIZE_TEXT = { small: 'small', mid: 'mid', large: 'large', unknown: 'hidden' };

function fetchYouTubeSuggest(query) {
  return new Promise((resolve, reject) => {
    const callbackName = `ytSuggest_${Date.now()}`;
    const script = document.createElement('script');
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      delete window[callbackName];
      script.remove();
      fn(value);
    };
    window[callbackName] = (data) => {
      const list = (data?.[1] || []).map((item) => (Array.isArray(item) ? item[0] : item)).filter((x) => typeof x === 'string');
      finish(list.length ? resolve : reject, list.length ? list : new Error('No suggestions'));
    };
    const timer = setTimeout(() => finish(reject, new Error('Timed out')), 4000);
    script.onerror = () => finish(reject, new Error('Request failed'));
    script.src = `https://suggestqueries.google.com/complete/search?client=youtube&ds=yt&q=${encodeURIComponent(query)}&jsonp=${callbackName}`;
    document.body.append(script);
  });
}

async function fetchWikipediaRelated(query) {
  const res = await fetch(`https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=12&namespace=0&format=json&origin=*`);
  if (!res.ok) throw new Error('Related topics unavailable');
  const list = (await res.json())[1] || [];
  if (!list.length) throw new Error('No related topics');
  return list;
}

export async function render(ctx) {
  // ---- title scorer ----
  const titleIn = h('input', { class: 'input', maxlength: 100, placeholder: '5 Mic Mistakes Beginners Make' });
  const kwIn = h('input', { class: 'input', placeholder: 'mic setup' });
  const scoreOut = h('div', { 'aria-live': 'polite' });
  const runScore = () => {
    if (!titleIn.value.trim()) { mount(scoreOut, h('p', { class: 'status err' }, 'Enter a title first.')); return; }
    const r = scoreTitle(titleIn.value, kwIn.value.trim());
    const colour = r.score >= 70 ? 'var(--ok)' : r.score >= 40 ? '#d97706' : 'var(--err)';
    mount(scoreOut,
      h('div', { class: 'row', style: { margin: '10px 0' } },
        h('div', { class: 'score' }, h('b', null, r.score), h('span', { class: 'faint' }, '/100')),
        h('div', { class: 'meter' }, h('div', { style: { width: `${r.score}%`, background: colour } }))),
      r.checks.map((c) => h('div', { class: 'check-row' }, h('span', { class: `mark ${c.pass ? 'pass' : 'fail'}`, 'aria-label': c.pass ? 'pass' : 'not met' }, c.pass ? '✓' : '–'),
        h('div', null, h('strong', null, c.label), h('div', { class: 'muted small' }, c.tip)))));
  };

  // ---- keyword ideas ----
  const topicIn = h('input', { class: 'input', placeholder: 'budget microphone' });
  const kwOut = h('div', { 'aria-live': 'polite' });
  const kwBtn = h('button', { class: 'btn primary', type: 'button' }, 'Find ideas');
  const runKeywords = async () => {
    const q = topicIn.value.trim();
    if (!q) { mount(kwOut, h('p', { class: 'status err' }, 'Enter a topic first.')); return; }
    kwBtn.disabled = true;
    mount(kwOut, h('span', { class: 'spinner' }));
    let source = 'YouTube search suggestions';
    try {
      let items;
      try { items = await fetchYouTubeSuggest(q); } catch { items = await fetchWikipediaRelated(q); source = 'Related Wikipedia topics (YouTube suggestions unavailable)'; }
      const chip = (item) => h('button', { type: 'button', title: `Check the competition for "${item}"`, onclick: () => checkPhrase(item) }, item);
      mount(kwOut,
        h('p', { class: 'faint small', style: { margin: '10px 0 6px' } }, `Source: ${source}. Grouped by what the viewer seems to want. These are phrasing ideas, not search volumes. Click one to check its competition.`),
        h('div', { class: 'stack-sm' }, clusterPhrases(q, items).map((g) => h('div', { class: 'kw-group' },
          h('div', { class: 'small', style: { fontWeight: 600 } }, g.label, h('span', { class: 'faint' }, ` · ${g.phrases.length}`)),
          h('div', { class: 'kw-chips' }, g.phrases.map(chip))))));
    } catch {
      mount(kwOut, h('p', { class: 'status err' }, 'Couldn\'t fetch suggestions right now. Try again in a moment.'));
    } finally {
      kwBtn.disabled = false;
    }
  };
  kwBtn.addEventListener('click', runKeywords);
  topicIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') runKeywords(); });

  // ---- search competition ----
  const status = await api.youtubeStatus().catch(() => null);
  const phraseIn = h('input', { class: 'input', id: 'demand-q', maxlength: 100, placeholder: status?.samples?.phrases?.[0] || 'budget microphone', 'aria-label': 'Search phrase' });
  const demandBtn = h('button', { class: 'btn primary', type: 'button' }, icon('search'), 'Check competition');
  const demandOut = h('div', { class: 'demand-out', 'aria-live': 'polite' });
  const demandCard = h('section', { class: 'card card-pad stack demand-card', 'aria-labelledby': 'demand-h' });
  const costNote = () => {
    if (!status) return null;
    if (status.demo) {
      return h('p', { class: 'faint small demand-try' }, 'Demo data, fictional channels. Try ',
        status.samples.phrases.map((p, i) => [i ? ', ' : '', h('button', { type: 'button', class: 'link-btn', onclick: () => checkPhrase(p) }, p)]), '.');
    }
    const q = status.quota;
    return h('p', { class: 'faint small' }, `A new phrase uses 102 of today's YouTube units (${q.remaining} of ${q.limit} left). The same phrase again today is free.`);
  };

  async function saveSearchIdea(res) {
    const text = await ideaDialog({ title: 'Save as idea', text: res.query,
      intro: `${res.read.label}: ${res.read.summary} Write the video you'd make for "${res.query}".` });
    if (!text) return;
    try {
      await api.addIdea({ text, source: 'search', sourceRef: { query: res.query, verdict: res.read.verdict } });
      toast('Saved to your ideas on the Niche radar');
    } catch (err) { toast(err.message, { error: true }); }
  }

  function renderRead(res) {
    const read = res.read;
    const row = (r) => h('tr', { class: r.keepsUp ? 'keeps-up' : null },
      h('td', { class: 'num' }, r.rank),
      h('td', { class: 'demand-title' }, h('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, r.title)),
      h('td', { class: 'demand-chan' }, r.channelTitle),
      h('td', { class: 'num' }, r.channelSubscribers == null ? h('span', { class: 'faint' }, 'hidden') : compactCount(r.channelSubscribers),
        h('span', { class: `size-tag ${r.size}` }, r.keepsUp ? 'keeps up' : SIZE_TEXT[r.size])),
      h('td', { class: 'num' }, age(r.ageDays)),
      h('td', { class: 'num' }, r.viewsPerDay == null ? '–' : compactCount(Math.round(r.viewsPerDay))));
    mount(demandOut,
      h('div', { class: `demand-verdict ${read.verdict}` },
        h('span', { class: 'verdict-mark' }, icon(VERDICT_ICON[read.verdict])),
        h('div', { class: 'verdict-text' }, h('strong', null, read.label), h('span', null, read.summary)),
        h('button', { class: 'btn small', type: 'button', onclick: () => saveSearchIdea(res) }, icon('bookmark'), 'Save as idea')),
      read.reasons.length ? h('ul', { class: 'demand-reasons' }, read.reasons.map((x) => h('li', null, x))) : null,
      read.results.length
        ? h('div', { class: 'demand-scroll', tabindex: 0, role: 'region', 'aria-label': 'Top results' }, h('table', { class: 'demand-table' },
          h('caption', { class: 'sr-only' }, `Top YouTube results for "${res.query}"`),
          h('thead', null, h('tr', null, ['#', 'Video', 'Channel', 'Subscribers', 'Age', 'Views a day'].map((t, i) => h('th', { scope: 'col', class: i === 0 || i > 2 ? 'num' : null }, t)))),
          h('tbody', null, read.results.map(row))))
        : h('p', { class: 'muted small' }, 'YouTube returned no videos for this phrase.'),
      h('p', { class: 'faint small' }, `Top ${read.results.length} results for "${res.query}" · ${SOURCE_LABEL[res.source] || res.source} · ${res.cached ? `looked up ${timeAgo(res.fetchedAt)}, from today's cache` : 'just looked up'}. `,
        `Channels under ${compactCount(SMALL_CHANNEL)} subscribers count as small; one "keeps up" when it gets at least half the views a day of the bigger channels' results. `,
        'The verdict, views a day and ages are calculated by CreateNova from YouTube\'s numbers; they are not YouTube figures.'));
  }

  async function checkPhrase(phrase) {
    const q = (phrase ?? phraseIn.value).trim();
    phraseIn.value = q;
    if (q.length < 2) { mount(demandOut, h('p', { class: 'status err' }, 'Enter a search phrase of at least two characters.')); return; }
    if (phrase != null) demandCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    demandBtn.disabled = true;
    mount(demandOut, h('span', { class: 'spinner' }));
    try {
      const res = await api.searchDemand(q);
      if (res.youtube) Object.assign(status || {}, res.youtube);
      renderRead(res);
      mount(noteEl, costNote());
    } catch (err) {
      mount(demandOut, h('p', { class: 'status err' }, err.message));
    } finally {
      demandBtn.disabled = false;
    }
  }
  demandBtn.addEventListener('click', () => checkPhrase());
  phraseIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') checkPhrase(); });
  const noteEl = h('div', null, costNote());
  mount(demandCard,
    h('div', { class: 'demand-head' },
      h('div', null, h('h2', { id: 'demand-h' }, 'Search competition'),
        h('p', { class: 'muted small' }, 'How the top YouTube results for a phrase are doing: their age, views a day and channel size. Not a search volume: YouTube doesn\'t publish one.')),
      status ? h('span', { class: 'data-pill' }, SOURCE_LABEL[status.source] || status.source) : null),
    h('div', { class: 'demand-form' }, phraseIn, demandBtn),
    noteEl, demandOut);

  mount(ctx.main, h('div', { class: 'main-inner stack' },
    h('div', null, h('h1', null, 'Quick tools'), h('p', { class: 'muted' }, 'One-off helpers. For checks against what your video actually says, use a project.')),
    h('div', { class: 'grid-2' },
      h('section', { class: 'card card-pad stack' },
        h('h2', null, 'Title habits'),
        h('label', { class: 'field' }, h('span', null, 'Title'), titleIn),
        h('label', { class: 'field' }, h('span', null, 'Target keyword (optional)'), kwIn),
        h('button', { class: 'btn primary', type: 'button', onclick: runScore }, 'Score title'),
        scoreOut),
      h('section', { class: 'card card-pad stack' },
        h('h2', null, 'Keyword ideas'),
        h('label', { class: 'field' }, h('span', null, 'Topic'), topicIn),
        kwBtn, kwOut)),
    demandCard));
}
