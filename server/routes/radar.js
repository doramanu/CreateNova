// Niche radar and the ideas board. Reads only public YouTube data (uploads, view counts, comment text), within the
// same daily quota budget and cache as the research board, and never keeps a commenter's name.

import express from 'express';
import { HttpError, badRequest, notFound, conflict } from '../lib/errors.js';
import { parseVideoRef, parseChannelRef } from '../../shared/youtube.js';
import { outliers, newUploads, groupQuestions } from '../../shared/radar.js';
import { NEUTRAL, briefTitleFor } from '../retention.js';
import { videoFormat } from '../lib/videoFormat.js';

export const MAX_WATCHED = 20;
export const MAX_IDEAS = 500;
const MAX_OWN_VIDEOS = 10;
const SOURCES = ['outlier', 'question', 'lesson', 'search', 'manual'];
// What an idea may remember about where it came from. Plain values only, so nothing else rides along.
const REF_KEYS = { videoId: 'string', title: 'string', channelTitle: 'string', score: 'number', asked: 'number', question: 'string', query: 'string', verdict: 'string' };

function ideaText(value, { required = true } = {}) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw badRequest('An idea needs some text.');
  const v = value.trim().replace(/\s+/g, ' ');
  if (v.length > 300) throw badRequest('Keep an idea under 300 characters.');
  return v;
}

function sourceRefOf(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw badRequest('sourceRef must be an object');
  const out = {};
  for (const [k, type] of Object.entries(REF_KEYS)) {
    const v = value[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== type || (type === 'string' && v.length > 300) || (type === 'number' && !Number.isFinite(v))) throw badRequest(`sourceRef.${k} must be a ${type === 'string' ? 'string of at most 300 characters' : 'number'}`);
    out[k] = v;
  }
  if (out.videoId && !parseVideoRef(out.videoId)) throw badRequest('sourceRef.videoId is not a YouTube video id');
  return Object.keys(out).length ? out : null;
}

