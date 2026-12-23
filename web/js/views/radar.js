// Niche radar: channels the creator watches, what they posted since the last look, which videos beat their own
// channel's usual, and the questions viewers keep asking. Anything worth making goes to the ideas board, and an
// idea starts a brief. Scores are relative to each channel's median, so a small channel's hit is as visible as a big one's.
import { api } from '../api.js';
import { h, mount, toast, choose, timeAgo } from '../dom.js';
import { parseChannelRef, compactCount } from '/shared/youtube.js';
import { SOURCE_LABEL } from './research.js';

const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
const IDEA_SOURCE = { outlier: 'From an outlier', question: 'Viewers asked', lesson: 'From a lesson', manual: 'Your idea' };
const times = (score) => `${score >= 10 ? Math.round(score) : score.toFixed(1)}×`;

/** Dialog for writing or editing an idea. Resolves to the text, or null. */
export async function ideaDialog({ title = 'New idea', text = '', intro } = {}) {
  let value = text;
  const input = h('textarea', { class: 'input', rows: 3, maxlength: 300, 'aria-label': 'Idea', oninput: (e) => { value = e.target.value; } }, text);
  const ok = await choose({ title,
    body: h('div', { class: 'stack-sm' }, intro ? h('p', { class: 'muted small' }, intro) : null, input,
      h('p', { class: 'faint small' }, 'A working title or the question the video answers. Up to 300 characters.')),
    actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'save', label: 'Save idea', primary: true }] });
  return ok && value.trim() ? value.trim() : null;
}

