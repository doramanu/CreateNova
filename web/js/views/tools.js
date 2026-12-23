// The original CreateNova quick tools, kept for one-off use outside a project.
import { h, mount, toast } from '../dom.js';
import { scoreTitle } from '/shared/titleScore.js';
import { clusterPhrases } from '/shared/keywords.js';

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
      const copy = (item) => h('button', { type: 'button', title: 'Copy',
        onclick: () => { navigator.clipboard?.writeText(item).then(() => toast(`Copied "${item}"`), () => {}); } }, item);
      mount(kwOut,
        h('p', { class: 'faint small', style: { margin: '10px 0 6px' } }, `Source: ${source}. Grouped by what the viewer seems to want. These are phrasing ideas, not search volumes.`),
        h('div', { class: 'stack-sm' }, clusterPhrases(q, items).map((g) => h('div', { class: 'kw-group' },
          h('div', { class: 'small', style: { fontWeight: 600 } }, g.label, h('span', { class: 'faint' }, ` · ${g.phrases.length}`)),
          h('div', { class: 'kw-chips' }, g.phrases.map(copy))))));
    } catch {
      mount(kwOut, h('p', { class: 'status err' }, 'Couldn\'t fetch suggestions right now. Try again in a moment.'));
    } finally {
      kwBtn.disabled = false;
    }
  };
  kwBtn.addEventListener('click', runKeywords);
  topicIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') runKeywords(); });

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
        kwBtn, kwOut))));
}
