// Published performance without connecting an account: the creator names the video a project became, then
// imports the CSV that YouTube Studio exports, or types the numbers in. Snapshots are dated and labelled with
// where they came from. (Connecting YouTube Analytics through OAuth is designed in docs/ANALYTICS_OAUTH.md and
// waits for accounts.)

import express from 'express';
import { badRequest, notFound, conflict } from '../lib/errors.js';
import { parseVideoRef } from '../../shared/youtube.js';
import { parseStudioTable, MAX_CSV_BYTES, METRICS } from '../../shared/studioCsv.js';
import { isDay } from '../../shared/experiments.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PERIOD = 40;
const today = () => new Date().toISOString().slice(0, 10);

function periodOf(value) {
  const p = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (p.length > MAX_PERIOD) throw badRequest(`period must be at most ${MAX_PERIOD} characters`);
  return p;
}

function dayOf(value) {
  if (value == null || value === '') return today();
  if (!isDay(value)) throw badRequest('capturedOn must be a date (YYYY-MM-DD)');
  if (value > today()) throw badRequest('capturedOn cannot be in the future');
  return value;
}

export function analyticsRouter({ store, log }) {
  const r = express.Router();
  const csv = express.text({ type: ['text/csv', 'text/plain', 'application/vnd.ms-excel'], limit: MAX_CSV_BYTES });

  const loadProject = (id) => {
    const p = UUID.test(id) && store.getProject(id);
    if (!p) throw notFound('Project');
    return p;
  };

  r.put('/projects/:id/published-video', (req, res) => {
    const project = loadProject(req.params.id);
    const value = req.body?.video;
    let videoId = null;
    if (value != null && value !== '') {
      videoId = parseVideoRef(String(value));
      if (!videoId) throw badRequest('That is not a YouTube video link or id.');
      const other = store.getProjectByVideo(videoId);
      if (other && other.id !== project.id) throw conflict(`That video is already linked to "${other.title}".`, { projectId: other.id });
    }
    store.updateProject(project.id, { publishedVideoId: videoId });
    res.json(store.projectBundle(project.id));
  });

  r.post('/projects/:id/stats', (req, res) => {
    const project = loadProject(req.params.id);
    if (!project.publishedVideoId) throw conflict('Link the published video first.');
    const body = req.body || {};
    const s = { videoId: project.publishedVideoId, capturedOn: dayOf(body.capturedOn), period: periodOf(body.period), source: 'manual' };
    for (const k of METRICS) {
      const v = body[k];
      if (v == null || v === '') { s[k] = null; continue; }
      const n = typeof v === 'string' ? Number(v.replace(/[,\s%]/g, '')) : v;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw badRequest(`${k} must be a positive number`);
      s[k] = ['views', 'impressions', 'avgViewSeconds'].includes(k) ? Math.round(n) : n;
    }
    if (s.ctr != null && s.ctr > 100) throw badRequest('ctr is a percentage (0-100)');
    if (METRICS.every((k) => s[k] == null)) throw badRequest('Enter at least one number.');
    res.status(201).json(store.upsertStat(project.id, s));
  });

  r.delete('/stats/:id', (req, res) => {
    const stat = UUID.test(req.params.id) && store.getStat(req.params.id);
    if (!stat) throw notFound('Snapshot');
    store.deleteStat(stat.id);
    res.status(204).end();
  });

  r.post('/analytics/import', csv, (req, res) => {
    if (typeof req.body !== 'string' || !req.body.trim()) throw badRequest('Send the CSV file as text/csv.');
    const period = periodOf(req.query.period);
    const capturedOn = dayOf(req.query.capturedOn);
    const parsed = parseStudioTable(req.body);
    if (!parsed.recognized.includes('videoId')) throw badRequest(parsed.problems[0], { recognized: parsed.recognized });
    const matched = [];
    const unmatched = [];
    for (const row of parsed.rows) {
      const project = store.getProjectByVideo(row.videoId);
      if (!project) { unmatched.push({ videoId: row.videoId, title: row.title }); continue; }
      const { title, publishedAt, ...metrics } = row;
      matched.push({ projectId: project.id, projectTitle: project.title, ...store.upsertStat(project.id, { ...metrics, capturedOn, period, source: 'studio-csv' }) });
    }
    log.info('studio csv imported', { rows: parsed.rows.length, matched: matched.length });
    res.json({ capturedOn, period, rows: parsed.rows.length, recognized: parsed.recognized, missing: parsed.missing, problems: parsed.problems.slice(0, 20),
      matched, unmatched: unmatched.slice(0, 50), unmatchedCount: unmatched.length });
  });

  return r;
}
