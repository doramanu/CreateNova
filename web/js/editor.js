// Interactive thumbnail editor on a canvas: select, drag, resize, nudge, undo/redo.
// It owns a working copy of the layer document and reports changes; saving is the caller's job.

import { renderDoc } from './render.js';
import { textLayer, imageLayer, nextLayerId, MAX_LAYERS } from '/shared/layers.js';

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
    this.boxes = renderDoc(this.canvas, this.doc, { selectedId: this.selectedId, onImageLoad: () => this.render() });
    const text = this.doc.layers.map((l) => (l.type === 'image' ? 'image' : l.text)).join(' / ');
    this.canvas.setAttribute('aria-label', `Thumbnail editor. Text: ${text || 'none'}. Arrow keys move the selected text; Tab moves focus.`);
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
    if (!this.selected) return;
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

  #hit(p) {
    const sel = this.boxes[this.selectedId];
    if (sel) {
      const hx = sel.x + sel.w + 8;
      const hy = sel.y + sel.h + 8;
      if (Math.abs(p.x - hx) < 26 && Math.abs(p.y - hy) < 26) return { id: this.selectedId, mode: 'resize' };
    }
    for (const layer of [...this.doc.layers].reverse()) {
      const b = this.boxes[layer.id];
      if (b && p.x >= b.x - 10 && p.x <= b.x + b.w + 10 && p.y >= b.y - 10 && p.y <= b.y + b.h + 10) return { id: layer.id, mode: 'move' };
    }
    return null;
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
    const dx = p.x - start.x;
    const dy = p.y - start.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) this.drag.moved = true;
    if (mode === 'move') {
      layer.x = Math.round(orig.x + dx);
      layer.y = Math.round(orig.y + dy);
    } else if (layer.type === 'image') {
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
    if (layer && moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      this.update(layer.id, { x: layer.x + dx, y: layer.y + dy });
    } else if (layer && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      this.removeSelected();
    }
  }
}
