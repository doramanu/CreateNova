// Research board: reference videos, their links to briefs, and the YouTube lookups that fill them in.

import express from 'express';
import { HttpError, badRequest, notFound, conflict } from '../lib/errors.js';
import { parseVideoRef, parseChannelRef } from '../../shared/youtube.js';
import { summarizePatterns } from '../../shared/patterns.js';
import { NEUTRAL } from '../retention.js';
import { videoFormat } from '../lib/videoFormat.js';

export const MAX_REFERENCES = 500;
export const MAX_REFERENCES_PER_PROJECT = 8;

function text(value, name, max, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw badRequest(`${name} is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`);
  const v = value.trim();
  if (required && !v) throw badRequest(`${name} is required`);
  if (v.length > max) throw badRequest(`${name} must be at most ${max} characters`);
  return v;
}

function tagsOf(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((t) => typeof t !== 'string')) throw badRequest('tags must be a list of words');
  const tags = [...new Set(value.map((t) => t.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))];
  if (tags.length > 8 || tags.some((t) => t.length > 24)) throw badRequest('Use up to 8 tags of at most 24 characters');
  return tags;
}

function manualFields(m) {
  if (typeof m !== 'object' || Array.isArray(m)) throw badRequest('manual must be an object');
  const url = text(m.url, 'url', 500);
  if (url && !/^https?:\/\/\S+$/i.test(url)) throw badRequest('url must start with http:// or https://');
  const publishedAt = text(m.publishedAt, 'publishedAt', 10);
  if (publishedAt && (!/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) || Number.isNaN(Date.parse(publishedAt)))) throw badRequest('publishedAt must be a date (YYYY-MM-DD)');
  return {
    title: text(m.title, 'title', 200, { required: true }),
    url: url || '',
    videoId: url ? parseVideoRef(url) : null,
    channelTitle: text(m.channelTitle, 'channelTitle', 120) || '',
    publishedAt: publishedAt || null
  };
}

