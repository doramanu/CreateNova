// The YouTube Analytics connection card on Insights: not set up, ready to connect, connected, or access removed.
import { api } from '../api.js';
import { h, mount, toast, choose, timeAgo, icon } from '../dom.js';

const GOOGLE_PRIVACY = 'https://policies.google.com/privacy';
const GOOGLE_PERMISSIONS = 'https://myaccount.google.com/permissions';
const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

export function googleCard() {
  const el = h('section', { class: 'card card-pad stack-sm google-card', 'aria-labelledby': 'google-h' });
  const head = (extra) => h('div', { class: 'row' }, h('h2', { id: 'google-h' }, 'YouTube Analytics'), h('span', { class: 'spacer' }), extra);
  const what = h('p', { class: 'muted small' },
    'Read-only. Fills each linked project\'s views, watch hours and average view duration, and the first week of your recent uploads, so "your usual" in First 48 hours has history from day one. Synced daily. ',
    'Impressions and click-through rate aren\'t in the Analytics API, so those still come from the Studio CSV.');
  const policy = h('p', { class: 'faint small' },
    'Connecting means agreeing to CreateNova\'s ', h('a', { href: '/privacy#your-youtube-account', target: '_blank', rel: 'noopener' }, 'privacy policy and terms'),
    ' and the ', ext('https://www.youtube.com/t/terms', 'YouTube Terms of Service'), '. Google\'s ', ext(GOOGLE_PRIVACY, 'privacy policy'), ' applies to the sign-in. You can remove access any time in your ',
    ext(GOOGLE_PERMISSIONS, 'Google account'), ' or here; either way, the numbers that came from it are deleted.');

  async function connect(btn) {
    btn.disabled = true;
    try { location.href = (await api.googleConnect()).url; } catch (err) { toast(err.message, { error: true }); btn.disabled = false; }
  }

  async function sync(btn) {
    btn.disabled = true;
    try {
      const r = await api.googleSync();
      toast(`Synced: ${r.uploads} upload${r.uploads === 1 ? '' : 's'}, ${r.projects} project${r.projects === 1 ? '' : 's'}.`);
      paint(r.status);
    } catch (err) {
      toast(err.message, { error: true });
      // Repaint from the server's view; if that fails too, at least give the button back.
      try { paint(await api.googleStatus()); } catch { btn.disabled = false; }
    }
  }

  async function disconnect() {
    const ok = await choose({ title: 'Disconnect YouTube Analytics?',
      body: h('p', { class: 'muted' }, 'CreateNova hands the access back to Google and deletes the numbers that came from it. CSV imports and snapshots you typed in stay.'),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'go', label: 'Disconnect', primary: true }] });
    if (!ok) return;
    try {
      const r = await api.googleDisconnect();
      const deleted = `${r.deleted.stats + r.deleted.samples} stored numbers deleted`;
      if (r.revoked) {
        toast(`Disconnected. ${deleted}.`);
        paint(r.status);
      } else {
        // The numbers are gone here, but the access may still be live at Google: say so where it stays visible.
        paint({ ...r.status, note: { ok: false, text: `Disconnected and ${deleted}, but Google didn't confirm it removed CreateNova's access. `
          + 'To be sure, remove CreateNova in your Google Account\'s security settings: security.google.com/settings/security/permissions.' } });
      }
    } catch (err) { toast(err.message, { error: true }); }
  }

  function paint(s) {
    const note = s.note ? h('div', { class: `notice ${s.note.ok ? 'ok' : 'err'}` }, s.note.text) : null;
    if (!s.configured) {
      mount(el, head(h('span', { class: 'data-pill' }, 'Not set up')), what,
        h('p', { class: 'faint small' }, 'This server has no Google sign-in configured. The owner adds an OAuth client (', h('code', null, 'GOOGLE_CLIENT_ID'),
          ', ', h('code', null, 'GOOGLE_CLIENT_SECRET'), ', ', h('code', null, 'GOOGLE_TOKEN_KEY'), '), as docs/OPERATIONS.md describes. Until then, the Studio CSV below covers it.'));
      return;
    }
    if (s.connected) {
      const syncBtn = h('button', { class: 'btn small', type: 'button', onclick: (e) => sync(e.currentTarget) }, 'Sync now');
      mount(el, head(h('span', { class: 'data-pill google-on' }, icon('check'), s.channelTitle)), note,
        h('p', { class: 'small' }, `Connected ${timeAgo(s.connectedAt)}`, s.lastSyncAt ? ` · last synced ${timeAgo(s.lastSyncAt)}` : ' · not synced yet', '.'),
        s.lastError ? h('div', { class: 'notice warn' }, `The last sync hit a problem: ${s.lastError}`) : null,
        what,
        h('div', { class: 'row wrap' }, syncBtn, h('button', { class: 'btn small ghost', type: 'button', onclick: disconnect }, 'Disconnect')),
        policy);
      return;
    }
    const connectBtn = h('button', { class: 'btn primary small', type: 'button', onclick: (e) => connect(e.currentTarget) }, s.revoked ? 'Connect again' : 'Connect YouTube Analytics');
    mount(el, head(null), note,
      s.revoked && s.lastError ? h('div', { class: 'notice warn' }, s.lastError) : null,
      what, h('div', { class: 'row' }, connectBtn), policy);
  }

  mount(el, head(null), h('div', { class: 'row muted small' }, h('span', { class: 'spinner' }), 'Checking…'));
  api.googleStatus().then(paint, (err) => mount(el, head(null), h('p', { class: 'status err small' }, err.message)));
  return el;
}
