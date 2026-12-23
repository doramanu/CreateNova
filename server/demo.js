import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultLayerDoc, proceduralBackground } from '../shared/layers.js';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, rankEvidence } from '../shared/claims.js';

const fixture = (name) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

/** Creates the seeded "budget microphone" project used for keyless demos and onboarding. */
export function createDemoProject(store, ownerId) {
  const transcript = fs.readFileSync(fixture('demo-transcript.txt'), 'utf8');
  const { brief, variants } = JSON.parse(fs.readFileSync(fixture('demo-variants.json'), 'utf8'));
  const project = store.createProject({ ...brief, transcript, isDemo: true, ownerId });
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
      layers: defaultLayerDoc({ thumbnailText: v.thumbnail.text, background: proceduralBackground(v.thumbnail.seed, v.thumbnail.palette) })
    }, { source: 'seed' });
  }
  return store.getProject(project.id);
}
