// Ownership checks. Every route that takes an id loads it through one of these, so a row that belongs to
// someone else is indistinguishable from one that doesn't exist: both are 404, and nothing about it leaks.

import { notFound } from './lib/errors.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function access(store) {
  const valid = (id) => typeof id === 'string' && UUID.test(id);

  const project = (req, id, what = 'Project') => {
    const p = valid(id) && store.getProject(id);
    if (!p || p.ownerId !== req.user.id) throw notFound(what);
    return p;
  };
  // Children are owned through their project.
  const child = (load, what) => (req, id) => {
    const row = valid(id) && load(id);
    if (!row) throw notFound(what);
    project(req, row.projectId, what);
    return row;
  };

  return {
    project,
    variant: child((id) => store.getVariant(id), 'Variant'),
    job: child((id) => store.getJob(id), 'Job'),
    asset: child((id) => store.getAsset(id), 'Image'),
    experiment: child((id) => store.getExperiment(id), 'Test'),
    stat: child((id) => store.getStat(id), 'Snapshot'),
    export: child((id) => store.getExport(id), 'Export'),
    reference(req, id) {
      const r = valid(id) && store.getReference(id);
      if (!r || r.ownerId !== req.user.id) throw notFound('Reference');
      return r;
    },
    idea(req, id) {
      const i = valid(id) && store.getIdea(id);
      if (!i || i.ownerId !== req.user.id) throw notFound('Idea');
      return i;
    },
    lesson(req, id) {
      const l = valid(id) && store.getLesson(id);
      if (!l || l.ownerId !== req.user.id) throw notFound('Lesson');
      return l;
    }
  };
}
