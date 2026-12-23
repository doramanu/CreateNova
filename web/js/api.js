export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error?.details;
  }
}

async function request(method, url, body) {
  let res;
  try {
    res = await fetch(`/api${url}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new ApiError(0, { error: { message: 'Cannot reach the CreateNova server. Is it running?' } });
  }
  if (res.status === 204) return null;
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

export const api = {
  health: () => request('GET', '/health'),
  projects: () => request('GET', '/projects'),
  createProject: (fields) => request('POST', '/projects', fields),
  createDemo: () => request('POST', '/demo'),
  project: (id) => request('GET', `/projects/${id}`),
  updateProject: (id, fields) => request('PATCH', `/projects/${id}`, fields),
  deleteProject: (id) => request('DELETE', `/projects/${id}`),
  generate: (id, slots) => request('POST', `/projects/${id}/generate`, slots ? { slots } : {}),
  job: (id) => request('GET', `/jobs/${id}`),
  cancelJob: (id) => request('POST', `/jobs/${id}/cancel`),
  saveVariant: (id, body) => request('PUT', `/variants/${id}`, body),
  versions: (id) => request('GET', `/variants/${id}/versions`),
  restore: (id, version) => request('POST', `/variants/${id}/restore`, { version }),
  exportPackage: (id, body) => request('POST', `/projects/${id}/exports`, body),
  assets: (id) => request('GET', `/projects/${id}/assets`),
  deleteAsset: (id) => request('DELETE', `/assets/${id}`),
  metrics: () => request('GET', '/metrics'),

  // research board
  youtubeStatus: () => request('GET', '/youtube/status'),
  channel: (q) => request('GET', `/youtube/channel?q=${encodeURIComponent(q)}`),
  references: () => request('GET', '/references'),
  reference: (id) => request('GET', `/references/${id}`),
  addReference: (body) => request('POST', '/references', body),
  updateReference: (id, body) => request('PATCH', `/references/${id}`, body),
  refreshReference: (id) => request('POST', `/references/${id}/refresh`),
  deleteReference: (id) => request('DELETE', `/references/${id}`),
  briefFromReference: (id) => request('POST', `/references/${id}/brief`, {}),
  linkReference: (projectId, refId, note) => request('PUT', `/projects/${projectId}/references/${refId}`, { note }),
  unlinkReference: (projectId, refId) => request('DELETE', `/projects/${projectId}/references/${refId}`),

  // test results
  createExperiment: (projectId, body) => request('POST', `/projects/${projectId}/experiments`, body),
  updateExperiment: (id, body) => request('PATCH', `/experiments/${id}`, body),
  deleteExperiment: (id) => request('DELETE', `/experiments/${id}`),

  // lessons and insights
  lessons: () => request('GET', '/lessons'),
  lesson: (id) => request('GET', `/lessons/${id}`),
  addLesson: (body) => request('POST', '/lessons', body),
  updateLesson: (id, body) => request('PATCH', `/lessons/${id}`, body),
  deleteLesson: (id) => request('DELETE', `/lessons/${id}`),
  linkLesson: (projectId, lessonId) => request('PUT', `/projects/${projectId}/lessons/${lessonId}`),
  unlinkLesson: (projectId, lessonId) => request('DELETE', `/projects/${projectId}/lessons/${lessonId}`),
  insights: () => request('GET', '/insights'),

  // published performance
  setPublishedVideo: (projectId, video) => request('PUT', `/projects/${projectId}/published-video`, { video }),
  addStat: (projectId, body) => request('POST', `/projects/${projectId}/stats`, body),
  deleteStat: (id) => request('DELETE', `/stats/${id}`),
  async importStudioCsv(file, { period, capturedOn } = {}) {
    const q = new URLSearchParams({ period: period || '', ...(capturedOn ? { capturedOn } : {}) });
    let res;
    try {
      res = await fetch(`/api/analytics/import?${q}`, { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: file });
    } catch {
      throw new ApiError(0, { error: { message: 'Cannot reach the CreateNova server.' } });
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, json?.error ? json : { error: { message: res.status === 413 ? 'That file is larger than 2 MB. Export only the Content table.' : `Import failed (${res.status})` } });
    return json;
  },

  /** Uploads raw bytes; the server identifies the image from its content. */
  async uploadAsset(projectId, file) {
    let res;
    try {
      res = await fetch(`/api/projects/${projectId}/assets`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': file.name.replace(/[^\w .()-]/g, '') },
        body: file
      });
    } catch {
      throw new ApiError(0, { error: { message: 'Cannot reach the CreateNova server.' } });
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, json?.error ? json : { error: { message: res.status === 413 ? 'That image is larger than 8 MB.' : `Upload failed (${res.status})` } });
    return json;
  }
};
