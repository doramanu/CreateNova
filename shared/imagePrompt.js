// Descriptions for generated backgrounds. A background is a scene: CreateNova never generates people, so the
// creator's face only ever comes from their own photo, and nobody real is put into a thumbnail.

export const MAX_IMAGE_PROMPT = 400;

// Words that ask for a person. Checked on descriptions a creator types; generated descriptions get the same
// "no people" instruction appended either way.
const PEOPLE = /\b(?:person|people|persons|man|men|woman|women|boy|boys|girl|girls|guy|guys|lady|ladies|kid|kids|child|children|baby|babies|teen|teenager|human|humans|crowd|face|faces|portrait|portraits|selfie|selfies|headshot|celebrity|celebrities|influencer|youtuber|streamer|actor|actress|singer|rapper|politician|me|myself|my face|him|her|he|she)\b/i;

/** The first word that asks for a person, or null. */
export function peopleIn(text) {
  return String(text || '').match(PEOPLE)?.[0] ?? null;
}

/** The description sent to the image service: trimmed, capped, and told to leave people, faces and text out. */
export function backgroundPrompt(text) {
  const base = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '').slice(0, MAX_IMAGE_PROMPT);
  return `${base}. A background scene only: no people, no faces, no hands, no text, no letters, no logos, no watermark. Leave calm space on the left for a headline.`;
}

/** A starting description for an option that has none: the video's topic in the option's mood. */
export function defaultImagePrompt({ topic, title, angleLabel }) {
  const subject = String(topic || title || 'a creator\'s desk').trim();
  return `${subject}, ${String(angleLabel || 'bold').toLowerCase()} mood, cinematic lighting, shallow depth of field`;
}
