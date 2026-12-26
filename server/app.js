import express from 'express';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { HttpError, ProviderError, badRequest, notFound, conflict } from './lib/errors.js';
import { requestLogger } from './lib/log.js';
import { imageInfo, decodeDataUrl, EXTENSION } from './lib/imageInfo.js';
import { createZip } from './lib/zip.js';
import { createDemoProject } from './demo.js';
import { MAX_TRANSCRIPT_CHARS, parseTranscript } from '../shared/transcript.js';
import { validateLayerDoc, validateBrand, assetSources, thumbnailTextOf, THUMB_W, THUMB_H, DEFAULT_BRAND } from '../shared/layers.js';
import { summarizeJobs } from './metrics.js';
import { reviewPackage } from '../shared/review.js';
import { VIDEO_FORMATS } from '../shared/claims.js';
import { FLAG_CODES } from '../shared/claims.js';
import { VERDICTS, REASONS, QUIETABLE, isFlagKey } from '../shared/feedback.js';
import { visualSignature, looksAlike } from '../shared/visual.js';
import { decodePng } from './lib/png.js';
import { ANGLES } from '../shared/angles.js';
import { researchRouter } from './routes/research.js';
import { radarRouter } from './routes/radar.js';
import { demandRouter } from './routes/demand.js';
import { resultsRouter } from './routes/results.js';
import { learningRouter } from './routes/learning.js';
import { analyticsRouter } from './routes/analytics.js';
import { earlyRouter } from './routes/early.js';
import { EarlyTracker } from './early.js';
import { googleRouter } from './routes/google.js';
import { AnalyticsConnection } from './analyticsConnection.js';
import { guard, appReads, ipKey, requireUser, requirePolicy, authRouter } from './auth.js';
import { privacyPage } from './privacy.js';
import { access } from './access.js';
import { validateUploadKit } from '../shared/upload.js';
import { lineageRef } from './retention.js';
import { peopleIn, MAX_IMAGE_PROMPT } from '../shared/imagePrompt.js';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
export const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024; // YouTube's custom thumbnail limit
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_ASSETS_PER_PROJECT = 40;
// A ceiling no creator reaches by working (there is no deleting an export), so one account can't fill the disk.
export const MAX_EXPORTS_PER_PROJECT = 100;
const MEDIAPIPE_FILES = new Set(['/vision_bundle.mjs', '/wasm/vision_wasm_internal.js', '/wasm/vision_wasm_internal.wasm']);

const FIELD_LIMITS = { title: 120, topic: 120, audience: 400, goal: 600, transcript: MAX_TRANSCRIPT_CHARS };

function projectFields(body, { partial }) {
  const out = {};
  for (const [key, max] of Object.entries(FIELD_LIMITS)) {
    if (body?.[key] === undefined) continue;
    if (typeof body[key] !== 'string') throw badRequest(`${key} must be a string`);
    const value = key === 'transcript' ? body[key] : body[key].trim();
    if (value.length > max) {
      throw new HttpError(413, 'too_long', key === 'transcript'
        ? `Transcript is ${value.length.toLocaleString()} characters; the limit is ${max.toLocaleString()}. Trim intros, outros or sponsor reads.`
        : `${key} must be at most ${max} characters`);
    }
    out[key] = value;
  }
  if (body?.format !== undefined) {
    if (!VIDEO_FORMATS.includes(body.format)) throw badRequest(`format must be one of ${VIDEO_FORMATS.join(', ')}`);
    out.format = body.format;
  }
  if (body?.brand !== undefined) {
    const brand = { ...DEFAULT_BRAND, ...body.brand };
    const problems = validateBrand(brand);
    if (problems.length) throw badRequest('Invalid brand kit', problems);
    out.brand = { palette: brand.palette, textColor: brand.textColor, strokeColor: brand.strokeColor, font: brand.font, face: brand.face };
  }
  if (body?.plannedFor !== undefined) {
    const d = body.plannedFor;
    const t = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN;
    // Round-tripping rejects dates that roll over, like 2026-02-31.
    if (d !== null && (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d)) {
      throw badRequest('plannedFor must be a date (YYYY-MM-DD) or null');
    }
    out.plannedFor = d;
  }
  if (!partial && !out.title) throw badRequest('title is required');
  if (partial && out.title === '') throw badRequest('title cannot be empty');
  return out;
}

