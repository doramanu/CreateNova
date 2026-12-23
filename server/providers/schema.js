import { ProviderError } from '../lib/errors.js';

// JSON Schema handed to model providers that support structured output.
export const VARIANT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'thumbnailText', 'rationale', 'evidenceSegmentIds', 'imagePrompt'],
  properties: {
    title: { type: 'string', description: 'YouTube title, 20-80 characters, only promising what the transcript supports' },
    thumbnailText: { type: 'string', description: '1-5 words of thumbnail text that complements (not repeats) the title' },
    rationale: { type: 'string', description: 'One sentence on why this framing fits the brief' },
    evidenceSegmentIds: { type: 'array', items: { type: 'string' }, description: 'Transcript segment ids that support the title' },
    imagePrompt: { type: 'string', description: 'Background image description, no text in the image' }
  }
};

/** Validates provider output. Anything a model returns is untrusted until it passes here. */
export function validateGeneration(raw, segmentIds) {
  const problems = [];
  const out = raw && typeof raw === 'object' ? raw : {};
  const str = (k, min, max) => {
    const v = typeof out[k] === 'string' ? out[k].replace(/\s+/g, ' ').trim() : '';
    if (v.length < min || v.length > max) problems.push(`${k} must be ${min}-${max} characters`);
    return v;
  };
  const title = str('title', 10, 100);
  const thumbnailText = str('thumbnailText', 1, 40);
  const rationale = str('rationale', 0, 400);
  const imagePrompt = str('imagePrompt', 0, 400);
  if (thumbnailText.split(' ').length > 8) problems.push('thumbnailText must be at most 8 words');
  if (!Array.isArray(out.evidenceSegmentIds)) problems.push('evidenceSegmentIds must be an array');
  if (problems.length) throw new ProviderError(`Provider returned invalid output: ${problems.join('; ')}`, { retryable: true, code: 'invalid_output' });
  const known = new Set(segmentIds);
  // Unknown ids are dropped rather than trusted; the checker recomputes evidence anyway.
  const evidenceSegmentIds = [...new Set(out.evidenceSegmentIds.filter((id) => known.has(id)))].slice(0, 6);
  return { title, thumbnailText, rationale, imagePrompt, evidenceSegmentIds };
}
