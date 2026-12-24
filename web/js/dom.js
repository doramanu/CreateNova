// Tiny DOM helpers. Everything user-provided goes in as text nodes, never as HTML.

const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'readOnly', 'hidden', 'indeterminate']);

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** An outline icon from the sprite in index.html (#i-<name>). Decorative: hidden from screen readers. */
export function icon(name, cls = 'ico') {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// What makes a control "the same one" after a re-render: its id, or its kind and its name as a person hears it.
const FIELDS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
function focusSignature(e) {
  if (e.id) return `#${e.id}`;
  const label = e.getAttribute('aria-label') || (FIELDS.has(e.tagName) ? e.name || '' : e.textContent.trim().slice(0, 80));
  return [e.tagName, e.type || '', e.getAttribute('role') || '', label].join('|');
}
const focusables = (el) => el.querySelectorAll('button, a[href], input, textarea, select, summary, [tabindex]');

/**
 * Replaces el's children. When the keyboard focus was inside, it goes back to the same control in the new
 * children (by id, else by kind, name and position), so redrawing a calendar or a checklist after a key press
 * doesn't drop focus to the page.
 */
export function mount(el, ...children) {
  const active = document.activeElement;
  let restore = null;
  if (active && active !== el && el.contains(active)) {
    const sig = focusSignature(active);
    restore = { sig, index: [...focusables(el)].filter((x) => focusSignature(x) === sig).indexOf(active) };
    try { restore.caret = [active.selectionStart, active.selectionEnd]; } catch { /* not a text field */ }
  }
  el.replaceChildren();
  append(el, children);
  if (restore && !el.contains(document.activeElement)) {
    const same = [...focusables(el)].filter((x) => focusSignature(x) === restore.sig && !x.disabled);
    // A removed row's button hands focus to the one that took its place (or the last one).
    const next = same[Math.min(Math.max(restore.index, 0), same.length - 1)];
    next?.focus({ preventScroll: true });
    if (next && restore.caret?.[0] != null) { try { next.setSelectionRange(...restore.caret); } catch { /* not a text field */ } }
  }
  return el;
}

/** Wraps every occurrence of the given (stemmed-ish) words in <mark>. */
export function highlight(text, words) {
  if (!words?.length) return [text];
  const pattern = new RegExp(`\\b(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[a-z']*`, 'gi');
  const out = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    out.push(text.slice(last, m.index), h('mark', null, m[0]));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

export function toast(message, { error = false, ms = 3200 } = {}) {
  const el = h('div', { class: `toast${error ? ' err' : ''}` }, message);
  document.getElementById('toast').append(el);
  setTimeout(() => el.remove(), ms);
}

export function debounce(fn, ms) {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); return fn(...args); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

export function timeAgo(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Accessible confirm built on <dialog>. Resolves to the chosen action key, or null. */
export function choose({ title, body, actions }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { 'aria-labelledby': 'dlg-title' },
      h('div', { class: 'dlg-body stack' }, h('h2', { id: 'dlg-title' }, title), body),
      h('div', { class: 'dlg-foot' }, actions.map((a) => h('button', {
        class: `btn ${a.primary ? 'primary' : ''}`, type: 'button', onclick: () => { dlg.close(a.key); }
      }, a.label))));
    dlg.addEventListener('close', () => { resolve(dlg.returnValue && dlg.returnValue !== 'cancel' ? dlg.returnValue : null); dlg.remove(); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