export async function render(ctx) {
  let radar = null;
  let digest = null;
  let ideas = [];
  let showDismissed = false;

  const statusEl = h('div');
  const watchEl = h('div', { class: 'stack-sm' });
  const newEl = h('section', { class: 'card card-pad stack-sm', 'aria-labelledby': 'radar-new' });
  const outEl = h('section', { class: 'card card-pad stack-sm', 'aria-labelledby': 'radar-out' });
  const askEl = h('section', { class: 'card card-pad stack-sm', 'aria-labelledby': 'radar-ask' });
  const ideasEl = h('section', { class: 'card card-pad stack-sm', 'aria-labelledby': 'radar-ideas' });
  const watchStatus = h('p', { class: 'status', 'aria-live': 'polite' });

  async function load() {
    [radar, ideas] = await Promise.all([api.radar(), api.ideas()]);
    renderStatus();
    renderWatchlist();
    renderIdeas();
    await Promise.all([loadDigest(), loadMyQuestions()]);
  }

  function renderStatus() {
    const s = radar.youtube;
    if (s.demo) {
      mount(statusEl, h('div', { class: 'notice' }, h('strong', null, 'Demo data. '),
        'The channels, views and comments are fictional. Watch ', s.samples.handles.map((x, i) => [i ? ', ' : '', h('code', null, x)]),
        ' to try it. Add a ', h('code', null, 'YOUTUBE_API_KEY'), ' to watch real channels.'));
    } else {
      const q = s.quota;
      mount(statusEl, h('div', { class: `notice${q.remaining < q.limit * 0.1 ? ' warn' : ''}` }, h('strong', null, 'YouTube Data API. '),
        `${q.used} of ${q.limit} units used today. Each watched channel costs about 3 units a day, a video's comments 1, and results are cached.`));
    }
  }

  // ---------- watchlist ----------
  const channelIn = h('input', { class: 'input', placeholder: '@channel', 'aria-label': 'Channel handle or link to watch' });
  const watchBtn = h('button', { class: 'btn primary', type: 'button' }, 'Watch');
  async function watch() {
    if (!parseChannelRef(channelIn.value)) { watchStatus.textContent = 'Enter a handle like @name, or a channel link.'; watchStatus.className = 'status err'; return; }
    watchBtn.disabled = true;
    watchStatus.className = 'status';
    watchStatus.textContent = 'Looking it up…';
    try {
      radar.watchlist = (await api.watchChannel(channelIn.value.trim())).watchlist;
      channelIn.value = '';
      watchStatus.textContent = '';
      renderWatchlist();
      await loadDigest();
    } catch (err) {
      watchStatus.textContent = err.message;
      watchStatus.className = 'status err';
    } finally {
      watchBtn.disabled = false;
    }
  }
  watchBtn.addEventListener('click', watch);
  channelIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') watch(); });

  function renderWatchlist() {
    const list = radar.watchlist;
    const errors = new Map((digest?.channels || []).filter((c) => c.error).map((c) => [c.channelId, c.error]));
    mount(watchEl,
      h('div', { class: 'row' }, channelIn, watchBtn), watchStatus,
      list.length
        ? h('ul', { class: 'watch-list' }, list.map((c) => h('li', null,
          h('div', null, h('div', null, c.title), h('div', { class: `small ${errors.has(c.channelId) ? 'status err' : 'faint'}` },
            errors.get(c.channelId) || [c.handle, `watching since ${date(c.addedAt)}`].filter(Boolean).join(' · '))),
          h('button', { class: 'btn small ghost danger', type: 'button', 'aria-label': `Stop watching ${c.title}`, onclick: () => unwatch(c) }, 'Remove'))))
        : h('p', { class: 'muted small' }, 'Watch a few channels in your niche, including small ones. Their new uploads and breakout videos show up here.'),
      h('p', { class: 'faint small' }, `${list.length} of ${radar.limit} channels`));
  }

  async function unwatch(c) {
    try {
      await api.unwatchChannel(c.channelId);
      radar.watchlist = radar.watchlist.filter((x) => x.channelId !== c.channelId);
      renderWatchlist();
      await loadDigest();
    } catch (err) { toast(err.message, { error: true }); }
  }

  // ---------- digest ----------
  async function loadDigest() {
    if (!radar.watchlist.length) {
      digest = null;
      mount(newEl, h('h2', { id: 'radar-new' }, 'New uploads'), h('p', { class: 'muted small' }, 'Nothing to show until you watch a channel.'));
      mount(outEl, h('h2', { id: 'radar-out' }, 'Outperforming their channel'), h('p', { class: 'muted small' }, 'Nothing to show until you watch a channel.'));
      return;
    }
    mount(newEl, h('h2', { id: 'radar-new' }, 'New uploads'), h('span', { class: 'spinner' }));
    mount(outEl, h('h2', { id: 'radar-out' }, 'Outperforming their channel'), h('span', { class: 'spinner' }));
    try {
      digest = await api.radarDigest();
    } catch (err) {
      mount(newEl, h('h2', { id: 'radar-new' }, 'New uploads'), h('p', { class: 'status err' }, err.message));
      mount(outEl);
      return;
    }
    renderWatchlist();
    renderNew();
    renderOutliers();
  }

  function renderNew() {
    const since = digest.seenAt ? `since your last look ${timeAgo(digest.seenAt)}` : 'in the last two weeks';
    mount(newEl,
      h('div', { class: 'row' }, h('h2', { id: 'radar-new' }, 'New uploads'), h('span', { class: 'spacer' }),
        digest.newUploads.length ? h('button', { class: 'btn small', type: 'button', onclick: markSeen }, 'Mark all seen') : null),
      h('p', { class: 'faint small' }, `${digest.newUploads.length} ${since}`),
      digest.newUploads.length
        ? h('ul', { class: 'radar-list' }, digest.newUploads.map((v) => h('li', null, videoLine(v, `${date(v.publishedAt)}${v.viewCount != null ? ` · ${compactCount(v.viewCount)} views so far` : ''}`),
          h('div', { class: 'row wrap' }, questionsBtn(v), saveRefBtn(v)))))
        : h('p', { class: 'muted small' }, 'You are up to date.'));
  }

  function renderOutliers() {
    mount(outEl,
      h('h2', { id: 'radar-out' }, 'Outperforming their channel'),
      h('p', { class: 'faint small' }, 'Views compared with the median of the same channel\'s other uploads that are at least a week old. A big number on a small channel means the topic or packaging pulled in people beyond its usual audience.'),
      digest.outliers.length
        ? h('ul', { class: 'radar-list' }, digest.outliers.map((v) => h('li', null,
          h('div', { class: 'radar-score', title: `${compactCount(v.viewCount)} views against a usual ${compactCount(v.channelMedian)}` },
            h('strong', null, times(v.score)), h('span', { class: 'faint small' }, 'its median')),
          videoLine(v, `${compactCount(v.viewCount)} views · usual ${compactCount(v.channelMedian)} · ${date(v.publishedAt)}`),
          h('div', { class: 'row wrap' },
            h('button', { class: 'btn small primary', type: 'button', onclick: () => ideaFromOutlier(v) }, 'Save as idea'),
            questionsBtn(v), saveRefBtn(v)))))
        : h('p', { class: 'muted small' }, 'No video is at least twice its channel\'s usual right now. Channels need five uploads older than a week to be compared.'));
  }

  function videoLine(v, meta) {
    return h('div', { class: 'radar-video' },
      h('a', { href: v.url, target: '_blank', rel: 'noopener noreferrer' }, v.title),
      h('div', { class: 'faint small' }, v.channelTitle, ' · ', meta));
  }

  const questionsBtn = (v) => h('button', { class: 'btn small', type: 'button', onclick: () => showQuestions(v) }, 'Viewer questions');

  function saveRefBtn(v) {
    const btn = h('button', { class: 'btn small ghost', type: 'button', disabled: Boolean(v.savedAs) }, v.savedAs ? 'On research board' : 'Add to research board');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const ref = await api.addReference({ url: v.url });
        v.savedAs = ref.id;
        btn.textContent = 'On research board';
        toast('Saved to your research board');
      } catch (err) {
        if (err.status === 409) { btn.textContent = 'On research board'; return; }
        btn.disabled = false;
        toast(err.message, { error: true });
      }
    });
    return btn;
  }

  async function markSeen() {
    try {
      await api.markRadarSeen();
      await loadDigest();
    } catch (err) { toast(err.message, { error: true }); }
  }

  // ---------- viewer questions ----------
  function questionList(questions, from) {
    return h('ul', { class: 'question-list' }, questions.map((q) => h('li', null,
      h('div', { class: 'question-text' }, q.question),
      h('div', { class: 'row wrap small' },
        h('span', { class: `chip${q.asked > 1 ? ' angle' : ''}` }, q.asked > 1 ? `${q.asked} asked` : 'asked once'),
        q.likes ? h('span', { class: 'faint' }, `${compactCount(q.likes)} likes`) : null,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small', type: 'button', onclick: () => ideaFromQuestion(q, from) }, 'Save as idea')),
      q.examples.length > 1 ? h('details', { class: 'small' }, h('summary', null, 'Other wordings'),
        h('ul', { class: 'faint' }, q.examples.filter((e) => e !== q.question).map((e) => h('li', null, e)))) : null)));
  }

  async function showQuestions(v) {
    ctx.showInspector(true);
    mount(ctx.inspector, h('div', { class: 'inspector-inner stack' }, h('h3', null, 'Viewer questions'), h('span', { class: 'spinner' })));
    try {
      const res = await api.videoQuestions(v.videoId);
      mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
        h('div', { class: 'stack-sm' }, h('h3', null, 'Viewer questions'),
          h('p', { class: 'small' }, h('a', { href: v.url, target: '_blank', rel: 'noopener noreferrer' }, v.title)),
          h('p', { class: 'faint small' }, `From ${res.read} top comments · ${SOURCE_LABEL[res.source] || res.source} · ${timeAgo(res.fetchedAt)}. Commenters are not named or kept.`)),
        res.questions.length ? questionList(res.questions, v)
          : h('p', { class: 'muted small' }, res.read ? 'No questions among the top comments.' : 'No comments to read (they may be turned off).'),
        h('button', { class: 'btn small ghost', type: 'button', style: { alignSelf: 'flex-start' }, onclick: () => ctx.showInspector(false) }, 'Close')));
    } catch (err) {
      mount(ctx.inspector, h('div', { class: 'inspector-inner stack' }, h('h3', null, 'Viewer questions'), h('p', { class: 'status err' }, err.message)));
    }
  }

  async function loadMyQuestions() {
    mount(askEl, h('h2', { id: 'radar-ask' }, 'What your viewers ask'), h('span', { class: 'spinner' }));
    let res;
    try { res = await api.myQuestions(); } catch (err) {
      mount(askEl, h('h2', { id: 'radar-ask' }, 'What your viewers ask'), h('p', { class: 'status err' }, err.message));
      return;
    }
    mount(askEl,
      h('h2', { id: 'radar-ask' }, 'What your viewers ask'),
      res.videos.length
        ? [h('p', { class: 'faint small' }, `Grouped from ${res.read} top comments on ${res.videos.length} of your published videos. Questions asked more than once are the strongest follow-ups.`),
          res.questions.length ? questionList(res.questions, null) : h('p', { class: 'muted small' }, 'No questions in the top comments yet.')]
        : h('p', { class: 'muted small' }, 'Link a published video on a project\'s Results tab and the questions under it show up here.'));
  }

  // ---------- ideas ----------
  async function saveIdea(body, msg = 'Saved to your ideas') {
    try {
      ideas = [await api.addIdea(body), ...ideas];
      renderIdeas();
      toast(msg);
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function ideaFromOutlier(v) {
    const text = await ideaDialog({ title: 'Save as idea', text: v.title,
      intro: `"${v.title}" has ${times(v.score)} the views ${v.channelTitle} usually gets. Write your own angle on the topic, not a copy of the title.` });
    if (text) await saveIdea({ text, source: 'outlier', sourceRef: { videoId: v.videoId, title: v.title, channelTitle: v.channelTitle, score: Math.round(v.score * 10) / 10 } });
  }

  async function ideaFromQuestion(q, v) {
    const text = await ideaDialog({ title: 'Save as idea', text: q.question,
      intro: q.asked > 1 ? `${q.asked} viewers asked this. A video that answers it has a ready audience.` : 'Turn the question into a video that answers it.' });
    if (text) await saveIdea({ text, source: 'question', sourceRef: { question: q.question, asked: q.asked, ...(v ? { videoId: v.videoId, title: v.title } : {}) } });
  }

  async function addIdea() {
    const text = await ideaDialog();
    if (text) await saveIdea({ text, source: 'manual' }, 'Idea saved');
  }

  function origin(idea) {
    const r = idea.sourceRef || {};
    if (idea.source === 'outlier' && r.title) return `${IDEA_SOURCE.outlier}: "${r.title}"${r.channelTitle ? ` (${r.channelTitle}` : ''}${r.score ? `, ${times(r.score)} its median)` : r.channelTitle ? ')' : ''}`;
    if (idea.source === 'question' && r.asked) return `${IDEA_SOURCE.question} ${r.asked > 1 ? `${r.asked} times` : 'once'}${r.title ? ` under "${r.title}"` : ''}`;
    return IDEA_SOURCE[idea.source];
  }

  function renderIdeas() {
    const shown = ideas.filter((i) => showDismissed || i.status !== 'dismissed');
    const dismissed = ideas.length - ideas.filter((i) => i.status !== 'dismissed').length;
    mount(ideasEl,
      h('div', { class: 'row' }, h('h2', { id: 'radar-ideas' }, 'Ideas'), h('span', { class: 'spacer' }),
        h('button', { class: 'btn small primary', type: 'button', onclick: addIdea }, 'New idea')),
      h('p', { class: 'faint small' }, 'Save outliers and viewer questions here, then start a brief from the ones worth making.'),
      shown.length
        ? h('ul', { class: 'idea-list' }, shown.map(ideaItem))
        : h('p', { class: 'muted small' }, ideas.length ? 'Every idea is dismissed.' : 'No ideas yet.'),
      dismissed ? h('button', { class: 'btn small ghost', type: 'button', style: { alignSelf: 'flex-start' },
        onclick: () => { showDismissed = !showDismissed; renderIdeas(); } }, showDismissed ? 'Hide dismissed' : `Show ${dismissed} dismissed`) : null);
  }

  function ideaItem(idea) {
    return h('li', { class: `idea${idea.status === 'new' ? '' : ` ${idea.status}`}`, 'data-idea': idea.id },
      h('div', { class: 'idea-text' }, idea.text),
      h('div', { class: 'row wrap small' },
        h('span', { class: 'faint' }, origin(idea)),
        idea.status === 'used' ? h('span', { class: 'chip ok' }, 'Brief started') : null,
        idea.status === 'dismissed' ? h('span', { class: 'chip' }, 'Dismissed') : null),
      h('div', { class: 'idea-actions' },
        idea.projectId
          ? h('a', { class: 'btn small', href: `#/p/${idea.projectId}/brief` }, 'Open brief')
          : h('button', { class: 'btn small primary', type: 'button', onclick: () => startBrief(idea) }, 'Start a brief'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => edit(idea) }, 'Edit'),
        idea.status === 'dismissed'
          ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => setStatus(idea, idea.projectId ? 'used' : 'new') }, 'Restore')
          : h('button', { class: 'btn small ghost', type: 'button', onclick: () => setStatus(idea, 'dismissed') }, 'Dismiss'),
        h('button', { class: 'btn small ghost danger', type: 'button', 'aria-label': `Delete idea: ${idea.text}`, onclick: () => remove(idea) }, 'Delete')));
  }

  const replaceIdea = (updated) => { ideas = ideas.map((i) => (i.id === updated.id ? updated : i)); renderIdeas(); };

  async function startBrief(idea) {
    try {
      const res = await api.briefFromIdea(idea.id);
      await ctx.refreshProjects();
      ctx.go(`#/p/${res.project.project.id}/brief`);
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function edit(idea) {
    const text = await ideaDialog({ title: 'Edit idea', text: idea.text });
    if (!text) return;
    try { replaceIdea(await api.updateIdea(idea.id, { text })); } catch (err) { toast(err.message, { error: true }); }
  }

  async function setStatus(idea, status) {
    try { replaceIdea(await api.updateIdea(idea.id, { status })); } catch (err) { toast(err.message, { error: true }); }
  }

  async function remove(idea) {
    const ok = await choose({ title: 'Delete this idea?', body: h('p', null, idea.projectId ? 'The brief it started stays.' : 'Dismiss keeps it out of the way without losing it.'),
      actions: [{ key: 'cancel', label: 'Keep it' }, { key: 'delete', label: 'Delete', primary: true }] });
    if (!ok) return;
    try {
      await api.deleteIdea(idea.id);
      ideas = ideas.filter((i) => i.id !== idea.id);
      renderIdeas();
    } catch (err) { toast(err.message, { error: true }); }
  }

  mount(ctx.main, h('div', { class: 'main-inner stack' },
    h('div', null, h('h1', null, 'Niche radar'),
      h('p', { class: 'muted' }, 'Watch the channels in your niche. See what they posted, which videos beat their own channel\'s usual, and what viewers keep asking, then turn it into ideas and briefs.')),
    statusEl,
    h('div', { class: 'grid-2', style: { alignItems: 'start' } },
      h('section', { class: 'card card-pad stack-sm', 'aria-labelledby': 'radar-watch' }, h('h2', { id: 'radar-watch' }, 'Watchlist'), watchEl),
      ideasEl),
    outEl,
    h('div', { class: 'grid-2', style: { alignItems: 'start' } }, newEl, askEl)));

  await load();
}
