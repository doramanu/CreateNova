// Test results: a YouTube Studio title/thumbnail test recorded against one export, so every arm is the exact
// version that was tested. CreateNova never reads or writes Studio; the creator copies the result across.

import express from 'express';
import { badRequest, notFound, conflict } from '../lib/errors.js';
import { OUTCOMES, validateResult, analyze, isDay } from '../../shared/experiments.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NOTES = 1000;

const withAnalysis = (exp) => ({ ...exp, analysis: analyze(exp) });

/** Numbers arrive from form fields: accept numbers or numeric strings, treat '' and null as "not entered". */
function num(value, name, { integer = false } = {}) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = typeof value === 'string' ? Number(value.replace(/[,\s%]/g, '')) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw badRequest(`${name} must be a number`);
  return integer ? n : Math.round(n * 10) / 10;
}

export function resultsRouter({ store, log }) {
  const r = express.Router();

  const loadProject = (id) => {
    const p = UUID.test(id) && store.getProject(id);
    if (!p) throw notFound('Project');
    return p;
  };
  const loadExperiment = (id) => {
    const e = UUID.test(id) && store.getExperiment(id);
    if (!e) throw notFound('Test');
    return e;
  };

  r.get('/projects/:id/experiments', (req, res) => {
    loadProject(req.params.id);
    res.json(store.listExperiments(req.params.id).map(withAnalysis));
  });

  r.post('/projects/:id/experiments', (req, res) => {
    const project = loadProject(req.params.id);
    const { exportId, options, startedOn = null } = req.body || {};
    const manifest = UUID.test(exportId || '') && store.getExport(exportId);
    if (!manifest || manifest.projectId !== project.id) throw notFound('Export');
    if (store.getExperimentByExport(exportId)) throw conflict('A test is already recorded for this export.', { id: store.getExperimentByExport(exportId).id });
    const available = manifest.variants.map((v) => v.option);
    const chosen = options ?? available;
    if (!Array.isArray(chosen) || new Set(chosen).size !== chosen.length || chosen.some((o) => !available.includes(o))) {
      throw badRequest(`options must be distinct options from this export (${available.join(', ')})`);
    }
    if (chosen.length < 2) throw badRequest('A test compares at least two options.');
    if (startedOn !== null && !isDay(startedOn)) throw badRequest('startedOn must be a date (YYYY-MM-DD)');
    const exp = store.createExperiment(project.id, manifest, chosen, { startedOn });
    log.info('test recorded', { projectId: project.id, options: chosen.length });
    res.status(201).json(withAnalysis(exp));
  });

  r.patch('/experiments/:id', (req, res) => {
    const current = loadExperiment(req.params.id);
    const body = req.body || {};
    if (body.notes !== undefined && (typeof body.notes !== 'string' || body.notes.length > MAX_NOTES)) throw badRequest(`notes must be text of at most ${MAX_NOTES} characters`);
    if (body.arms !== undefined && !Array.isArray(body.arms)) throw badRequest('arms must be a list');
    const arms = (body.arms || []).map((a) => ({
      option: a?.option,
      watchShare: num(a?.watchShare, 'watchShare'),
      impressions: num(a?.impressions, 'impressions', { integer: true }),
      clicks: num(a?.clicks, 'clicks', { integer: true })
    }));
    // Validate the result as it will be after the patch, not the patch alone.
    const merged = {
      startedOn: body.startedOn !== undefined ? body.startedOn : current.startedOn,
      endedOn: body.endedOn !== undefined ? body.endedOn : current.endedOn,
      outcome: body.outcome !== undefined ? body.outcome : current.outcome,
      winnerOption: body.winnerOption !== undefined ? body.winnerOption : current.winnerOption,
      arms: current.arms.map((a) => {
        const p = arms.find((x) => x.option === a.option) || {};
        return { option: a.option, watchShare: p.watchShare !== undefined ? p.watchShare : a.watchShare,
          impressions: p.impressions !== undefined ? p.impressions : a.impressions, clicks: p.clicks !== undefined ? p.clicks : a.clicks };
      })
    };
    if (merged.outcome && !OUTCOMES[merged.outcome]?.decisive && body.winnerOption === undefined) merged.winnerOption = null;
    const unknown = arms.filter((a) => !current.arms.some((x) => x.option === a.option));
    const problems = [...unknown.map((a) => `Option ${a.option} was not part of this test`),
      ...validateResult(merged, current.arms.map((a) => a.option))];
    if (problems.length) throw badRequest(problems[0], problems);
    const saved = store.updateExperiment(current.id, { ...merged, notes: body.notes });
    if (!current.outcome && saved.outcome) log.info('test result recorded', { projectId: saved.projectId, outcome: saved.outcome });
    res.json(withAnalysis(saved));
  });

  r.delete('/experiments/:id', (req, res) => {
    store.deleteExperiment(loadExperiment(req.params.id).id);
    res.status(204).end();
  });

  return r;
}
