// Interactive thumbnail editor on a canvas: select, drag (snapping to the frame and other layers), resize, nudge,
// duplicate, hide, lock, undo/redo.
// It owns a working copy of the layer document and reports changes; saving is the caller's job.

import { renderDoc } from './render.js';
import { textLayer, imageLayer, shapeLayer, stickerLayer, duplicateLayer, nextLayerId, toBoxFrame, MAX_LAYERS, SHAPES } from '/shared/layers.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
const HISTORY_LIMIT = 60;

export class ThumbnailEditor {
  /**
   * @param {HTMLCanvasElement} canvas 1280x720 backing store, scaled by CSS
   * @param {{onChange: (doc: object) => void, onSelect: (layer: object|null) => void}} hooks
   */
  constructor(canvas, { onChange, onSelect }) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.onSelect = onSelect;
    this.doc = null;
    this.selectedId = null;
    this.boxes = {};
    this.past = [];
    this.future = [];
    this.drag = null;
    this.guides = [];

    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.addEventListener('pointerdown', (e) => this.#down(e));
    canvas.addEventListener('pointermove', (e) => this.#move(e));
    canvas.addEventListener('pointerup', (e) => this.#up(e));
    canvas.addEventListener('pointercancel', (e) => this.#up(e));
    canvas.addEventListener('keydown', (e) => this.#key(e));
  }

  load(doc) {
    this.doc = clone(doc);
    this.past = [];
    this.future = [];
    if (!this.doc.layers.some((l) => l.id === this.selectedId)) this.selectedId = this.doc.layers[0]?.id || null;
    this.render();
    this.onSelect(this.selected);
  }

  get selected() {
    return this.doc?.layers.find((l) => l.id === this.selectedId) || null;
  }

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  render() {
    if (!this.doc) return;
    this.boxes = renderDoc(this.canvas, this.doc, { selectedId: this.selectedId, onImageLoad: () => this.render(), guides: this.guides });
    const text = this.doc.layers.filter((l) => !l.hidden).map((l) => (l.type === 'text' ? l.text : l.type === 'shape' ? SHAPES[l.shape].toLowerCase() : l.type === 'sticker' ? l.emoji : 'image')).join(' / ');
    this.canvas.setAttribute('aria-label', `Thumbnail editor. Layers: ${text || 'none'}. Arrow keys move the selected layer; Ctrl+D duplicates it; Tab moves focus.`);
  }

  /** Record the current state before a change so it can be undone. */
  #checkpoint() {
    this.past.push(clone(this.doc));
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
  }

  #changed() {
    this.render();
    this.onChange(clone(this.doc));
  }

  update(layerId, patch, { checkpoint = true } = {}) {
    const layer = this.doc.layers.find((l) => l.id === layerId);
    if (!layer) return;
    if (checkpoint) this.#checkpoint();
    Object.assign(layer, patch);
    this.#changed();
  }

  select(id) {
    this.selectedId = id;
    this.render();
    this.onSelect(this.selected);
  }

  addText(style = {}) {
    if (this.doc.layers.length >= MAX_LAYERS) return false;
    this.#checkpoint();
    const layer = textLayer(nextLayerId(this.doc, 't'), 'NEW TEXT', { y: 80, fontSize: 72, w: 700, ...style });
    this.doc.layers.push(layer);
    this.selectedId = layer.id;
    this.#changed();
    this.onSelect(this.selected);
    return true;
  }

  #add(layer) {
    if (this.doc.layers.length >= MAX_LAYERS) return false;
    this.#checkpoint();
    this.doc.layers.push(layer);
    this.selectedId = layer.id;
    this.#changed();
    this.onSelect(this.selected);
    return true;
  }

  /** Replaces every layer with `doc`'s (a template, say) as one undoable step, and selects its first text. */
  replaceLayers(doc) {
    this.#checkpoint();
    this.doc = { ...clone(doc), background: this.doc.background };
    this.selectedId = (this.doc.layers.find((l) => l.type === 'text') || this.doc.layers[0])?.id || null;
    this.#changed();
    this.onSelect(this.selected);
  }

  /** Adds an arrow, circle or box in front of everything. */
  addShape(shape, style = {}) { return this.#add(shapeLayer(nextLayerId(this.doc, 's'), shape, style)); }

  addSticker(emoji) { return this.#add(stickerLayer(nextLayerId(this.doc, 'k'), emoji)); }

  /** A copy of the selected layer just in front of it. */
  duplicateSelected() {
    const layer = this.selected;
    if (!layer || this.doc.layers.length >= MAX_LAYERS) return false;
    this.#checkpoint();
    const copy = duplicateLayer(this.doc, layer);
    this.doc.layers.splice(this.doc.layers.indexOf(layer) + 1, 0, copy);
    this.selectedId = copy.id;
    this.#changed();
    this.onSelect(this.selected);
    return true;
  }

  /** Hides or shows, locks or unlocks a layer. A hidden layer is not exported; a locked one can't be moved on the canvas. */
  toggle(layerId, key) {
    const layer = this.doc.layers.find((l) => l.id === layerId);
    if (!layer || !['hidden', 'locked'].includes(key)) return;
    this.#checkpoint();
    if (layer[key]) delete layer[key]; else layer[key] = true;
    this.#changed();
    this.onSelect(this.selected);
  }

  /** Adds an uploaded image as a layer, fitted inside the frame and kept in proportion. */
  addImage(asset) {
    if (this.doc.layers.length >= MAX_LAYERS) return false;
    this.#checkpoint();
    const layer = imageLayer(nextLayerId(this.doc, 'i'), asset);
    // New images go behind existing text so the words stay readable.
    const firstText = this.doc.layers.findIndex((l) => l.type === 'text');
    this.doc.layers.splice(firstText === -1 ? this.doc.layers.length : firstText, 0, layer);
    this.selectedId = layer.id;
    this.#changed();
    this.onSelect(this.selected);
    return true;
  }

  /** Puts `asset` in place of an image layer's picture, at `box`, as one undoable step (a cut-out, for example). */
  replaceImage(layerId, asset, box, extra = {}) {
    const layer = this.doc.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'image') return;
    this.#checkpoint();
    Object.assign(layer, { assetId: asset.id, src: asset.src, ...box, ...extra });
    this.#changed();
    this.onSelect(this.selected);
  }

  /** Moves the selected layer one step towards the front (+1) or back (-1). */
  moveSelected(direction) {
    const i = this.doc.layers.findIndex((l) => l.id === this.selectedId);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= this.doc.layers.length) return;
    this.#checkpoint();
    [this.doc.layers[i], this.doc.layers[j]] = [this.doc.layers[j], this.doc.layers[i]];
    this.#changed();
    this.onSelect(this.selected);
  }

  setBackgroundImage(asset) {
    this.#checkpoint();
    const previous = this.doc.background.type === 'procedural' ? this.doc.background : this.doc.background.previous;
    this.doc.background = { type: 'image', src: asset.src, assetId: asset.id, baseColor: null, previous };
    this.#changed();
  }

  /** Back to the generated background the option had before a photo replaced it. */
  clearBackgroundImage() {
    if (this.doc.background.type !== 'image' || !this.doc.background.previous) return;
    this.#checkpoint();
    this.doc.background = this.doc.background.previous;
    this.#changed();
  }

  removeSelected() {
    if (!this.selected || this.selected.locked) return;
    this.#checkpoint();
    this.doc.layers = this.doc.layers.filter((l) => l.id !== this.selectedId);
    this.selectedId = this.doc.layers[0]?.id || null;
    this.#changed();
    this.onSelect(this.selected);
  }

  undo() {
    if (!this.past.length) return;
    this.future.push(clone(this.doc));
    this.doc = this.past.pop();
    this.#afterHistory();
  }

  redo() {
    if (!this.future.length) return;
    this.past.push(clone(this.doc));
    this.doc = this.future.pop();
    this.#afterHistory();
  }

  #afterHistory() {
    if (!this.doc.layers.some((l) => l.id === this.selectedId)) this.selectedId = this.doc.layers[0]?.id || null;
    this.#changed();
    this.onSelect(this.selected);
  }

