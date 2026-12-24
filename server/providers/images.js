// Background providers. "fixture" returns a seeded procedural background the browser draws;
// "pollinations" (the image service the original CreateNova used) fetches an image server-side and stores it,
// so exports never depend on a third-party URL staying alive or sending CORS headers.

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { ProviderError } from '../lib/errors.js';
import { DEFAULT_PALETTES, proceduralBackground } from '../../shared/layers.js';
import { imageInfo, EXTENSION } from '../lib/imageInfo.js';

export function seedFrom(...parts) {
  return createHash('sha256').update(parts.join('|')).digest().readUInt32BE(0);
}

export function createFixtureImageProvider() {
  return {
    name: 'fixture',
    async background({ projectId, angle, variation, palette }) {
      return proceduralBackground(seedFrom(projectId, angle.key, variation), palette || DEFAULT_PALETTES[angle.key] || DEFAULT_PALETTES.custom);
    }
  };
}

export function createPollinationsImageProvider({ assetsDir, fetchImpl = fetch, timeoutMs = 60_000 }) {
  return {
    name: 'pollinations',
    async background({ projectId, angle, variation, prompt, palette }) {
      const seed = seedFrom(projectId, angle.key, variation);
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1280&height=720&seed=${seed}&nologo=true`;
      let res;
      try {
        res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        throw new ProviderError(`Image service unreachable: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { retryable: true });
      }
      if (!res.ok) throw new ProviderError(`Image service returned HTTP ${res.status}`, { retryable: res.status === 429 || res.status >= 500 });
      const buf = Buffer.from(await res.arrayBuffer());
      const info = imageInfo(buf);
      if (!info || buf.length > 8 * 1024 * 1024) throw new ProviderError('Image service returned an unusable image', { retryable: true });
      const file = `${randomUUID()}.${EXTENSION[info.format]}`; // named for what the bytes are, WebP included
      await fs.mkdir(assetsDir, { recursive: true });
      await fs.writeFile(path.join(assetsDir, file), buf);
      return { type: 'image', src: `/assets/${file}`, baseColor: null, palette: palette || DEFAULT_PALETTES[angle.key], seed };
    }
  };
}
