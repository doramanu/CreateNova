// Background providers. "fixture" returns a seeded procedural background the browser draws. "pollinations" (a free
// image service) and "openai" (the creator's own key) generate an image server-side and store it, so exports never
// depend on a third-party URL staying alive or sending CORS headers.
// Every description is sent through backgroundPrompt(): scenes only, never people (see shared/imagePrompt.js).

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ProviderError } from '../lib/errors.js';
import { DEFAULT_PALETTES, proceduralBackground } from '../../shared/layers.js';
import { backgroundPrompt } from '../../shared/imagePrompt.js';
import { imageInfo, EXTENSION } from '../lib/imageInfo.js';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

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

/** Checks the bytes are an image CreateNova can use, and returns them with their format and size. */
function usable(buf, service) {
  const info = imageInfo(buf);
  if (!info || buf.length > MAX_IMAGE_BYTES) throw new ProviderError(`${service} returned an unusable image`, { retryable: true });
  return { buf, info };
}

/** Writes a generated image under the assets folder, named for what the bytes are. */
export async function saveImage(assetsDir, { buf, info }) {
  const file = `${randomUUID()}.${EXTENSION[info.format]}`;
  await fs.mkdir(assetsDir, { recursive: true });
  await fs.writeFile(path.join(assetsDir, file), buf);
  return { file, src: `/assets/${file}` };
}

/** The background() every generating provider offers on top of its image(): generate, store, describe. */
function withBackground(provider, assetsDir) {
  return {
    ...provider,
    async background({ projectId, angle, variation, prompt, palette }) {
      const seed = seedFrom(projectId, angle.key, variation);
      const { src } = await saveImage(assetsDir, await provider.image({ prompt, seed }));
      return { type: 'image', src, baseColor: null, palette: palette || DEFAULT_PALETTES[angle.key], seed };
    }
  };
}

/**
 * Pollinations' free tier allows one image every 45 seconds per network and answers 402 to the next one. Requests
 * are spaced out (an option waits its turn rather than failing), and a 402 waits one interval and tries once more.
 */
export function createPollinationsImageProvider({ assetsDir, fetchImpl = fetch, timeoutMs = 60_000, minIntervalMs = 46_000, now = Date.now, sleep = delay }) {
  let nextAt = 0;
  let queue = Promise.resolve();
  const turn = () => {
    const mine = queue.then(async () => {
      const wait = nextAt - now();
      if (wait > 0) await sleep(wait);
      nextAt = now() + minIntervalMs;
    });
    queue = mine.catch(() => {});
    return mine;
  };
  async function request(prompt, seed) {
    await turn();
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(backgroundPrompt(prompt))}?width=1280&height=720&seed=${seed}&nologo=true`;
    try {
      return await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new ProviderError(`Image service unreachable: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { retryable: true });
    }
  }
  return withBackground({
    name: 'pollinations',
    async image({ prompt, seed = 0 }) {
      let res = await request(prompt, seed);
      if (res.status === 402) res = await request(prompt, seed); // the free tier's pause: wait a turn, try once more
      if (res.status === 402) {
        throw new ProviderError('The free image service allows one image every 45 seconds. Try again in a minute, or set IMAGE_PROVIDER=openai with your own key.', { retryable: false });
      }
      if (!res.ok) throw new ProviderError(`Image service returned HTTP ${res.status}`, { retryable: res.status === 429 || res.status >= 500 });
      return usable(Buffer.from(await res.arrayBuffer()), 'Image service');
    }
  }, assetsDir);
}

/**
 * OpenAI's image API with the creator's own key (IMAGE_PROVIDER=openai). GPT image models answer with base64; a
 * model that answers with a URL instead is fetched once.
 */
export function createOpenAIImageProvider({ apiKey, baseUrl = 'https://api.openai.com/v1', model = 'gpt-image-2', size = '1536x1024', quality = 'medium', assetsDir, fetchImpl = fetch, timeoutMs = 120_000 }) {
  if (!apiKey) throw new Error('OPENAI_API_KEY is required for IMAGE_PROVIDER=openai');
  return withBackground({
    name: `openai:${model}`,
    async image({ prompt }) {
      let res;
      try {
        res = await fetchImpl(`${baseUrl}/images/generations`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt: backgroundPrompt(prompt), size, quality, n: 1 }),
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (err) {
        throw new ProviderError(`OpenAI unreachable: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { retryable: true });
      }
      if (!res.ok) {
        const message = (await res.json().catch(() => null))?.error?.message;
        if (res.status === 401) throw new ProviderError('OpenAI rejected the API key (OPENAI_API_KEY).', { retryable: false });
        if (res.status === 400) throw new ProviderError(`OpenAI refused this description${message ? `: ${message.slice(0, 200)}` : ''}`, { retryable: false });
        throw new ProviderError(`OpenAI returned HTTP ${res.status}${message ? `: ${message.slice(0, 200)}` : ''}`, { retryable: res.status === 429 || res.status >= 500 });
      }
      const item = (await res.json().catch(() => null))?.data?.[0];
      if (item?.b64_json) return usable(Buffer.from(item.b64_json, 'base64'), 'OpenAI');
      if (item?.url) {
        const img = await fetchImpl(item.url, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
        if (img?.ok) return usable(Buffer.from(await img.arrayBuffer()), 'OpenAI');
      }
      throw new ProviderError('OpenAI returned no image', { retryable: true });
    }
  }, assetsDir);
}