  #point(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) / rect.width) * this.doc.width, y: ((e.clientY - rect.top) / rect.height) * this.doc.height };
  }

  /** What is under `p`: the selected layer's resize handle, else the frontmost unlocked layer. Turned layers are tested in their own frame. */
  #hit(p) {
    const sel = this.boxes[this.selectedId];
    if (sel && !this.selected?.locked) {
      const q = toBoxFrame(sel, p);
      if (Math.abs(q.x - (sel.x + sel.w + 8)) < 26 && Math.abs(q.y - (sel.y + sel.h + 8)) < 26) return { id: this.selectedId, mode: 'resize' };
    }
    for (const layer of [...this.doc.layers].reverse()) {
      const b = this.boxes[layer.id];
      if (!b || layer.locked) continue;
      const q = toBoxFrame(b, p);
      if (q.x >= b.x - 10 && q.x <= b.x + b.w + 10 && q.y >= b.y - 10 && q.y <= b.y + b.h + 10) return { id: layer.id, mode: 'move' };
    }
    return null;
  }

  /**
   * Pulls a moving box onto the frame's edges and centre lines, and onto other layers' edges and centres, when one
   * of its own is within a few screen pixels. Returns the snapped position and the lines it snapped to.
   */
  #snap(id, box, x, y) {
    const rect = this.canvas.getBoundingClientRect();
    const tolerance = 6 * (this.doc.width / (rect.width || this.doc.width));
    const xs = [0, this.doc.width / 2, this.doc.width];
    const ys = [0, this.doc.height / 2, this.doc.height];
    for (const [other, b] of Object.entries(this.boxes)) {
      if (other === id) continue;
      xs.push(b.x, b.x + b.w / 2, b.x + b.w);
      ys.push(b.y, b.y + b.h / 2, b.y + b.h);
    }
    const nearest = (start, size, targets) => {
      let best = null;
      for (const offset of [0, size / 2, size]) {
        for (const t of targets) {
          const d = t - (start + offset);
          if (Math.abs(d) <= tolerance && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t };
        }
      }
      return best;
    };
    const sx = nearest(x, box.w, xs);
    const sy = nearest(y, box.h, ys);
    return { x: x + (sx?.d || 0), y: y + (sy?.d || 0), guides: [...(sx ? [{ x: sx.at }] : []), ...(sy ? [{ y: sy.at }] : [])] };
  }

  #down(e) {
    if (!this.doc) return;
    const p = this.#point(e);
    const hit = this.#hit(p);
    if (!hit) { this.select(null); return; }
    if (hit.id !== this.selectedId) this.select(hit.id);
    const layer = this.selected;
    this.drag = { mode: hit.mode, start: p, orig: { x: layer.x, y: layer.y, w: layer.w, h: layer.h, fontSize: layer.fontSize }, before: clone(this.doc), moved: false };
    this.canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  #move(e) {
    if (!this.doc) return;
    const p = this.#point(e);
    if (!this.drag) {
      const hit = this.#hit(p);
      this.canvas.style.cursor = hit?.mode === 'resize' ? 'nwse-resize' : hit ? 'move' : 'default';
      return;
    }
    const { start, orig, mode } = this.drag;
    const layer = this.selected;
    let dx = p.x - start.x;
    let dy = p.y - start.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) this.drag.moved = true;
    if (mode === 'resize') {
      // A turned layer grows along its own sides.
      const box = this.boxes[layer.id];
      const a = toBoxFrame({ ...box, x: 0, y: 0, w: 0, h: 0 }, { x: dx, y: dy });
      dx = a.x;
      dy = a.y;
    }
    if (mode === 'move') {
      // Alt drags freely.
      const snapped = e.altKey ? { x: orig.x + dx, y: orig.y + dy, guides: [] } : this.#snap(layer.id, this.boxes[layer.id], orig.x + dx, orig.y + dy);
      layer.x = Math.round(snapped.x);
      layer.y = Math.round(snapped.y);
      this.guides = snapped.guides;
    } else if (layer.type === 'shape') {
      // Shapes stretch freely: a longer arrow, a wider box.
      layer.w = Math.round(Math.min(2400, Math.max(20, orig.w + dx)));
      layer.h = Math.round(Math.min(2400, Math.max(20, orig.h + dy)));
    } else if (layer.type === 'image' || layer.type === 'sticker') {
      // Images scale in proportion; text reflows.
      const factor = Math.min(4, Math.max(0.1, (orig.w + dx) / orig.w));
      layer.w = Math.round(Math.min(2400, Math.max(20, orig.w * factor)));
      layer.h = Math.round(Math.min(2400, Math.max(20, orig.h * factor)));
    } else {
      const factor = Math.max(0.2, (orig.w + dx) / orig.w);
      layer.w = Math.round(Math.min(2400, Math.max(60, orig.w * factor)));
      layer.fontSize = Math.round(Math.min(400, Math.max(12, orig.fontSize * factor)));
    }
    this.render();
  }

  #up() {
    if (!this.drag) return;
    const { moved, before } = this.drag;
    this.drag = null;
    if (this.guides.length) { this.guides = []; this.render(); }
    if (moved) {
      this.past.push(before);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
      this.future = [];
      this.onChange(clone(this.doc));
      this.onSelect(this.selected);
    }
  }

  #key(e) {
    const layer = this.selected;
    const step = e.shiftKey ? 20 : 4;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (layer && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      this.duplicateSelected();
    } else if (layer?.locked) {
      // A locked layer stays where it is.
    } else if (layer && moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      this.update(layer.id, { x: layer.x + dx, y: layer.y + dy });
    } else if (layer && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      this.removeSelected();
    }
  }
}
