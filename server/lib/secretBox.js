// AES-256-GCM for secrets kept at rest (the Google refresh token). The key comes from the environment and never
// touches the database, so a copied database file holds no usable token.

import crypto from 'node:crypto';

/** A 32-byte key from base64 or hex text, or null if the text isn't one. */
export function parseKey(text) {
  if (!text) return null;
  const s = String(text).trim();
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  return buf.length === 32 ? buf : null;
}

export function seal(key, plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

/** The plaintext, or throws if the box was made with another key or changed. */
export function open(key, box) {
  const [v, iv, tag, ct] = String(box).split('.');
  if (v !== 'v1' || !iv || !tag || ct == null) throw new Error('not a sealed value');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}
