// Turns a pasted transcript (plain text, timestamped lines, SRT or WebVTT) into addressable segments.
// Segment ids ("s1", "s2", ...) are what evidence links point at.

export const MAX_TRANSCRIPT_CHARS = 200_000;
const TARGET_SEGMENT_CHARS = 320;

const LINE_TS = /^\s*[[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})(?:[.,]\d{1,3})?[\])]?\s*[-–:]?\s*/;
const CUE_TS = /((?:\d{1,2}:)?\d{1,2}:\d{2})(?:[.,]\d{1,3})?\s*-->/;

export function parseTimestamp(value) {
  const parts = String(value).split(':').map(Number);
  if (parts.some((p) => !Number.isFinite(p))) return null;
  return parts.reduce((total, p) => total * 60 + p, 0);
}

export function formatTimestamp(seconds) {
  if (seconds == null) return '';
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function clean(text) {
  return text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function parseCues(lines) {
  const segments = [];
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    const cue = line.match(CUE_TS);
    if (cue) {
      if (current?.text) segments.push(current);
      current = { start: parseTimestamp(cue[1]), text: '' };
    } else if (!line) {
      if (current?.text) segments.push(current);
      current = null;
    } else if (current && !/^\d+$/.test(line)) {
      current.text = clean(`${current.text} ${line}`);
    }
  }
  if (current?.text) segments.push(current);
  return mergeShortCues(segments);
}

// Caption cues are often 2-4 seconds long; merge them so an excerpt reads as a thought, not a fragment.
function mergeShortCues(cues) {
  const merged = [];
  for (const cue of cues) {
    const last = merged[merged.length - 1];
    if (last && last.text.length + cue.text.length < TARGET_SEGMENT_CHARS * 0.75) last.text = `${last.text} ${cue.text}`;
    else merged.push({ ...cue });
  }
  return merged;
}

function parseTimestampedLines(lines) {
  const segments = [];
  for (const raw of lines) {
    const match = raw.match(LINE_TS);
    if (match) {
      segments.push({ start: parseTimestamp(match[1]), text: clean(raw.slice(match[0].length)) });
    } else if (raw.trim() && segments.length) {
      segments[segments.length - 1].text = clean(`${segments[segments.length - 1].text} ${raw}`);
    } else if (raw.trim()) {
      segments.push({ start: null, text: clean(raw) });
    }
  }
  return segments.filter((s) => s.text);
}

function parsePlain(text) {
  const segments = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    const sentences = clean(paragraph).match(/[^.!?]+(?:[.!?]+["')\]]*|$)/g) || [];
    let buffer = '';
    for (const sentence of sentences.map((s) => s.trim()).filter(Boolean)) {
      if (buffer && buffer.length + sentence.length > TARGET_SEGMENT_CHARS) {
        segments.push({ start: null, text: buffer });
        buffer = sentence;
      } else {
        buffer = buffer ? `${buffer} ${sentence}` : sentence;
      }
    }
    if (buffer) segments.push({ start: null, text: buffer });
  }
  return segments;
}

/** @returns {{id: string, start: number|null, text: string}[]} */
export function parseTranscript(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  const lines = text.split('\n').filter((l) => !/^WEBVTT/.test(l) && !/^(NOTE|STYLE|Kind:|Language:)/.test(l));
  const nonEmpty = lines.filter((l) => l.trim()).length;

  let segments;
  if (lines.some((l) => CUE_TS.test(l))) segments = parseCues(lines);
  else if (lines.filter((l) => LINE_TS.test(l)).length >= Math.max(2, nonEmpty * 0.3)) segments = parseTimestampedLines(lines);
  else segments = parsePlain(text);

  return segments.map((s, i) => ({ id: `s${i + 1}`, start: s.start, text: s.text }));
}

/** Rough video length from the last timestamp, or null when the transcript has none. */
export function transcriptDuration(segments) {
  const times = segments.map((s) => s.start).filter((t) => t != null);
  return times.length ? Math.max(...times) : null;
}
