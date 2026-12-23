// Lessons log and insights: what the creator has learned from tests, in their own words, and what the recorded
// tests add up to. Lessons linked to a brief are passed to generation and cited by the options they shaped.

import express from 'express';
import { badRequest, notFound, conflict } from '../lib/errors.js';
import { isDay, describeResult } from '../../shared/experiments.js';
import { summarizeResults, favoursProblem } from '../../shared/insights.js';

export const MAX_LESSONS = 300;
export const MAX_LESSONS_PER_PROJECT = 5;
const MAX_TEXT = 300;

function lessonFields(body, { partial }) {
  const out = {};
  if (body.text !== undefined || !partial) {
    if (typeof body.text !== 'string' || !body.text.trim()) throw badRequest('Write the lesson');
    if (body.text.trim().length > MAX_TEXT) throw badRequest(`A lesson is at most ${MAX_TEXT} characters`);
    out.text = body.text.trim().replace(/\s+/g, ' ');
  }
  if (body.observedOn !== undefined) {
    if (!isDay(body.observedOn)) throw badRequest('observedOn must be a date (YYYY-MM-DD)');
    out.observedOn = body.observedOn;
  }
  if (body.favours !== undefined) {
    const problem = favoursProblem(body.favours);
    if (problem) throw badRequest(problem);
    out.favours = body.favours;
  }
  return out;
}

export function learningRouter({ store, own }) {
  const r = express.Router();

  r.get('/lessons', (req, res) => res.json(store.listLessons(req.user.id)));

  r.post('/lessons', (req, res) => {
    const body = req.body || {};
    const fields = lessonFields(body, { partial: false });
    if (store.countLessons(req.user.id) >= MAX_LESSONS) throw conflict(`The log holds ${MAX_LESSONS} lessons. Remove some first.`);
    let experimentId = null;
    if (body.experimentId != null) {
      const exp = own.experiment(req, body.experimentId);
      if (!exp.outcome) throw conflict('Record the test result before drawing a lesson from it.');
      experimentId = exp.id;
    }
    const lesson = store.createLesson({ ...fields, ownerId: req.user.id, observedOn: fields.observedOn || new Date().toISOString().slice(0, 10), experimentId });
    res.status(201).json(lesson);
  });

  r.get('/lessons/:id', (req, res) => {
    const lesson = own.lesson(req, req.params.id);
    res.json({ ...lesson, usage: store.lessonUsage(lesson.id, req.user.id) });
  });

  r.patch('/lessons/:id', (req, res) => {
    const lesson = own.lesson(req, req.params.id);
    res.json(store.updateLesson(lesson.id, lessonFields(req.body || {}, { partial: true })));
  });

  r.delete('/lessons/:id', (req, res) => {
    // Generated versions keep their own snapshot of the lesson, so what it shaped stays traceable.
    store.deleteLesson(own.lesson(req, req.params.id).id);
    res.status(204).end();
  });

  r.put('/projects/:id/lessons/:lessonId', (req, res) => {
    const project = own.project(req, req.params.id);
    const lesson = own.lesson(req, req.params.lessonId);
    const linked = store.projectLessons(project.id);
    if (!linked.some((l) => l.id === lesson.id) && linked.length >= MAX_LESSONS_PER_PROJECT) {
      throw conflict(`A brief can draw on up to ${MAX_LESSONS_PER_PROJECT} lessons.`);
    }
    store.linkLesson(project.id, lesson.id);
    res.json(store.projectLessons(project.id));
  });

  r.delete('/projects/:id/lessons/:lessonId', (req, res) => {
    const project = own.project(req, req.params.id);
    if (!store.unlinkLesson(project.id, req.params.lessonId)) throw notFound('Linked lesson');
    res.status(204).end();
  });

  r.get('/insights', (req, res) => {
    const finished = store.finishedExperiments(req.user.id);
    res.json({
      summary: summarizeResults(finished),
      tests: finished.map((e) => ({ id: e.id, projectId: e.projectId, projectTitle: e.projectTitle, outcome: e.outcome,
        result: describeResult(e), endedOn: e.endedOn, arms: e.arms.map(({ option, angle, title, version }) => ({ option, angle, title, version })) }))
    });
  });

  return r;
}
