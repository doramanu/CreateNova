// Package review: runs the promise checker on every variant and adds packaging checks
// (distinct angles, phone-size readability, title/thumbnail overlap).
// The same function runs live in the browser and authoritatively on the server at export time.

import { indexTranscript, checkCopy, tooLittleSpeech } from './claims.js';
import { contentStems, jaccard } from './text.js';
import { thumbnailTextOf, contrastRatio } from './layers.js';
import { tooCloseToReference } from './patterns.js';
import { looksAlike } from './visual.js';

export const PHONE_THUMB_WIDTH = 320; // a thumbnail in a phone feed is roughly this wide in CSS pixels
export const DUPLICATE_THRESHOLD = 0.5;

function packagingFlags(variant) {
  const flags = [];
  const title = variant.title || '';
  const doc = variant.layers;
  const thumb = thumbnailTextOf(doc);

  if (title.length > 70) flags.push({ severity: 'warning', code: 'title-truncation', field: 'title', match: `${title.length} characters`, message: `At ${title.length} characters the end of the title is likely cut off in search and suggested videos.`, evidence: [] });
  if (title && title.length < 20) flags.push({ severity: 'info', code: 'title-short', field: 'title', match: `${title.length} characters`, message: 'Short titles are fine, but this one may not say enough about the video.', evidence: [] });

  const words = thumb.split(/\s+/).filter(Boolean).length;
  if (words > 5) flags.push({ severity: 'warning', code: 'thumbnail-wordy', field: 'thumbnail', match: `${words} words`, message: `${words} words is a lot to read at phone size. Aim for five or fewer.`, evidence: [] });

  const titleStems = contentStems(title);
  const thumbStems = contentStems(thumb);
  if (thumbStems.length >= 2 && thumbStems.every((s) => titleStems.includes(s))) {
    flags.push({ severity: 'info', code: 'thumbnail-repeats-title', field: 'thumbnail', match: thumb, message: 'The thumbnail repeats the title. Text that adds something the title leaves out usually works harder.', evidence: [] });
  }

  for (const layer of doc?.layers || []) {
    if (layer.type !== 'text' || layer.hidden || !layer.text.trim()) continue;
    const phonePx = layer.fontSize * (PHONE_THUMB_WIDTH / (doc.width || 1280));
    if (phonePx < 11) flags.push({ severity: 'warning', code: 'text-too-small', field: 'thumbnail', match: layer.text, message: `"${layer.text}" renders about ${phonePx.toFixed(0)}px tall on a phone and is hard to read.`, evidence: [], layerId: layer.id });
    // Text on a box is read against the box, not the background.
    const behind = layer.box?.color || doc.background?.baseColor;
    const hasStroke = layer.stroke && layer.stroke.width >= 4;
    if (behind && !hasStroke && contrastRatio(layer.color, behind) < 3) {
      const against = layer.box ? 'its box' : 'the background';
      flags.push({ severity: 'warning', code: 'low-contrast', field: 'thumbnail', match: layer.text, message: `"${layer.text}" has low contrast against ${against} (${contrastRatio(layer.color, behind).toFixed(1)}:1). Add an outline or change the colour.`, evidence: [], layerId: layer.id });
    }
  }
  return flags;
}

/**
 * @param {Array<{id: string, slot: number, title: string, layers: object}>} variants ready variants
 * @param {Array<{id: string, text: string}>} segments parsed transcript
 * @param {{references?: Array<{id: string, title: string, channelTitle?: string}>, signatures?: Record<string, string>}} [options]
 *   reference videos linked to the brief; visual signatures of the rendered thumbnails, by variant id; the video's format
 * @returns {Record<string, {flags: object[], evidence: object[], coverage: object, counts: {error: number, warning: number, info: number}}>}
 */
export function reviewPackage(variants, segments, { references = [], signatures = null, format } = {}) {
  const index = indexTranscript(segments, { format });
  const result = {};
  for (const v of variants) {
    const title = checkCopy(v.title, index, 'title');
    const thumb = checkCopy(thumbnailTextOf(v.layers), index, 'thumbnail');
    result[v.id] = { flags: [...title.flags, ...thumb.flags, ...packagingFlags(v)], evidence: title.evidence, coverage: title.coverage };
  }
  // Distinct angles: three near-identical titles are one idea, not a test.
  for (let i = 0; i < variants.length; i++) {
    for (let j = i + 1; j < variants.length; j++) {
      const a = variants[i];
      const b = variants[j];
      const sim = jaccard(contentStems(a.title), contentStems(b.title));
      if (sim >= DUPLICATE_THRESHOLD) {
        for (const [self, other] of [[a, b], [b, a]]) {
          result[self.id].flags.push({ severity: 'warning', code: 'duplicate-angle', field: 'title', match: other.title,
            message: `This title is ${Math.round(sim * 100)}% the same as option ${other.slot + 1}. A test only teaches you something when the options differ.`, evidence: [] });
        }
      }
    }
  }
  // Originality guard: references should shape the structure, not supply the wording.
  for (const v of variants) {
    for (const ref of references) {
      if (!tooCloseToReference(v.title, ref.title)) continue;
      result[v.id].flags.push({ severity: 'warning', code: 'too-close-to-reference', field: 'title', match: ref.title, referenceId: ref.id,
        message: `This title reads a lot like "${ref.title}"${ref.channelTitle ? ` (${ref.channelTitle})` : ''}. Borrow the structure, not the wording.`, evidence: [] });
    }
  }
  // Visual distinctness: the same point for thumbnails. Advisory only, never an error.
  if (signatures) {
    for (let i = 0; i < variants.length; i++) {
      for (let j = i + 1; j < variants.length; j++) {
        const a = variants[i];
        const b = variants[j];
        if (!looksAlike(signatures[a.id], signatures[b.id])) continue;
        for (const [self, other] of [[a, b], [b, a]]) {
          result[self.id].flags.push({ severity: 'warning', code: 'thumbnail-looks-alike', field: 'thumbnail', match: `option ${other.slot + 1}`,
            message: `This thumbnail looks almost the same as option ${other.slot + 1}'s. A test only teaches you something when the options differ: change the layout or the colours.`, evidence: [] });
        }
      }
    }
  }
  for (const r of Object.values(result)) {
    r.thin = tooLittleSpeech(segments);
    r.counts = { error: 0, warning: 0, info: 0 };
    for (const f of r.flags) r.counts[f.severity]++;
  }
  return result;
}
