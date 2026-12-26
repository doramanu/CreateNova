// The two kinds of video the checker tells apart, and the question every new project starts with. Left to a default,
// a vlogger's honest titles are checked as if everything in them had to be said aloud.
import { h, choose } from './dom.js';

export const VIDEO_TYPES = [
  { key: 'lesson', label: 'Lesson or review', note: 'It says what it delivers. A title it doesn’t back up is blocked.' },
  { key: 'vlog', label: 'Vlog, gaming, comedy or Shorts', note: 'Much is shown, not said. The check asks or stays quiet instead.' }
];

/** Asks what kind of video this is. Resolves to its key, or null when cancelled. The type used last has the focus. */
export function askVideoType(projects = []) {
  const last = projects.find((p) => !p.isDemo)?.format;
  const tile = (t) => h('button', { type: 'button', class: 'choice-tile', 'data-type': t.key, autofocus: t.key === (last || 'lesson'),
    onclick: (e) => e.currentTarget.closest('dialog').close(t.key) }, h('strong', null, t.label), h('span', { class: 'small muted' }, t.note));
  return choose({ title: 'What kind of video is it?',
    body: h('div', { class: 'stack-sm' }, VIDEO_TYPES.map(tile), h('p', { class: 'muted small' }, 'You can change this on the brief.')),
    actions: [{ key: 'cancel', label: 'Cancel' }] });
}
