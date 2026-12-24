// The YouTube Analytics connection: status, Google's consent flow, sync now, and disconnect.

import express from 'express';
import { toHttpError } from '../youtube.js';

export function googleRouter({ connection }) {
  const r = express.Router();
  const wrap = async (fn) => { try { return await fn(); } catch (err) { throw toHttpError(err); } };

  r.get('/google/status', (req, res) => res.json(connection.status(req.user.id)));

  r.post('/google/connect', (req, res) => res.json({ url: connection.start(req.user.id) }));

  // Google sends the browser here after its consent screen. Whatever happens, the creator lands back on Insights,
  // where the status explains it. Nothing in the query is echoed into the page.
  r.get('/google/callback', async (req, res) => {
    const { code, state, error } = req.query;
    try { await connection.finish(req.user.id, { code, state, error }); } catch { /* finish records its own failures */ }
    res.redirect(303, '/#/insights');
  });

  r.post('/google/sync', async (req, res) => {
    const out = await wrap(() => connection.sync(req.user.id));
    res.json({ ...out, status: connection.status(req.user.id) });
  });

  r.post('/google/disconnect', async (req, res) => {
    const { deleted, revoked } = await connection.disconnect(req.user.id);
    res.json({ deleted, revoked, status: connection.status(req.user.id) });
  });

  return r;
}