export function researchRouter({ store, youtube, log, own }) {
  const r = express.Router();

  const withUsage = (ref) => ({ ...ref, usage: store.referenceUsage(ref.id, ref.ownerId) });

  r.get('/youtube/status', (req, res) => res.json(youtube.status(req.user.id)));

  r.get('/youtube/channel', async (req, res) => {
    const ref = parseChannelRef(req.query.q);
    if (!ref) throw badRequest('Enter a channel handle like @name, or a youtube.com/@name or /channel/UC… link.');
    const result = await youtube.channelUploads(ref, { owner: req.user.id });
    if (!result) throw new HttpError(404, 'not_found', youtube.demo ? 'Demo mode only knows the sample channels.' : 'No channel found for that handle.');
    res.json({ ...result, videos: result.videos.map((v) => ({ ...v, savedAs: store.getReferenceByVideo(req.user.id, v.videoId)?.id || null })) });
  });

  r.get('/references', (req, res) => {
    const references = store.listReferences(req.user.id);
    res.json({ references, summary: summarizePatterns(references.filter((x) => !x.cleared).map((x) => x.title)) });
  });

  r.post('/references', async (req, res) => {
    const body = req.body || {};
    const observation = text(body.observation, 'observation', 500) || '';
    const tags = tagsOf(body.tags) || [];
    if (store.countReferences(req.user.id) >= MAX_REFERENCES) throw conflict(`The board holds ${MAX_REFERENCES} references. Remove some first.`);

    let fields;
    if (body.manual) {
      // Entered by hand: works without a key, and for videos the API can't see. Labelled as such everywhere.
      fields = { ...manualFields(body.manual), source: 'manual', fetchedAt: null };
    } else {
      const videoId = parseVideoRef(body.url);
      if (!videoId) throw badRequest('That is not a YouTube video link. Paste a watch, youtu.be or shorts URL, or enter the details by hand.');
      const existing = store.getReferenceByVideo(req.user.id, videoId);
      if (existing) throw conflict('That video is already on your board.', { id: existing.id });
      const found = await youtube.video(videoId, { owner: req.user.id });
      if (!found) {
        throw new HttpError(404, 'not_found', youtube.demo
          ? 'Demo mode only knows the sample videos. Add a YOUTUBE_API_KEY, or enter the details by hand.'
          : 'YouTube has no public video with that id. It may be private or deleted.');
      }
      fields = { ...found.video, source: found.source, fetchedAt: found.fetchedAt };
    }
    const dup = fields.videoId && store.getReferenceByVideo(req.user.id, fields.videoId);
    if (dup) throw conflict('That video is already on your board.', { id: dup.id });
    const ref = store.createReference({ ...fields, observation, tags, ownerId: req.user.id });
    log.info('reference saved', { source: ref.source });
    res.status(201).json(withUsage(ref));
  });

  r.get('/references/:id', (req, res) => res.json(withUsage(own.reference(req, req.params.id))));

  r.patch('/references/:id', (req, res) => {
    const ref = own.reference(req, req.params.id);
    const fields = { observation: text(req.body?.observation, 'observation', 500), tags: tagsOf(req.body?.tags) };
    if (ref.source === 'manual' && req.body?.manual) Object.assign(fields, manualFields({ ...ref, ...req.body.manual }));
    res.json(withUsage(store.updateReference(ref.id, fields)));
  });

  // Metadata is a snapshot: views change. Refreshing re-fetches it and records when.
  r.post('/references/:id/refresh', async (req, res) => {
    const ref = own.reference(req, req.params.id);
    if (ref.source === 'manual' || !ref.videoId) throw conflict('This reference was entered by hand, so there is nothing to refresh.');
    if (ref.source !== youtube.name) throw conflict(`This reference came from ${ref.source === 'fixture' ? 'demo data' : 'the YouTube API'}, which is not the current source.`);
    const found = await youtube.video(ref.videoId, { fresh: true, owner: req.user.id });
    // Gone from YouTube (deleted or private): its details go too, and the creator's note stays.
    if (!found) return res.json(withUsage(store.clearReference(ref.id, 'removed')));
    const { videoId, ...meta } = found.video;
    res.json(withUsage(store.updateReference(ref.id, { ...meta, fetchedAt: found.fetchedAt, cleared: null })));
  });

  r.delete('/references/:id', (req, res) => {
    const ref = own.reference(req, req.params.id);
    // Generated versions keep their own snapshot of the reference, so lineage survives the delete.
    store.deleteReference(ref.id);
    res.status(204).end();
  });

  r.post('/references/:id/brief', (req, res) => {
    const ref = own.reference(req, req.params.id);
    // A YouTube title expires after 30 days and a project doesn't, so a brief from one gets a neutral title.
    const title = ref.source === 'youtube-api' || !ref.title ? NEUTRAL.referenceBrief : `Idea from: ${ref.title}`.slice(0, 120);
    const format = videoFormat(req.body?.format);
    own.roomForProject(req);
    const project = store.createProject({ title, format, ownerId: req.user.id });
    store.linkReference(project.id, ref.id, text(req.body?.note, 'note', 300) || ref.observation.slice(0, 300));
    res.status(201).json(store.projectBundle(project.id));
  });

  r.put('/projects/:id/references/:refId', (req, res) => {
    const project = own.project(req, req.params.id);
    const ref = own.reference(req, req.params.refId);
    const note = text(req.body?.note, 'note', 300) || '';
    const linked = store.projectReferences(project.id).some((x) => x.id === ref.id);
    if (!linked && store.countProjectReferences(project.id) >= MAX_REFERENCES_PER_PROJECT) {
      throw conflict(`A brief can draw on up to ${MAX_REFERENCES_PER_PROJECT} references.`);
    }
    store.linkReference(project.id, ref.id, note);
    res.json(store.projectReferences(project.id));
  });

  r.delete('/projects/:id/references/:refId', (req, res) => {
    const project = own.project(req, req.params.id);
    if (!store.unlinkReference(project.id, req.params.refId)) throw notFound('Linked reference');
    res.status(204).end();
  });

  return r;
}

