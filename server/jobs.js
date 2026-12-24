import { ANGLES } from '../shared/angles.js';
import { defaultLayerDoc, proceduralBackground, applyBrand, brandPalette } from '../shared/layers.js';
import { parseTranscript } from '../shared/transcript.js';
import { validateGeneration } from './providers/schema.js';
import { seedFrom } from './providers/images.js';
import { lineageRef } from './retention.js';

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
      // The handler must never throw itself: an unhandled rejection here would take the whole server down.
      try { this.store.updateJob(job.id, { status: 'failed' }); } catch (inner) { this.log.error('job crash not recorded', { jobId: job.id, error: inner.message }); }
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
      const current = this.store.getJob(jobId);
      // Deleting the project (or the account) removes its job: stop quietly, there is nothing left to save to.
      if (!current) return this.#gone(jobId);
      if (current.cancelRequested) {
        for (const s of job.slots) if (results[s].status === 'queued') results[s] = { ...results[s], status: 'cancelled' };
        this.store.updateJob(jobId, { status: 'cancelled', done, results });
        return;
      }
      results[slot] = { ...results[slot], status: 'running' };
      this.store.updateJob(jobId, { results });
      results[slot] = await this.#generateSlot(job.projectId, slot, results[slot]);
      if (results[slot].status === 'gone') return this.#gone(jobId);
      done++;
      if (!this.store.updateJob(jobId, { done, results })) return this.#gone(jobId);
    }

    const statuses = job.slots.map((s) => results[s].status);
    const status = statuses.every((s) => s === 'succeeded') ? 'succeeded'
      : statuses.some((s) => s === 'succeeded') ? 'partial' : 'failed';
    job = this.store.updateJob(jobId, { status, done, results });
    if (!job) return this.#gone(jobId);
    this.log.info('job finished', { jobId, status, provider: job.provider });
  }

  #gone(jobId) {
    this.log.info('job stopped: its project was deleted', { jobId });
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
        if (!project) return { status: 'gone' };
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

        // The provider calls take seconds: the project may have been deleted while they ran.
        if (!this.store.getProject(projectId)) return { status: 'gone' };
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
          references: linked.map((r) => lineageRef(r)),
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
    if (!this.store.getProject(projectId)) return { status: 'gone' };
    this.store.markVariantFailed(projectId, slot, lastError.message);
    return { status: 'failed', attempts, error: lastError.message, ms: Date.now() - started };
  }
}
