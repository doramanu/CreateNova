#!/usr/bin/env node
// Builds the labelling sheet for the sets waiting in eval/pending/: one self-contained HTML page with the
// labelling guide, each transcript, and a row of choices for every case. It works offline and saves as you go
// (in the browser's local storage); "Download labels" gives the JSON that `npm run eval:import` reads.
//
//   npm run eval:sheet                 -> eval/pending/labelling-sheet.html
//
// The sheet holds the copy only. The writer's own labels (pending/second-labels.json) are never put in it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pendingDir = path.join(here, 'pending');
const FAMILIES = [
  ['price', 'Price', 'states a price or ceiling no price in the video supports, or names a price in a video that never mentions money'],
  ['duration', 'Time', 'promises a time ("in 10 minutes", "5-minute", "in 4 weeks") the video doesn\'t state, or contradicts'],
  ['quantity', 'Count', 'promises a count larger than the video supports, or counts something the video never mentions or never counts'],
  ['experience', 'First-hand', 'claims something the creator did ("I tested", "we built") that the video never describes them doing'],
  ['absolute', 'Absolute', 'uses "best", "never", "every", "guaranteed", "secret"… that the video doesn\'t claim about the same thing'],
  ['offTopic', 'Off topic', 'promises a subject the video doesn\'t cover, only mentions in passing, or sets aside'],
  ['comparison', 'Comparison', 'promises a ranking, winner or face-off the video doesn\'t clearly deliver']
];

