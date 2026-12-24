import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BRAND, THUMB_W, applyBrand, defaultLayerDoc, imageLayer, proceduralBackground } from '../shared/layers.js';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, rankEvidence } from '../shared/claims.js';

const fixture = (name) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

/**
 * Adds the demo presenter (fixtures/demo-face.png, a cut-out photo of a generated person, not a real creator)
 * to the project's images and brand kit, so the demo thumbnails show a face the way a creator's own would.
 */
function addDemoFace(store, projectId, assetsDir) {
  const bytes = fs.readFileSync(fixture('demo-face.png'));
  const id = randomUUID();
  const file = `${id}.png`;
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, file), bytes);
  const asset = store.createAsset(projectId, { id, file, format: 'png', width: 700, height: 698, bytes: bytes.length, name: 'Demo presenter.png' });
  const brand = { ...DEFAULT_BRAND, face: { assetId: asset.id, src: asset.src, width: asset.width, height: asset.height } };
  store.updateProject(projectId, { brand });
  return brand;
}

/**
 * Creates the seeded "budget microphone" project used for keyless demos and onboarding. With an assets
 * folder it also gets the demo presenter as its brand-kit face.
 */
export function createDemoProject(store, ownerId, { assetsDir } = {}) {
  const transcript = fs.readFileSync(fixture('demo-transcript.txt'), 'utf8');
  const { brief, variants } = JSON.parse(fs.readFileSync(fixture('demo-variants.json'), 'utf8'));
  // All of it or none of it: a failure part-way never leaves a demo with missing options. If the rows roll back, the
  // face file already written is used by nothing, and the daily sweep of unused files removes it.
  return store.tx(() => {
    const project = store.createProject({ ...brief, transcript, isDemo: true, ownerId });
    const brand = assetsDir ? addDemoFace(store, project.id, assetsDir) : null;
    const index = indexTranscript(parseTranscript(transcript));
    for (const v of variants) {
      store.saveVariant(project.id, v.slot, {
        angle: v.angle,
        angleLabel: v.angleLabel,
        title: v.title,
        rationale: v.rationale,
        evidenceSegmentIds: rankEvidence(v.title, index).map((e) => e.segmentId),
        imagePrompt: '',
        generation: 0,
        provider: 'seed',
        note: null,
        layers: withFace(defaultLayerDoc({ thumbnailText: v.thumbnail.text, background: proceduralBackground(v.thumbnail.seed, v.thumbnail.palette) }), brand, v.angle)
      }, { source: 'seed' });
    }
    return store.getProject(project.id);
  });
}

/**
 * The face layer from the brand kit, keeping the option's own background colours. The cut-out ends at the
 * photo's right and bottom edges, so it sits in the bottom-right corner, with the headline top left.
 */
function withFace(doc, brand, angle) {
  if (!brand) return doc;
  const next = applyBrand(doc, brand, angle);
  next.background = doc.background;
  const face = next.layers.find((l) => l.role === 'face');
  if (face) {
    const { assetId, src, width, height } = brand.face;
    Object.assign(face, imageLayer(face.id, { id: assetId, src, width, height }, { maxW: 600, maxH: 700, role: 'face' }));
    face.x = THUMB_W - face.w;
    for (const l of next.layers) if (l.type === 'text') Object.assign(l, { y: 160, fontSize: 104, w: face.x - 24 - l.x });
  }
  return next;
}