const STUDIO_HANDOFF = [
  'Upload the video in YouTube Studio as usual.',
  'If your channel has title and thumbnail testing, add these options in the order listed (Studio tests up to three).',
  'Let the test run to completion in Studio; CreateNova does not change anything on YouTube.',
  'Record the outcome in CreateNova\'s Results tab against these exact versions, including "performed the same".'
];

export function createApp({ store, runner, youtube, config, log, dataDir, early = new EarlyTracker({ store, youtube, log }), connection = new AnalyticsConnection({ store, log, client: null, key: null }) }) {
  const app = express();
  const exportsDir = path.join(dataDir, 'exports');
  const assetsDir = path.join(dataDir, 'assets');

  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': [
        "default-src 'self'",
        // 'wasm-unsafe-eval' lets the photo cut-out run its WebAssembly model; it does not allow eval() of scripts.
        "script-src 'self' 'wasm-unsafe-eval' https://suggestqueries.google.com", // keyword tool (JSONP)
        "connect-src 'self' https://en.wikipedia.org",        // keyword tool fallback
        "img-src 'self' data: blob: https://i.ytimg.com", // reference thumbnails from the YouTube Data API
        "style-src 'self'",
        // An injected <base> or <form> could otherwise send relative URLs or a form post to another site.
        "base-uri 'none'",
        "form-action 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'"
      ].join('; '),
      ...(config.secureCookies ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {})
    });
    next();
  });
  app.use(requestLogger(log));

  const small = express.json({ limit: '1mb' });
  const large = express.json({ limit: '12mb' }); // three 2 MB images, base64-encoded
  app.use('/api', (req, res, next) => (/^\/projects\/[^/]+\/exports$/.test(req.path) && req.method === 'POST' ? large : small)(req, res, next));

  const api = express.Router();
  const generateLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, limit: config.generateLimitPerHour, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: (req) => ipKey(req.ip),
    handler: (req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many generations this hour. Edit the options you have, or try again later.' } })
  });

  // Every id from a request is loaded through these, so another account's rows are simply not found.
  const own = access(store);

  api.use(guard({ store, config }));
  api.use(appReads);

  api.get('/health', (req, res) => {
    res.json({ ok: true, textProvider: runner.textProvider.name, imageProvider: runner.imageProvider.name, imageGeneration: typeof runner.imageProvider.image === 'function', youtube: youtube.name,
      demoMode: runner.textProvider.name === 'fixture', auth: config.auth, ...(config.auth ? { signup: config.signup } : {}) });
  });

  api.use(authRouter({ store, config, log, dataDir, connection }));
  api.use(requireUser);
  api.use(requirePolicy(config));

  api.get('/angles', (req, res) => res.json(ANGLES));

  api.get('/metrics', (req, res) => {
    // One account's own numbers: with accounts on, nobody sees how much anyone else uses the server.
    res.json({ ...summarizeJobs(store.jobStats(req.user.id)), exports: store.exportStats(req.user.id), textProvider: runner.textProvider.name });
  });

  // ---- assets ----
  const rawImage = express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: MAX_UPLOAD_BYTES });
  api.post('/projects/:id/assets', rawImage, (req, res) => {
    const project = own.project(req, req.params.id);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(415, 'unsupported_media', 'Upload a PNG, JPEG or WebP image (Content-Type image/png, image/jpeg or image/webp).');
    // The bytes decide what the file is, not the name or the Content-Type.
    const info = imageInfo(req.body);
    if (!info) throw new HttpError(415, 'unsupported_media', 'That file is not a PNG, JPEG or WebP image.');
    if (info.width < 64 || info.height < 64) throw badRequest(`Image is ${info.width}x${info.height}; it needs to be at least 64x64.`);
    if (info.width > 8000 || info.height > 8000 || info.width * info.height > 40_000_000) throw badRequest('Image dimensions are too large (max 8000 px per side).');
    if (store.countAssets(project.id) >= MAX_ASSETS_PER_PROJECT) throw conflict(`A project can hold ${MAX_ASSETS_PER_PROJECT} images. Delete some first.`);
    const id = randomUUID();
    const file = `${id}.${EXTENSION[info.format]}`;
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, file), req.body);
    const name = String(req.get('X-Filename') || '').replace(/[^\w .()-]/g, '').slice(0, 80);
    const asset = store.createAsset(project.id, { id, file, format: info.format, width: info.width, height: info.height, bytes: req.body.length, name });
    log.info('asset uploaded', { projectId: project.id, format: info.format, bytes: req.body.length });
    res.status(201).json(asset);
  });

  // A background generated from a description, saved to the project's images like an upload. Scenes only: a
  // description that asks for a person is refused, so a face in a thumbnail is always the creator's own photo.
  api.post('/projects/:id/backgrounds', generateLimiter, async (req, res) => {
    const project = own.project(req, req.params.id);
    const provider = runner.imageProvider;
    if (typeof provider.image !== 'function') throw conflict('Image generation is off on this copy of CreateNova. Set IMAGE_PROVIDER=pollinations (free) or IMAGE_PROVIDER=openai (your OpenAI key) to turn it on.');
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.replace(/\s+/g, ' ').trim() : '';
    if (prompt.length < 3 || prompt.length > MAX_IMAGE_PROMPT) throw badRequest(`Describe the background in 3 to ${MAX_IMAGE_PROMPT} characters.`);
    const person = peopleIn(prompt);
    if (person) throw badRequest(`Generated backgrounds never show people ("${person}"). Describe a place or objects, and add your own photo as a layer.`);
    if (store.countAssets(project.id) >= MAX_ASSETS_PER_PROJECT) throw conflict(`A project can hold ${MAX_ASSETS_PER_PROJECT} images. Delete some first.`);
    let image;
    try {
      image = await provider.image({ prompt, seed: Number.parseInt(randomUUID().slice(0, 8), 16) });
    } catch (err) {
      if (err instanceof ProviderError) throw new HttpError(502, 'image_failed', err.message);
      throw err;
    }
    if (!store.getProject(project.id)) throw notFound('Project');
    const id = randomUUID();
    const file = `${id}.${EXTENSION[image.info.format]}`;
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, file), image.buf);
    const asset = store.createAsset(project.id, { id, file, format: image.info.format, width: image.info.width, height: image.info.height, bytes: image.buf.length, name: 'Generated background' });
    log.info('background generated', { projectId: project.id, provider: provider.name, bytes: image.buf.length });
    res.status(201).json(asset);
  });

  api.get('/projects/:id/assets', (req, res) => {
    own.project(req, req.params.id);
    res.json(store.listAssets(req.params.id));
  });

  api.delete('/assets/:id', (req, res) => {
    const asset = own.asset(req, req.params.id);
    const project = store.getProject(asset.projectId);
    const inUse = store.listVariants(asset.projectId).filter((v) => assetSources(v.layers).includes(asset.src)).map((v) => v.slot + 1);
    if (inUse.length) throw conflict(`This image is used by option ${inUse.join(' and ')}. Remove it there first.`);
    if (project.brand.face?.assetId === asset.id) throw conflict('This image is the face in your brand kit. Change the brand kit first.');
    store.deleteAsset(asset.id);
    fs.rmSync(path.join(assetsDir, asset.file), { force: true });
    res.status(204).end();
  });

  // ---- projects ----
  api.get('/projects', (req, res) => res.json(store.listProjects(req.user.id)));

  api.post('/projects', (req, res) => {
    own.roomForProject(req);
    const project = store.createProject({ ...projectFields(req.body, { partial: false }), ownerId: req.user.id });
    res.status(201).json(store.projectBundle(project.id));
  });

  api.post('/demo', (req, res) => {
    own.roomForProject(req);
    const project = createDemoProject(store, req.user.id, { assetsDir });
    res.status(201).json(store.projectBundle(project.id));
  });

  api.get('/projects/:id', (req, res) => {
    own.project(req, req.params.id);
    res.json(store.projectBundle(req.params.id));
  });

  api.patch('/projects/:id', (req, res) => {
    own.project(req, req.params.id);
    const fields = projectFields(req.body, { partial: true });
    if (fields.brand?.face) {
      const asset = store.getAsset(fields.brand.face.assetId);
      if (!asset || asset.projectId !== req.params.id) throw badRequest('The face image must be uploaded to this project');
      fields.brand.face = { assetId: asset.id, src: asset.src, width: asset.width, height: asset.height };
    }
    store.updateProject(req.params.id, fields);
    res.json(store.projectBundle(req.params.id));
  });

  // ---- upload kit: description, chapters, tags and checklist, drafted in the page from the transcript ----
  api.put('/projects/:id/upload-kit', (req, res) => {
    own.project(req, req.params.id);
    const { kit, problems } = validateUploadKit(req.body);
    if (problems) throw badRequest('Invalid upload kit', problems);
    res.json(store.saveUploadKit(req.params.id, kit));
  });

  api.delete('/projects/:id', (req, res) => {
    own.project(req, req.params.id);
    // Uploads and generated backgrounds both go, unless something else still uses the file.
    const files = store.projectFiles(req.params.id);
    store.deleteProject(req.params.id);
    const used = store.filesInUse();
    for (const f of files) if (!used.has(f)) fs.rmSync(path.join(assetsDir, f), { force: true });
    fs.rmSync(path.join(exportsDir, req.params.id), { recursive: true, force: true });
    res.status(204).end();
  });

  // ---- generation ----
  api.post('/projects/:id/generate', generateLimiter, (req, res) => {
    const project = own.project(req, req.params.id);
    if (!parseTranscript(project.transcript).length) throw badRequest('Paste a transcript before generating options.');
    const slots = req.body?.slots ?? [0, 1, 2];
    if (!Array.isArray(slots) || !slots.length || slots.some((s) => ![0, 1, 2].includes(s)) || new Set(slots).size !== slots.length) {
      throw badRequest('slots must be a list of distinct option numbers 0-2');
    }
    const { job, reused } = runner.start(project.id, [...slots].sort());
    res.status(reused ? 200 : 202).json({ job, reused });
  });

  api.get('/jobs/:id', (req, res) => {
    const job = own.job(req, req.params.id);
    res.json(job);
  });

  api.post('/jobs/:id/cancel', (req, res) => {
    const job = own.job(req, req.params.id);
    if (!['queued', 'running'].includes(job.status)) throw conflict(`Job already ${job.status}`);
    res.json(store.requestCancel(job.id));
  });

  // ---- variants ----
  api.put('/variants/:id', (req, res) => {
    const current = own.variant(req, req.params.id);
    if (current.status !== 'ready' && !current.version) throw conflict('This option failed to generate. Regenerate it before editing.');
    const { baseVersion, title, layers } = req.body || {};
    if (!Number.isInteger(baseVersion)) throw badRequest('baseVersion is required');
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > 100)) throw badRequest('title must be 1-100 characters');
    if (layers !== undefined) {
      const problems = validateLayerDoc(layers);
      if (problems.length) throw badRequest('Invalid thumbnail layers', problems);
      // Images must be this project's uploads, or a background the generator already gave this option.
      const allowed = new Set([...store.listAssets(current.projectId).map((a) => a.src), ...assetSources(current.layers)]);
      const foreign = assetSources(layers).filter((src) => !allowed.has(src));
      if (foreign.length) throw badRequest('Thumbnail uses images that are not part of this project', foreign);
    }
    const { id, projectId, slot, status, version, error, updatedAt, ...data } = current;
    try {
      const saved = store.saveVariant(projectId, slot, {
        ...data,
        title: title !== undefined ? title.trim() : data.title,
        layers: layers ?? data.layers
      }, { source: 'edit', expectedVersion: baseVersion });
      res.json(saved);
    } catch (err) {
      if (err.code === 'VERSION_CONFLICT') throw conflict('This option changed in another tab. Reload to get the latest.', { current: err.current });
      throw err;
    }
  });

  api.get('/variants/:id/versions', (req, res) => {
    own.variant(req, req.params.id);
    res.json(store.listVersions(req.params.id).map(({ layers, ...v }) => ({ ...v, thumbnailText: thumbnailTextOf(layers) })));
  });

  api.post('/variants/:id/restore', (req, res) => {
    const current = own.variant(req, req.params.id);
    const wanted = req.body?.version;
    if (!Number.isInteger(wanted) || wanted < 1) throw badRequest('version must be a version number (1 or more)');
    const target = store.getVersion(current.id, wanted);
    if (!target) throw notFound('Version');
    const { version, source, createdAt, ...data } = target;
    res.json(store.saveVariant(current.projectId, current.slot, data, { source: `restore:v${version}` }));
  });

  // ---- flag verdicts: "fair" or "wrong", per flag, keyed by a hash so the flagged words never reach the server ----
  api.get('/variants/:id/feedback', (req, res) => {
    const v = own.variant(req, req.params.id);
    res.json(store.listFlagFeedback(v.id));
  });

  api.put('/variants/:id/feedback', (req, res) => {
    const v = own.variant(req, req.params.id);
    const { key, code, severity, verdict, reason = null } = req.body || {};
    if (!isFlagKey(key)) throw badRequest('key must be the 16-hex-digit flag key');
    if (!FLAG_CODES.includes(code)) throw badRequest(`code must be one of ${FLAG_CODES.join(', ')}`);
    if (!['warning', 'error'].includes(severity)) throw badRequest('severity must be warning or error');
    if (verdict !== null && !VERDICTS.includes(verdict)) throw badRequest(`verdict must be ${VERDICTS.join(' or ')}, or null to clear it`);
    if (reason !== null && (verdict !== 'wrong' || !Object.hasOwn(REASONS, reason))) {
      throw badRequest(`reason goes with "wrong" only, and must be one of ${Object.keys(REASONS).join(', ')}`);
    }
    const existing = store.listFlagFeedback(v.id);
    if (verdict !== null && existing.length >= 200 && !existing.some((f) => f.key === key)) {
      throw conflict('This option has 200 verdicts already.');
    }
    res.json(store.setFlagFeedback(v.id, { key, code, severity, verdict, reason }));
  });

  // ---- "check this" rules a creator has quieted for their own account ----
  api.get('/flag-rules', (req, res) => res.json(store.flagRules(req.user.id)));

  api.put('/flag-rules', (req, res) => {
    const { code, quiet } = req.body || {};
    if (!Object.hasOwn(QUIETABLE, code)) throw badRequest(`only these rules can be quieted: ${Object.keys(QUIETABLE).join(', ')}`);
    if (typeof quiet !== 'boolean') throw badRequest('quiet must be true or false');
    res.json(store.setQuietRule(req.user.id, code, quiet));
  });

  // ---- review ----
  api.get('/projects/:id/review', (req, res) => {
    own.project(req, req.params.id);
    const bundle = store.projectBundle(req.params.id);
    res.json(reviewPackage(bundle.variants.filter((v) => v.version > 0), bundle.segments, { references: bundle.references, format: bundle.project.format }));
  });

  // ---- exports ----
  api.post('/projects/:id/exports', (req, res) => {
    const project = own.project(req, req.params.id);
    const items = req.body?.variants;
    if (!Array.isArray(items) || items.length < 1 || items.length > 3) throw badRequest('Choose 1-3 options to export');
    if (!items.every((i) => i && typeof i === 'object' && typeof i.id === 'string' && Number.isInteger(i.version) && typeof i.image === 'string')) {
      throw badRequest('Each option needs an id, a version number and an image');
    }
    if (new Set(items.map((i) => i.id)).size !== items.length) throw badRequest('Each option can only be exported once');
    if (store.countExports(project.id) >= MAX_EXPORTS_PER_PROJECT) throw conflict(`A project can hold ${MAX_EXPORTS_PER_PROJECT} exports. Start a new project for this video's next round.`);

    const segments = parseTranscript(project.transcript);
    const prepared = items.map((item) => {
      const variant = own.variant(req, item.id);
      if (variant.projectId !== project.id) throw notFound('Variant');
      if (!variant.version) throw conflict(`Option ${variant.slot + 1} has not been generated yet.`);
      if (variant.version !== item.version) {
        throw conflict(`Option ${variant.slot + 1} changed since you previewed it (now v${variant.version}). Review it again before exporting.`);
      }
      const buf = decodeDataUrl(item.image);
      if (!buf) throw badRequest(`Option ${variant.slot + 1}: image must be a PNG or JPEG data URL`);
      const info = imageInfo(buf);
      if (!info) throw badRequest(`Option ${variant.slot + 1}: image is not a valid PNG or JPEG`);
      if (info.width !== THUMB_W || info.height !== THUMB_H) throw badRequest(`Option ${variant.slot + 1}: image must be ${THUMB_W}x${THUMB_H}, got ${info.width}x${info.height}`);
      if (buf.length > MAX_THUMBNAIL_BYTES) throw badRequest(`Option ${variant.slot + 1}: image is ${(buf.length / 1048576).toFixed(1)} MB; YouTube accepts up to 2 MB`);
      return { variant, buf, info };
    });

    // The server re-runs the checks itself; the client's view is never trusted for this decision.
    // Thumbnails are signed from the PNG bytes received here. A JPEG (used when a PNG would exceed 2 MB)
    // is recorded as not checked, since there is no decoder for it.
    const signatures = Object.fromEntries(prepared.map((p) => [p.variant.id, p.info.format === 'png' ? visualSignature(decodePng(p.buf)) : null]));
    const linked = store.projectReferences(project.id);
    const review = reviewPackage(prepared.map((p) => p.variant), segments, { references: linked, signatures, format: project.format });
    // Does a thumbnail look like one this creator already shipped for another video? Advisory, never blocking.
    const past = store.recentExportSignatures(req.user.id, project.id);
    const lookalikesOf = (sig) => {
      const seen = new Set();
      const out = [];
      for (const e of past) {
        if (out.length >= 3 || seen.has(e.projectId)) continue;
        const hit = e.variants.find((v) => looksAlike(sig, v.visual));
        if (hit) { seen.add(e.projectId); out.push({ projectId: e.projectId, projectTitle: e.projectTitle, option: hit.option, version: hit.version, exportedAt: e.createdAt }); }
      }
      return out;
    };
    const unresolved = prepared.flatMap((p) => review[p.variant.id].flags.filter((f) => f.severity === 'error').map((f) => ({ option: p.variant.slot + 1, ...f })));
    if (unresolved.length && req.body.acknowledgeFlags !== true) {
      throw new HttpError(422, 'unresolved_flags', `${unresolved.length} unsupported promise${unresolved.length > 1 ? 's' : ''} still in the package.`, { flags: unresolved });
    }

    const exportId = randomUUID();
    const dir = path.join(exportsDir, project.id, exportId);
    fs.mkdirSync(dir, { recursive: true });
    const createdAt = new Date().toISOString();
    const variants = prepared.map(({ variant, buf, info }) => {
      const file = `option-${variant.slot + 1}-v${variant.version}.${info.format === 'png' ? 'png' : 'jpg'}`;
      fs.writeFileSync(path.join(dir, file), buf);
      const r = review[variant.id];
      return {
        variantId: variant.id, option: variant.slot + 1, angle: variant.angleLabel, version: variant.version,
        title: variant.title, thumbnailText: thumbnailTextOf(variant.layers),
        file, format: info.format, width: info.width, height: info.height, bytes: buf.length,
        sha256: createHash('sha256').update(buf).digest('hex'),
        checks: r.counts,
        // Lineage: the references this version was generated with (a snapshot, so it survives later edits to the board).
        references: (variant.references || []).map((r) => lineageRef(r)),
        acknowledgedFlags: r.flags.filter((f) => f.severity === 'error').map((f) => f.message),
        visual: signatures[variant.id],
        lookalikes: signatures[variant.id] ? lookalikesOf(signatures[variant.id]) : []
      };
    });
    const manifest = {
      schema: 'createnova.export/1', exportId, projectId: project.id, projectTitle: project.title, createdAt,
      generator: runner.textProvider.name, variants,
      references: linked.map((x) => ({ ...lineageRef(x, { channel: true }), fetchedAt: x.fetchedAt, note: x.note })),
      studioHandoff: STUDIO_HANDOFF
    };
    const titles = variants.map((v) => `Option ${v.option} (${v.angle}, v${v.version})\n${v.title}\nThumbnail: ${v.file}\n`).join('\n');
    fs.writeFileSync(path.join(dir, 'titles.txt'), titles);
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    store.createExport(project.id, manifest);
    log.info('export created', { projectId: project.id, exportId, options: variants.length, acknowledged: unresolved.length });
    res.status(201).json(manifest);
  });

  api.get('/projects/:id/exports', (req, res) => {
    own.project(req, req.params.id);
    res.json(store.listExports(req.params.id));
  });

  const loadExport = (req, id) => {
    const manifest = own.export(req, id);
    return { manifest, dir: path.join(exportsDir, manifest.projectId, manifest.exportId) };
  };

  api.get('/exports/:id/files/:name', (req, res) => {
    const { manifest, dir } = loadExport(req, req.params.id);
    const allowed = new Set(['manifest.json', 'titles.txt', ...manifest.variants.map((v) => v.file)]);
    if (!allowed.has(req.params.name)) throw notFound('File');
    res.download(path.join(dir, req.params.name), req.params.name);
  });

  api.get('/exports/:id/bundle.zip', (req, res) => {
    const { manifest, dir } = loadExport(req, req.params.id);
    const names = ['manifest.json', 'titles.txt', ...manifest.variants.map((v) => v.file)];
    const zip = createZip(names.map((name) => ({ name, data: fs.readFileSync(path.join(dir, name)) })));
    const slug = manifest.projectTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'createnova';
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${slug}-${manifest.createdAt.slice(0, 10)}.zip"` });
    res.send(zip);
  });

  api.use(researchRouter({ store, youtube, log, own }));
  api.use(radarRouter({ store, youtube, log, own }));
  api.use(demandRouter({ youtube, log }));
  api.use(resultsRouter({ store, log, own }));
  api.use(learningRouter({ store, own }));
  api.use(analyticsRouter({ store, log, own }));
  api.use(earlyRouter({ early, youtube, own }));
  api.use(googleRouter({ connection }));

  api.use((req, res) => res.status(404).json({ error: { code: 'not_found', message: 'No such endpoint' } }));
  app.use('/api', api);

  // The privacy policy and terms: public, readable without signing in, and generated from this copy's settings.
  const privacyHtml = privacyPage(config);
  app.get(['/privacy', '/privacy.html'], (req, res) => res.type('html').set('Cache-Control', 'no-cache').send(privacyHtml));
  app.locals.apiRouter = api; // for the route-sweep access test

  // No build step means no hashed filenames, so make browsers revalidate (cheap 304s via ETag)
  // instead of running yesterday's code against today's API.
  const revalidate = { setHeaders: (res) => res.set('Cache-Control', 'no-cache') };
  app.use('/shared', express.static(path.join(root, 'shared'), revalidate));
  // The photo cut-out's runtime, served from the installed package so its version follows package-lock.json.
  // Only the three files it loads are reachable.
  const mediapipe = express.static(path.join(root, 'node_modules', '@mediapipe', 'tasks-vision'), revalidate);
  app.use('/vendor/mediapipe', (req, res, next) => (MEDIAPIPE_FILES.has(req.path) ? mediapipe(req, res, next) : next()));
  // Uploads and generated backgrounds. Names are UUIDs; with accounts on, a file is also served only to its owner.
  const assetFiles = express.static(assetsDir, { fallthrough: false, immutable: true, maxAge: '1y' });
  const ownedAssetFiles = express.static(assetsDir, { fallthrough: false, cacheControl: false });
  const assetGuard = guard({ store, config });
  app.use('/assets', (req, res, next) => {
    if (!config.auth) return assetFiles(req, res, next);
    assetGuard(req, res, (err) => {
      if (err) return next(err);
      const file = req.path.slice(1);
      if (!req.user || !/^[0-9a-f-]{36}\.(png|jpe?g|webp)$/i.test(file) || !store.ownsAssetFile(req.user.id, file)) {
        return res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
      }
      res.set('Cache-Control', 'private, max-age=31536000, immutable');
      ownedAssetFiles(req, res, next);
    });
  });
  app.use(express.static(path.join(root, 'web'), revalidate));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large', message: 'Request is too large.' } });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'Request body is not valid JSON.' } });
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    if (err.status === 404) return res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
    // Static file serving refuses some paths itself (403 for a path outside the folder, 400 for a malformed one).
    // That is the request's fault, not the server's: say so, and don't log it as a crash.
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: { code: 'bad_request', message: 'That path can\'t be served.' } });
    log.error('unhandled error', { path: req.path, error: err.message });
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong on our side.' } });
  });

  return app;
}
