// Cuts the person out of a photo, in the browser. The model (Google's MediaPipe multiclass selfie segmenter,
// Apache-2.0) and its WebAssembly runtime are served by this app and loaded on first use, so the photo never
// goes to a third party. The mask clean-up lives in shared/cutout.js, where it is tested.

import { loadImage } from './render.js';
import { alphaFromBackground, keepMainSubjects, subjectBox, subjectShare, CUTOUT_MAX_SIDE, MIN_SUBJECT_SHARE } from '/shared/cutout.js';

const RUNTIME = '/vendor/mediapipe';
const MODEL = '/models/selfie_multiclass_256x256.tflite';

export class CutoutError extends Error {}

// The runtime also posts usage statistics to Google (odml.pa.googleapis.com) once a minute, with no way to turn
// that off. CreateNova sends nothing about its users anywhere, so those requests are answered here and never
// leave the browser. The Content-Security-Policy blocks that host too, in case this ever misses one.
const TELEMETRY = 'https://odml.pa.googleapis.com/';
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => (String(input?.url ?? input).startsWith(TELEMETRY)
  ? Promise.resolve(new Response(null, { status: 204 }))
  : realFetch(input, init));

let segmenter = null;

// The runtime writes start-up notes ("INFO: Created TensorFlow Lite XNNPACK delegate for CPU.") to console.error.
// They are not errors, so they are dropped while the model loads and runs. Anything else still gets through.
const consoleError = console.error;
let quiet = 0;
async function quietly(work) {
  if (quiet++ === 0) console.error = (...args) => (typeof args[0] === 'string' && /^INFO: /.test(args[0]) ? undefined : consoleError.apply(console, args));
  try {
    return await work();
  } finally {
    if (--quiet === 0) console.error = consoleError;
  }
}

/** Loads the model once. A failed load is not kept, so the next click tries again. */
function loadSegmenter() {
  segmenter ||= quietly(async () => {
    const { FilesetResolver, ImageSegmenter } = await import(`${RUNTIME}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${RUNTIME}/wasm`);
    return ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      outputCategoryMask: false,
      outputConfidenceMasks: true
    });
  }).catch((err) => {
    segmenter = null;
    throw new CutoutError(`The cut-out model could not be loaded (${err.message}). Check your connection and try again.`);
  });
  return segmenter;
}

/**
 * The runtime hands every image to the model through WebGL, even when the model itself runs on the CPU, so
 * without WebGL 2 it can't run at all. Asked once; the test context is released straight away.
 */
let webgl2 = null;
function hasWebGL2() {
  if (webgl2 === null) {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      webgl2 = Boolean(gl);
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      webgl2 = false;
    }
  }
  return webgl2;
}

/** True once the model has started loading in this tab. */
const cutoutReady = () => segmenter !== null;

/**
 * Cuts the people out of the image at `src`. Resolves to a transparent PNG cropped to them, and the crop as
 * fractions of the photo (so the cut-out can be put back exactly where the person was).
 * `onStage` hears 'loading', 'finding' and 'cleaning' as the work moves on.
 * @returns {Promise<{blob: Blob, crop: {x:number,y:number,w:number,h:number}}>}
 */
export async function cutOut(src, { onStage = () => {} } = {}) {
  if (!hasWebGL2()) {
    throw new CutoutError('The cut-out needs WebGL, which is turned off or unavailable in this browser. Turn on hardware acceleration in your browser settings, or upload a photo you have already cut out (a PNG with a transparent background): the outline and glow work on it too.');
  }
  const img = await loadImage(src);
  if (!img) throw new CutoutError('The photo could not be loaded. Check your connection and try again.');
  const scale = Math.min(1, CUTOUT_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.round(img.naturalWidth * scale);
  const height = Math.round(img.naturalHeight * scale);
  const photo = document.createElement('canvas');
  photo.width = width;
  photo.height = height;
  const ctx = photo.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, width, height);

  if (!cutoutReady()) onStage('loading');
  const model = await loadSegmenter();
  onStage('finding');
  const result = await quietly(() => model.segment(photo));
  let background;
  try {
    // The first confidence mask is the background class, at the size of the input.
    const mask = result.confidenceMasks?.[0];
    if (!mask || mask.width !== width || mask.height !== height) throw new CutoutError('The cut-out model returned an unexpected mask.');
    background = mask.getAsFloat32Array().slice();
  } finally {
    result.close?.();
  }

  onStage('cleaning');
  const alpha = keepMainSubjects(alphaFromBackground(background), width, height, { edge: Math.max(2, Math.round(Math.max(width, height) / 300)) });
  if (subjectShare(alpha) < MIN_SUBJECT_SHARE) {
    throw new CutoutError('No person was found in this photo. The cut-out works on people: try a photo where you fill more of the frame.');
  }
  const box = subjectBox(alpha, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < alpha.length; i++) pixels.data[i * 4 + 3] = alpha[i];
  ctx.putImageData(pixels, 0, 0);

  const out = document.createElement('canvas');
  out.width = box.w;
  out.height = box.h;
  out.getContext('2d').drawImage(photo, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
  const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
  if (!blob) throw new CutoutError('The cut-out could not be saved as an image.');
  return { blob, crop: { x: box.x / width, y: box.y / height, w: box.w / width, h: box.h / height } };
}
