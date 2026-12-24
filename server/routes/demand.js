// Search competition for a phrase: the top YouTube results, read for age, views a day and channel size. Never a
// search volume. Uses the same daily quota budget and cache as the research board; a phrase costs 102 units at
// most once a day.

import express from 'express';
import { badRequest } from '../lib/errors.js';
import { normalizePhrase, competitionRead } from '../../shared/demand.js';

export function demandRouter({ youtube, log }) {
  const r = express.Router();

  r.get('/search-demand', async (req, res) => {
    const phrase = normalizePhrase(req.query.q);
    if (!phrase) throw badRequest('Enter a search phrase of at least two characters.');
    const out = await youtube.search(phrase, { owner: req.user.id });
    const read = competitionRead(out.results, Date.now());
    if (!out.cached) log.info('search read', { source: out.source, results: out.results.length, verdict: read.verdict });
    res.json({ query: out.query, source: out.source, fetchedAt: out.fetchedAt, cached: out.cached, read, youtube: youtube.status(req.user.id) });
  });

  return r;
}
