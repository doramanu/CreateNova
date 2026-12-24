// Early performance for a project's published video: its views over the first two days against the creator's
// own earlier uploads at the same age. Reading it may take one public view-count read (1 quota unit).

import express from 'express';
import { toHttpError } from '../youtube.js';

export function earlyRouter({ early, youtube, own }) {
  const r = express.Router();

  r.get('/projects/:id/early', async (req, res) => {
    const project = own.project(req, req.params.id);
    let out;
    try { out = await early.read(req.user.id, project); } catch (err) { throw toHttpError(err); }
    res.json({ linked: Boolean(project.publishedVideoId), ...out, youtube: youtube.status(req.user.id) });
  });

  return r;
}
