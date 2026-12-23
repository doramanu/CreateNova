import { ANGLES } from '../shared/angles.js';
import { defaultLayerDoc, proceduralBackground, applyBrand, brandPalette } from '../shared/layers.js';
import { parseTranscript } from '../shared/transcript.js';
import { validateGeneration } from './providers/schema.js';
import { seedFrom } from './providers/images.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs generation jobs in-process. Each option (slot) is generated, validated and saved on its own,
 * so one failure never discards the others, and a retry only touches the slots it names.
 */
export class JobRunner {
  constructor({ store, textProvider, imageProvider, log, maxAttempts = 2, retryDelayMs = 800 }) {
    Object.assign(this, { store, textProvider, imageProvider, log, maxAttempts, retryDelayMs });
    this.running = new Map(); // jobId -> promise, so tests and shutdown can await completion
  }

  /** Starts a job, or returns the active one for this project (repeat clicks don't double-spend). */
  start(projectId, slots) {
    const active = this.store.activeJob(projectId);
    if (active) return { job: active, reused: true };
    const job = this.store.createJob(projectId, slots, this.textProvider.name);
    const promise = this.#run(job.id).catch((err) => {
      this.log.error('job crashed', { jobId: job.id, error: err.message });
      this.store.updateJob(job.id, { status: 'failed' });
    }).finally(() => this.running.delete(job.id));
    this.running.set(job.id, promise);
    return { job, reused: false };
  }

  wait(jobId) {
    return this.running.get(jobId) || Promise.resolve();
  }

  async #run(jobId) {
    let job = this.store.updateJob(jobId, { status: 'running' });
    const results = { ...job.results };
    let done = 0;

    for (const slot of job.slots) {
      if (this.store.getJob(jobId).cancelRequested) {
        for (const s of job.slots) if (results[s].status === 'queued') results[s] = { ...results[s], status: 'cancelled' };
        this.store.updateJob(jobId, { status: 'cancelled', done, results });
        return;
      }
      results[slot] = { ...results[slot], status: 'running' };
      this.store.updateJob(jobId, { results });
      results[slot] = await this.#generateSlot(job.projectId, slot, results[slot]);
      done++;
      this.store.updateJob(jobId, { done, results });
    }

    const statuses = job.slots.map((s) => results[s].status);
    const status = statuses.every((s) => s === 'succeeded') ? 'succeeded'
      : statuses.some((s) => s === 'succeeded') ? 'partial' : 'failed';
    job = this.store.updateJob(jobId, { status, done, results });
    this.log.info('job finished', { jobId, status, provider: job.provider });
  }

  async #generateSlot(projectId, slot, state) {
    const angle = ANGLES[slot];
    const started = Date.now();
    let attempts = 0;
    let lastError;
    while (attempts < this.maxAttempts) {
      attempts++;
      try {
        // Re-read every attempt: the brief may have been edited while the job was queued.
        const project = this.store.getProject(projectId);
        const segments = parseTranscript(project.transcript);
        const siblings = this.store.listVariants(projectId).filter((v) => v.slot !== slot && v.status === 'ready');
        const previous = this.store.getVariantBySlot(projectId, slot);
        // Regenerating a slot asks the provider for a different take than last time.
        const variation = previous?.version ? (previous.generation ?? 0) + 1 : 0;

        // Reference videos linked to the brief shape structure; the transcript stays the only source of facts.
        const linked = this.store.projectReferences(projectId);
        // A reference cleared under YouTube's 30-day rule contributes only the creator's note.
        const references = linked.map((r) => ({ id: r.id, title: r.cleared ? '' : r.title, channelTitle: r.channelTitle, note: r.note || r.observation, patterns: r.patterns }));
        // Lessons from the creator's own past tests steer framing; they are cited, never treated as facts.
        const lessons = this.store.projectLessons(projectId).map(({ id, text, observedOn, favours }) => ({ id, text, observedOn, favours }));

        const raw = await this.textProvider.generate({ project, segments, angle, slot, variation, avoidTitles: siblings.map((v) => v.title), references, lessons });
        const copy = validateGeneration(raw, segments.map((s) => s.id));

        const palette = brandPalette(project.brand, angle.key);
        let background;
        let note = null;
        try {
          background = await this.imageProvider.background({ projectId, angle, variation, prompt: copy.imagePrompt, palette });
        } catch (err) {
          // Keep the copy; fall back to a drawn background rather than failing the whole option.
          background = proceduralBackground(seedFrom(projectId, angle.key, variation), palette);
          note = `Image service failed (${err.message}). Using a drawn background; regenerate to try again.`;
        }

        this.store.saveVariant(projectId, slot, {
          angle: angle.key,
          angleLabel: angle.label,
          title: copy.title,
          rationale: copy.rationale,
          evidenceSegmentIds: copy.evidenceSegmentIds,
          imagePrompt: copy.imagePrompt,
          generation: variation,
          provider: this.textProvider.name,
          note,
          references: linked.map((r) => ({ id: r.id, title: r.title, url: r.url, source: r.source })),
          lessons: lessons.map(({ id, text, observedOn }) => ({ id, text, observedOn })),
          layers: applyBrand(defaultLayerDoc({ thumbnailText: copy.thumbnailText, background }), project.brand, angle.key)
        }, { source: 'generated' });
        return { status: 'succeeded', attempts, ms: Date.now() - started };
      } catch (err) {
        lastError = err;
        this.log.warn('slot attempt failed', { projectId, slot, attempts, code: err.code, retryable: Boolean(err.retryable) });
        if (!err.retryable) break;
        if (attempts < this.maxAttempts) await sleep(this.retryDelayMs * attempts);
      }
    }
    this.store.markVariantFailed(projectId, slot, lastError.message);
    return { status: 'failed', attempts, error: lastError.message, ms: Date.now() - started };
  }
}
