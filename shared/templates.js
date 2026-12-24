// Thumbnail templates: proven creator layouts, filled with the option's own words, the brand kit and the face.
// A template never writes new claims: its words come from the option's thumbnail text and title (both already
// checked against the transcript), plus layout labels such as BEFORE, AFTER and VS.

import { THUMB_W, THUMB_H, FONT_STYLES, textLayer, shapeLayer, stickerLayer, thumbnailTextOf, textWords } from './layers.js';

/** Words worth showing: punctuation-only tokens such as "/" or "-" are dropped. */
const wordsOf = (text) => textWords(text).filter((w) => /[\p{L}\p{N}]/u.test(w));

// A price, a count, a percentage or a multiplier, with its unit: "$45", "3", "40%", "10x", "2.5k".
const NUMBER = /(?<![\p{L}\d.,])(?:[$£€₹]\s?\d[\d,]*(?:\.\d+)?[kKmM]?|\d[\d,]*(?:\.\d+)?\s?(?:%|x|X|k|K|M)?)(?![\p{L}\d])/u;
const VERSUS = /^(.+?)\s+(?:vs\.?|versus)\s+(.+)$/i;

/**
 * What a template has to work with, from the option and the brand kit.
 * @param {object} doc the option's current layer document
 * @param {{title?: string, brand?: object}} options
 */
export function templateInputs(doc, { title = '', brand = null } = {}) {
  const text = thumbnailTextOf(doc);
  const words = wordsOf(text).map((w) => w.toUpperCase());
  const titleWords = wordsOf(title).map((w) => w.toUpperCase());
  const style = doc.layers.find((l) => l.type === 'text') || {};
  const photos = doc.layers.filter((l) => l.type === 'image' && !l.hidden);
  let face = photos.find((l) => l.role === 'face') || [...photos].sort((a, b) => b.w * b.h - a.w * a.h)[0] || null;
  if (!face && brand?.face) {
    const f = brand.face;
    face = { type: 'image', assetId: f.assetId, src: f.src, x: 0, y: 0, w: f.width, h: f.height, role: 'face' };
  }
  // The number comes from the thumbnail text if it has one, else from the title.
  const inText = text.match(NUMBER);
  const inTitle = title.match(NUMBER);
  const number = (inText || inTitle)?.[0].replace(/\s+/g, '').toUpperCase() || null;
  const rest = inText ? wordsOf(text.replace(inText[0], ' ')).map((w) => w.toUpperCase()) : words;
  const vs = (text.match(VERSUS) || title.match(VERSUS));
  const sides = vs ? [vs[1], vs[2]].map((s) => wordsOf(s).slice(-2).join(' ').toUpperCase()) : null;
  return {
    words: words.length ? words : titleWords.slice(0, 4),
    number,
    rest,
    versus: sides?.every(Boolean) ? sides : null,
    face,
    photos,
    font: brand?.font || style.font || 'display',
    textColor: brand?.textColor || style.color || '#ffffff',
    strokeColor: brand?.strokeColor || style.stroke?.color || '#000000',
    accent: brand?.palette?.[2] || '#ffd60a',
    panel: brand?.palette?.[1] || '#e11d48'
  };
}

/** A photo layer fitted inside `box`, keeping its proportions, its outline and glow, sitting on the box's bottom. */
function fit(photo, id, box, { align = 'center' } = {}) {
  const scale = Math.min(box.w / photo.w, box.h / photo.h);
  const w = Math.round(photo.w * scale);
  const h = Math.round(photo.h * scale);
  const x = align === 'right' ? box.x + box.w - w : align === 'left' ? box.x : box.x + Math.round((box.w - w) / 2);
  const layer = { id, type: 'image', assetId: photo.assetId, src: photo.src, x, y: box.y + box.h - h, w, h, opacity: 1 };
  for (const k of ['outline', 'glow', 'adjust', 'flip', 'role']) if (photo[k] !== undefined) layer[k] = photo[k];
  return layer;
}