export function radarRouter({ store, youtube, log, own }) {
  const r = express.Router();
  const saved = (req, v) => ({ ...v, savedAs: store.getReferenceByVideo(req.user.id, v.videoId)?.id || null });
  const watchlist = (req) => store.listWatched(req.user.id).map((c) => ({ ...c, artUrl: youtube.channelArt(c.channelId) }));

  r.get('/radar', (req, res) => {
    res.json({ watchlist: watchlist(req), seenAt: store.radarSeenAt(req.user.id), limit: MAX_WATCHED, youtube: youtube.status(req.user.id) });
  });

  r.post('/radar/channels', async (req, res) => {
    const ref = parseChannelRef(req.body?.channel);
    if (!ref) throw badRequest('Enter a channel handle like @name, or a youtube.com/@name or /channel/UC… link.');
    const result = await youtube.channelUploads(ref, { max: 50, owner: req.user.id });
    // Read after the lookup: nothing awaits between this check and the insert, so two adds at once can't pass the limit.
    const watched = store.listWatched(req.user.id);
    if (!result) throw new HttpError(404, 'not_found', youtube.demo ? 'Demo mode only knows the sample channels.' : 'No channel found for that handle.');
    if (!watched.some((c) => c.channelId === result.channel.channelId) && watched.length >= MAX_WATCHED) {
      throw conflict(`You can watch up to ${MAX_WATCHED} channels. Remove one first.`);
    }
    store.addWatched(req.user.id, result.channel, result.fetchedAt);
    log.info('channel watched', { source: result.source });
    res.status(201).json({ watchlist: watchlist(req) });
  });

  r.delete('/radar/channels/:channelId', (req, res) => {
    if (!store.removeWatched(req.user.id, req.params.channelId)) throw notFound('Channel');
    res.status(204).end();
  });

  // Every watched channel's latest uploads (one cached lookup each), then what's new and what's outperforming.
  r.get('/radar/digest', async (req, res) => {
    const watched = store.listWatched(req.user.id);
    const seenAt = store.radarSeenAt(req.user.id);
    const channels = [];
    const videos = [];
    for (const c of watched) {
      try {
        const result = await youtube.channelUploads({ channelId: c.channelId }, { max: 50, owner: req.user.id });
        if (!result) {
          store.clearWatchedName(c.channelId);
          channels.push({ ...c, title: '', error: 'YouTube no longer finds this channel.' });
          continue;
        }
        // Each look keeps the stored name current (YouTube's 30-day rule; see server/retention.js).
        store.refreshWatched(result.channel, result.fetchedAt);
        const title = result.channel.title || c.title;
        channels.push({ ...c, title, fetchedAt: result.fetchedAt, cached: result.cached, uploads: result.videos.length });
        videos.push(...result.videos.map((v) => ({ ...v, channelTitle: v.channelTitle || title })));
      } catch (err) {
        // Out of quota: say so for this channel and the rest, rather than failing the whole page.
        channels.push({ ...c, error: err.message });
        if (err.status === 429) {
          for (const rest of watched.slice(channels.length)) channels.push({ ...rest, error: err.message });
          break;
        }
      }
    }
    res.json({
      source: youtube.name, demo: youtube.demo, seenAt, channels,
      newUploads: newUploads(videos, { since: seenAt }).slice(0, 30).map((v) => saved(req, v)),
      outliers: outliers(videos).slice(0, 20).map((v) => saved(req, v))
    });
  });

  r.post('/radar/seen', (req, res) => res.json({ seenAt: store.markRadarSeen(req.user.id) }));

  // Questions viewers asked under one video.
  r.get('/radar/questions', async (req, res) => {
    const videoId = parseVideoRef(req.query.video);
    if (!videoId) throw badRequest('Give a YouTube video link or id.');
    const { comments, source, fetchedAt } = await youtube.comments(videoId, { owner: req.user.id });
    res.json({ videoId, source, fetchedAt, read: comments.length, questions: groupQuestions(comments) });
  });

  // Questions under the creator's own published videos (the ones linked to projects), grouped together.
  r.get('/radar/my-questions', async (req, res) => {
    const own = store.listProjects(req.user.id).filter((p) => p.publishedVideoId).slice(0, MAX_OWN_VIDEOS);
    const all = [];
    const videos = [];
    for (const p of own) {
      try {
        const { comments, fetchedAt } = await youtube.comments(p.publishedVideoId, { owner: req.user.id });
        all.push(...comments);
        videos.push({ videoId: p.publishedVideoId, projectTitle: p.title, comments: comments.length, fetchedAt });
      } catch (err) {
        // One deleted or private video says so on its own line; the rest are still read. Out of quota stops here.
        videos.push({ videoId: p.publishedVideoId, projectTitle: p.title, comments: 0, error: err.message });
        if (err.status === 429) {
          for (const rest of own.slice(videos.length)) videos.push({ videoId: rest.publishedVideoId, projectTitle: rest.title, comments: 0, error: err.message });
          break;
        }
      }
    }
    res.json({ source: youtube.name, videos, read: all.length, questions: groupQuestions(all) });
  });

  // ---- ideas ----
  r.get('/ideas', (req, res) => res.json(store.listIdeas(req.user.id)));

  r.post('/ideas', (req, res) => {
    const body = req.body || {};
    const text = ideaText(body.text);
    const source = body.source ?? 'manual';
    if (!SOURCES.includes(source)) throw badRequest(`source must be one of ${SOURCES.join(', ')}`);
    if (store.countIdeas(req.user.id) >= MAX_IDEAS) throw conflict(`The ideas board holds ${MAX_IDEAS}. Clear some first.`);
    res.status(201).json(store.createIdea(req.user.id, { text, source, sourceRef: sourceRefOf(body.sourceRef) }));
  });

  r.patch('/ideas/:id', (req, res) => {
    const idea = own.idea(req, req.params.id);
    const body = req.body || {};
    const fields = { text: ideaText(body.text, { required: false }) };
    if (body.status !== undefined) {
      if (!['new', 'used', 'dismissed'].includes(body.status)) throw badRequest('status must be new, used or dismissed');
      fields.status = body.status;
    }
    res.json(store.updateIdea(idea.id, fields));
  });

  r.delete('/ideas/:id', (req, res) => {
    const idea = own.idea(req, req.params.id);
    store.deleteIdea(idea.id);
    res.status(204).end();
  });

  // Turns an idea into a brief: a new project titled with it, and the idea marked as used. A project lasts, so it
  // never keeps YouTube's words: an idea still worded as the viewer's comment or the video's title gets a neutral
  // title, and the goal doesn't quote the comment.
  r.post('/ideas/:id/brief', (req, res) => {
    const idea = own.idea(req, req.params.id);
    if (idea.projectId && store.getProject(idea.projectId)) throw conflict('This idea already has a brief.', { projectId: idea.projectId });
    const title = briefTitleFor(idea);
    const goal = idea.source === 'question' ? NEUTRAL.questionGoal : '';
    const format = videoFormat(req.body?.format);
    own.roomForProject(req);
    const project = store.createProject({ title, goal, format, ownerId: req.user.id });
    res.status(201).json({ idea: store.updateIdea(idea.id, { status: 'used', projectId: project.id }), project: store.projectBundle(project.id) });
  });

  return r;
}
