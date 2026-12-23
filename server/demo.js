import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BRAND, applyBrand, defaultLayerDoc, proceduralBackground } from '../shared/layers.js';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, rankEvidence } from '../shared/claims.js';

const fixture = (name) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

/**
 * Adds the illustrated presenter (fixtures/demo-face.png, a cartoon, not a real person) to the project's
 * images and brand kit, so the demo thumbnails show a face the way a creator's own would.
 */
function addDemoFace(store, projectId, assetsDir) {
  const bytes = fs.readFileSync(fixture('demo-face.png'));
  const id = randomUUID();
  const file = `${id}.png`;
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, file), bytes);
  const asset = store.createAsset(projectId, { id, file, format: 'png', width: 480, height: 640, bytes: bytes.length, name: 'Demo presenter (illustration).png' });
  const brand = { ...DEFAULT_BRAND, face: { assetId: asset.id, src: asset.src, width: asset.width, height: asset.height } };
  store.updateProject(projectId, { brand });
  return brand;
}

/**
 * Creates the seeded "budget microphone" project used for keyless demos and onboarding. With an assets
 * folder it also gets the illustrated presenter as its brand-kit face.
 */
export function createDemoProject(store, ownerId, { assetsDir } = {}) {
  const transcript = fs.readFileSync(fixture('demo-transcript.txt'), 'utf8');
  const { brief, variants } = JSON.parse(fs.readFileSync(fixture('demo-variants.json'), 'utf8'));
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
}

/** The face layer from the brand kit, keeping the option's own background colours. */
function withFace(doc, brand, angle) {
  if (!brand) return doc;
  const next = applyBrand(doc, brand, angle);
  next.background = doc.background;
  return next;
}