function text(id, words, ins, overrides) {
  return textLayer(id, words, {
    font: ins.font, weight: FONT_STYLES[ins.font]?.weight ?? 900, color: ins.textColor, stroke: { color: ins.strokeColor, width: 10 }, ...overrides
  });
}

const half = THUMB_W / 2;

/**
 * Each template: a name, a one-line hint, `fits` (why it can't be used, or null) and `layers` (the new layers).
 * The background is kept, so the option keeps its colours or photo.
 */
export const TEMPLATES = [
  {
    id: 'face-words',
    name: 'Face + 3 words',
    hint: 'Your face on the right, three big words beside it, the last one in colour.',
    fits: (ins) => (ins.words.length ? null : 'This option has no words to show.'),
    layers(ins) {
      const words = ins.words.slice(0, 3);
      return [
        ...(ins.face ? [fit(ins.face, 'i1', { x: 690, y: 40, w: 590, h: 680 }, { align: 'right' })] : []),
        text('t1', words.join(' '), ins, { x: 60, y: 170, w: ins.face ? 620 : 1160, fontSize: 150, effect: 'hard', highlight: { color: ins.accent, words: [words.length - 1] } })
      ];
    }
  },
  {
    id: 'big-number',
    name: 'Big number',
    hint: 'The number from the title or text, huge, with a few words under it.',
    fits: (ins) => (ins.number ? null : 'Needs a number in the thumbnail text or title.'),
    layers(ins) {
      const rest = ins.rest.slice(0, 3).join(' ');
      return [
        ...(ins.face ? [fit(ins.face, 'i1', { x: 720, y: 40, w: 560, h: 680 }, { align: 'right' })] : []),
        text('t1', ins.number, ins, { x: 60, y: 80, w: 660, fontSize: 300, color: ins.accent, effect: 'hard' }),
        ...(rest ? [text('t2', rest, ins, { x: 60, y: 450, w: 640, fontSize: 96, box: { style: 'lines', color: ins.panel }, effect: 'none' })] : [])
      ];
    }
  },
  {
    id: 'before-after',
    name: 'Before / after',
    hint: 'Two halves, the before side dimmed and in grey, with an arrow to the after.',
    fits: () => null,
    layers(ins) {
      const [first, second] = ins.photos.length >= 2 ? ins.photos : [null, ins.face];
      return [
        shapeLayer('s1', 'box', { x: 0, y: 0, w: half, h: THUMB_H, color: '#000000', fill: true, line: 4, outline: { color: '#000000', width: 0 }, opacity: 0.45 }),
        // The before photo in grey, so the change reads at a glance.
        ...(first ? [{ ...fit(first, 'i1', { x: 20, y: 140, w: half - 40, h: THUMB_H - 140 }), adjust: { saturation: 0, brightness: 90 } }] : []),
        ...(second ? [fit(second, 'i2', { x: half + 20, y: 140, w: half - 40, h: THUMB_H - 140 })] : []),
        text('t1', 'BEFORE', ins, { x: 40, y: 40, w: 520, fontSize: 96, color: '#ffffff', box: { style: 'lines', color: '#4b5563' }, effect: 'none' }),
        text('t2', 'AFTER', ins, { x: half + 40, y: 40, w: 520, fontSize: 96, color: '#ffffff', box: { style: 'lines', color: ins.panel }, effect: 'none' }),
        shapeLayer('s2', 'arrow', { x: half - 90, y: 300, w: 180, h: 120, color: ins.accent, outline: { color: '#000000', width: 6 } })
      ];
    }
  },
  {
    id: 'versus',
    name: 'Versus',
    hint: 'Two things side by side with a VS badge, from "A vs B" in the title or text.',
    fits: (ins) => (ins.versus ? null : 'Needs "A vs B" in the thumbnail text or title.'),
    layers(ins) {
      const [a, b] = ins.versus;
      const [left, right] = ins.photos.length >= 2 ? ins.photos : [null, null];
      return [
        ...(left ? [fit(left, 'i1', { x: 20, y: 200, w: half - 120, h: THUMB_H - 200 })] : []),
        ...(right ? [fit(right, 'i2', { x: half + 100, y: 200, w: half - 120, h: THUMB_H - 200 })] : []),
        text('t1', a, ins, { x: 40, y: 50, w: half - 140, fontSize: 110, effect: 'hard' }),
        text('t2', b, ins, { x: half + 100, y: 50, w: half - 140, fontSize: 110, align: 'right', color: ins.accent, effect: 'hard' }),
        shapeLayer('s1', 'circle', { x: half - 90, y: 270, w: 180, h: 180, color: '#e11d48', fill: true, line: 4, outline: { color: '#ffffff', width: 8 } }),
        text('t3', 'VS', ins, { x: half - 90, y: 312, w: 180, fontSize: 96, align: 'center', color: '#ffffff', stroke: { color: '#000000', width: 0 }, effect: 'none' })
      ];
    }
  },
  {
    id: 'arrow-reveal',
    name: 'Arrow reveal',
    hint: 'You on the left, an arrow pointing at a circled spot. Move the circle onto the detail.',
    fits: (ins) => (ins.words.length ? null : 'This option has no words to show.'),
    layers(ins) {
      return [
        ...(ins.face ? [fit(ins.face, 'i1', { x: 0, y: 150, w: 520, h: 570 }, { align: 'left' })] : []),
        shapeLayer('s1', 'circle', { x: 820, y: 250, w: 360, h: 360, color: '#ff2d2d', fill: false, line: 18, outline: { color: '#ffffff', width: 6 } }),
        shapeLayer('s2', 'arrow', { x: 520, y: 380, w: 280, h: 140, rotation: -15, color: '#ff2d2d', outline: { color: '#ffffff', width: 6 } }),
        text('t1', ins.words.slice(0, 3).join(' '), ins, { x: 520, y: 40, w: 720, fontSize: 110, effect: 'hard' })
      ];
    }
  },
  {
    id: 'headline',
    name: 'Headline bar',
    hint: 'All the words on a bar across the top, your face below.',
    fits: (ins) => (ins.words.length ? null : 'This option has no words to show.'),
    layers(ins) {
      return [
        ...(ins.face ? [fit(ins.face, 'i1', { x: 760, y: 220, w: 520, h: 500 }, { align: 'right' })] : []),
        text('t1', ins.words.slice(0, 5).join(' '), ins, { x: 60, y: 50, w: 1160, fontSize: 112, align: 'center', box: { style: 'block', color: ins.panel }, effect: 'none' })
      ];
    }
  },
  {
    id: 'shock',
    name: 'Shock',
    hint: 'Two glowing words, your face and a reaction sticker.',
    fits: (ins) => (ins.words.length ? null : 'This option has no words to show.'),
    layers(ins) {
      const words = ins.words.slice(0, 2);
      return [
        ...(ins.face ? [fit(ins.face, 'i1', { x: 640, y: 60, w: 600, h: 660 }, { align: 'center' })] : []),
        text('t1', words.join(' '), ins, { x: 60, y: 200, w: 600, fontSize: 160, color: ins.accent, effect: 'glow', effectColor: ins.accent, tilt: -4 }),
        stickerLayer('k1', '😱', { x: 1060, y: 40, w: 180, h: 180, rotation: 12 })
      ];
    }
  }
];

/**
 * The option's layer document laid out with template `id`, keeping its background.
 * @returns {{doc: object|null, reason: string|null}} the new document, or why the template doesn't fit this option
 */
export function applyTemplate(id, doc, options = {}) {
  const template = TEMPLATES.find((t) => t.id === id);
  if (!template) return { doc: null, reason: 'Unknown template.' };
  const ins = templateInputs(doc, options);
  const reason = template.fits(ins);
  if (reason) return { doc: null, reason };
  return { doc: { width: THUMB_W, height: THUMB_H, background: doc.background, layers: template.layers(ins) }, reason: null };
}