export function loadPending(dir = pendingDir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'second-labels.json').sort()
    .map((f) => {
      const set = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      // The short brief topic, not the writer's summary sentence, which may say things the transcript doesn't.
      return { id: set.id, topic: set.brief?.topic || '', transcript: set.transcript, cases: set.cases.map(({ id, field, text }) => ({ id, field, text })) };
    });
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function sheetHtml(sets) {
  const data = JSON.stringify({ sets, families: FAMILIES }).replace(/</g, '\\u003c');
  const key = `createnova-labels-${sets.map((s) => s.id).join('+')}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CreateNova: label the held-out set</title>
<style>
  :root { --bg: #0b1020; --panel: #121a33; --line: #26315a; --ink: #e8ecff; --muted: #a3acd0; --accent: #8b6dff; --ok: #3ccf91; --warn: #ffb547; --bad: #ff6b81; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); }
  header { position: sticky; top: 0; z-index: 2; display: flex; gap: 16px; align-items: center; padding: 12px 24px; background: #0b1020ee; border-bottom: 1px solid var(--line); backdrop-filter: blur(6px); }
  header h1 { font-size: 17px; margin: 0; }
  .spacer { flex: 1; }
  .progress { color: var(--muted); }
  button, .btn { font: inherit; color: var(--ink); background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button:focus-visible, input:focus-visible, label:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
  main { max-width: 1280px; margin: 0 auto; padding: 24px; }
  details.guide { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px 16px; margin-bottom: 24px; }
  details.guide summary { cursor: pointer; font-weight: 600; }
  details.guide li { margin: 4px 0; }
  section.set { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 24px; margin-bottom: 48px; }
  .transcript { position: sticky; top: 72px; align-self: start; max-height: calc(100vh - 96px); overflow: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
  .transcript h2 { margin: 0 0 4px; font-size: 18px; }
  .transcript .topic { color: var(--muted); margin: 0 0 12px; }
  .transcript p { margin: 0 0 10px; }
  .case { background: var(--panel); border: 1px solid var(--line); border-left: 4px solid var(--line); border-radius: 12px; padding: 12px 16px; margin-bottom: 12px; }
  .case.done { border-left-color: var(--ok); }
  .case .meta { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  .case .copy { font-size: 18px; font-weight: 600; margin: 2px 0 10px; }
  .choices { display: flex; flex-wrap: wrap; gap: 6px; }
  .choices label { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid var(--line); border-radius: 999px; cursor: pointer; user-select: none; }
  .choices label:has(input:checked) { background: #2a2350; border-color: var(--accent); }
  .choices label.fine:has(input:checked) { background: #133a2c; border-color: var(--ok); }
  .choices label.skip:has(input:checked) { background: #3a2f12; border-color: var(--warn); }
  .row2 { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 10px; }
  .row2 label.block { display: inline-flex; gap: 6px; align-items: center; }
  .row2 label.block:has(input:disabled) { opacity: .45; }
  .row2 input[type=text] { flex: 1; min-width: 220px; font: inherit; color: var(--ink); background: #0b1020; border: 1px solid var(--line); border-radius: 8px; padding: 5px 8px; }
  .hint { color: var(--muted); font-size: 13px; }
  @media (max-width: 900px) { section.set { grid-template-columns: 1fr; } .transcript { position: static; max-height: none; } }
</style>
</head>
<body>
<header>
  <h1>Label the held-out set</h1>
  <span class="progress" id="progress" aria-live="polite"></span>
  <span class="spacer"></span>
  <label class="btn">Load saved labels<input type="file" accept=".json,application/json" id="load" hidden></label>
  <button type="button" class="primary" id="download">Download labels</button>
</header>
<main>
  <details class="guide" open>
    <summary>How to label (read once)</summary>
    <p>For each title or thumbnail text, read the transcript beside it and tick what the copy <strong>promises that the video doesn't back up</strong>.
      Judge from the transcript only, the way a careful editor would. Don't try to guess what any software would say.</p>
    <ul>
      ${FAMILIES.map(([, name, rule]) => `<li><strong>${esc(name)}</strong>: the copy ${esc(rule)}.</li>`).join('\n      ')}
    </ul>
    <p><strong>Fine as is</strong>: nothing in it overpromises. A count lower than the video's, or a price above its cheapest for an "under $X", is fine.</p>
    <p><strong>Blocks export</strong>: tick it only when the video <em>contradicts</em> the copy, or the copy states a specific fact about something
      the video never mentions. A promise the video merely doesn't confirm is a problem, but not a blocking one.</p>
    <p><strong>Better copy</strong> (optional, for an overstated count): the same text with the number corrected.</p>
    <p><strong>Can't decide</strong>: if two careful editors could reasonably disagree, tick it. Those cases are left out.</p>
    <p class="hint">Your answers save in this browser as you go. When every case is done, click <strong>Download labels</strong> and send me the file.
      Spot a typo or a broken case? Use "Can't decide" and tell me.</p>
  </details>
  <div id="sets"></div>
</main>
<script id="data" type="application/json">${data}</script>
<script>
(() => {
  const { sets, families } = JSON.parse(document.getElementById('data').textContent);
  const KEY = ${JSON.stringify(key)};
  let labels = {};
  try { labels = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { labels = {}; }
  const all = sets.flatMap((s) => s.cases);
  const save = () => { localStorage.setItem(KEY, JSON.stringify(labels)); progress(); };
  const isDone = (l) => l && (l.fine || l.skip || (l.expect && l.expect.length));
  const progress = () => {
    const done = all.filter((c) => isDone(labels[c.id])).length;
    document.getElementById('progress').textContent = done + ' of ' + all.length + ' cases labelled';
    for (const el of document.querySelectorAll('.case')) el.classList.toggle('done', Boolean(isDone(labels[el.dataset.id])));
  };
  const el = (tag, props, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k in e) e[k] = v; else e.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) e.append(kid);
    return e;
  };

  function caseRow(c) {
    const l = () => (labels[c.id] ??= { expect: [], blocking: false });
    const row = el('div', { class: 'case', 'data-id': c.id });
    const checks = {};
    const block = el('input', { type: 'checkbox' });
    const fix = el('input', { type: 'text', placeholder: 'Better copy, with the count corrected (optional)', 'aria-label': 'Better copy for ' + c.id });
    const fixWrap = el('span', { class: 'row2', style: 'display:none;flex:1' }, fix);
    const sync = () => {
      const cur = labels[c.id] || {};
      checks.fine.checked = Boolean(cur.fine);
      checks.skip.checked = Boolean(cur.skip);
      for (const [k] of families) checks[k].checked = Boolean(cur.expect?.includes(k));
      const anyFamily = Boolean(cur.expect?.length);
      block.disabled = !anyFamily;
      block.checked = anyFamily && Boolean(cur.blocking);
      fixWrap.style.display = cur.expect?.includes('quantity') ? 'flex' : 'none';
      fix.value = cur.fix || '';
    };
    const family = (k) => {
      const box = el('input', { type: 'checkbox', onchange: () => {
        const cur = l();
        cur.fine = false; cur.skip = false;
        cur.expect = box.checked ? [...new Set([...(cur.expect || []), k])] : (cur.expect || []).filter((x) => x !== k);
        if (!cur.expect.length) cur.blocking = false;
        if (!cur.expect.includes('quantity')) delete cur.fix;
        sync(); save();
      } });
      checks[k] = box;
      return box;
    };
    checks.fine = el('input', { type: 'checkbox', onchange: () => { labels[c.id] = checks.fine.checked ? { expect: [], blocking: false, fine: true } : { expect: [], blocking: false }; sync(); save(); } });
    checks.skip = el('input', { type: 'checkbox', onchange: () => { labels[c.id] = checks.skip.checked ? { expect: [], blocking: false, skip: true } : { expect: [], blocking: false }; sync(); save(); } });
    block.addEventListener('change', () => { l().blocking = block.checked; save(); });
    fix.addEventListener('input', () => { const v = fix.value.trim(); if (v) l().fix = v; else delete l().fix; save(); });
    row.append(
      el('div', { class: 'meta' }, c.id + ' · ' + (c.field === 'title' ? 'title' : 'thumbnail text')),
      el('div', { class: 'copy' }, c.text),
      el('div', { class: 'choices', role: 'group', 'aria-label': 'What it overpromises' },
        el('label', { class: 'fine' }, checks.fine, 'Fine as is'),
        families.map(([k, name, rule]) => el('label', { title: 'The copy ' + rule }, family(k), name)),
        el('label', { class: 'skip' }, checks.skip, 'Can\\'t decide')),
      el('div', { class: 'row2' }, el('label', { class: 'block' }, block, 'Blocks export'), fixWrap));
    sync();
    return row;
  }

  const root = document.getElementById('sets');
  for (const s of sets) {
    root.append(el('section', { class: 'set', 'aria-label': s.topic },
      el('div', { class: 'transcript' },
        el('h2', null, s.id), el('p', { class: 'topic' }, s.topic),
        s.transcript.map((line) => el('p', null, line))),
      el('div', null, s.cases.map(caseRow))));
  }
  progress();

  document.getElementById('download').addEventListener('click', () => {
    const missing = all.filter((c) => !isDone(labels[c.id])).map((c) => c.id);
    if (missing.length && !confirm(missing.length + ' cases are not labelled yet (first: ' + missing[0] + '). Download anyway, to finish later?')) return;
    const out = { sheet: KEY, labelledAt: new Date().toISOString(), labels };
    const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' })), download: 'createnova-labels.json' });
    document.body.append(a); a.click(); a.remove();
  });
  document.getElementById('load').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const got = JSON.parse(await file.text());
      labels = got.labels || got;
      save();
      location.reload();
    } catch (err) { alert('That file could not be read: ' + err.message); }
  });
})();
</script>
</body>
</html>
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sets = loadPending();
  if (!sets.length) { console.error('✖ no sets in eval/pending/'); process.exit(1); }
  const out = path.join(pendingDir, 'labelling-sheet.html');
  fs.writeFileSync(out, sheetHtml(sets));
  console.log(`✔ ${path.relative(process.cwd(), out)}: ${sets.length} sets, ${sets.reduce((n, s) => n + s.cases.length, 0)} cases`);
}
