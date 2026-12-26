export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error?.details;
  }
}

// Every request carries this header. The server refuses writes without it, and a page on another site
// cannot add a custom header without a CORS preflight that the server never approves.
const APP = { 'X-CreateNova': '1' };

// A 401 means the session ended (signed out elsewhere, expired, password changed). Outside the account
// routes themselves, app.js listens for this and shows the sign-in screen.
function signedOut(url, status, code) {
  if (status === 401 && !url.startsWith('/auth/')) window.dispatchEvent(new CustomEvent('createnova:signedout'));
  // The privacy policy changed (or was never agreed to): app.js shows the agreement screen.
  if (status === 403 && code === 'policy_required') window.dispatchEvent(new CustomEvent('createnova:policy'));
}

async function send(url, init, fallback) {
  let res;
  try {
    res = await fetch(`/api${url}`, { ...init, headers: { ...APP, ...init.headers } });
  } catch {
    throw new ApiError(0, { error: { message: 'Cannot reach the CreateNova server. Is it running?' } });
  }
  if (res.status === 204) return null;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    signedOut(url, res.status, json?.error?.code);
    throw new ApiError(res.status, json?.error || !fallback ? json : { error: { message: fallback(res.status) } });
  }
  return json;
}

function request(method, url, body) {
  return send(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
}

export const api = {
  health: () => request('GET', '/health'),

  // accounts (only when the server runs with AUTH=on)
  me: () => request('GET', '/auth/me'),
  signUp: (body) => request('POST', '/auth/signup', body),
  signIn: (body) => request('POST', '/auth/login', body),
  agreePolicy: (version) => request('POST', '/auth/agree', { version }),
  signOut: () => request('POST', '/auth/logout'),
  changePassword: (current, next) => request('POST', '/auth/password', { current, next }),
  deleteAccount: (password) => request('DELETE', '/auth/account', { password }),
  setPilotOptIn: (optIn) => request('POST', '/auth/pilot', { optIn }),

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
  flagFeedback: (id) => request('GET', `/variants/${id}/feedback`),
  setFlagFeedback: (id, body) => request('PUT', `/variants/${id}/feedback`, body),
  saveUploadKit: (id, kit) => request('PUT', `/projects/${id}/upload-kit`, kit),
  flagRules: () => request('GET', '/flag-rules'),
  setQuietRule: (code, quiet) => request('PUT', '/flag-rules', { code, quiet }),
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
  briefFromReference: (id, format) => request('POST', `/references/${id}/brief`, { format }),
  linkReference: (projectId, refId, note) => request('PUT', `/projects/${projectId}/references/${refId}`, { note }),
  unlinkReference: (projectId, refId) => request('DELETE', `/projects/${projectId}/references/${refId}`),

  // niche radar and ideas
  radar: () => request('GET', '/radar'),
  watchChannel: (channel) => request('POST', '/radar/channels', { channel }),
  unwatchChannel: (channelId) => request('DELETE', `/radar/channels/${encodeURIComponent(channelId)}`),
  radarDigest: () => request('GET', '/radar/digest'),
  markRadarSeen: () => request('POST', '/radar/seen'),
  videoQuestions: (video) => request('GET', `/radar/questions?video=${encodeURIComponent(video)}`),
  myQuestions: () => request('GET', '/radar/my-questions'),
  searchDemand: (q) => request('GET', `/search-demand?q=${encodeURIComponent(q)}`),
  ideas: () => request('GET', '/ideas'),
  addIdea: (body) => request('POST', '/ideas', body),
  updateIdea: (id, body) => request('PATCH', `/ideas/${id}`, body),
  deleteIdea: (id) => request('DELETE', `/ideas/${id}`),
  briefFromIdea: (id, format) => request('POST', `/ideas/${id}/brief`, { format }),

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
  googleStatus: () => request('GET', '/google/status'),
  googleConnect: () => request('POST', '/google/connect'),
  googleSync: () => request('POST', '/google/sync'),
  googleDisconnect: () => request('POST', '/google/disconnect'),
  earlyPerformance: (projectId) => request('GET', `/projects/${projectId}/early`),
  setPublishedVideo: (projectId, video) => request('PUT', `/projects/${projectId}/published-video`, { video }),
  addStat: (projectId, body) => request('POST', `/projects/${projectId}/stats`, body),
  deleteStat: (id) => request('DELETE', `/stats/${id}`),
  importStudioCsv(file, { period, capturedOn } = {}) {
    const q = new URLSearchParams({ period: period || '', ...(capturedOn ? { capturedOn } : {}) });
    return send(`/analytics/import?${q}`, { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: file },
      (status) => (status === 413 ? 'That file is larger than 2 MB. Export only the Content table.' : `Import failed (${status})`));
  },

  /** A background generated from a description (scenes only), saved to the project's images. */
  generateBackground: (projectId, prompt) => request('POST', `/projects/${projectId}/backgrounds`, { prompt }),

  /** Uploads raw bytes; the server identifies the image from its content. */
  uploadAsset(projectId, file) {
    return send(`/projects/${projectId}/assets`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': file.name.replace(/[^\w .()-]/g, '') },
      body: file
    }, (status) => (status === 413 ? 'That image is larger than 8 MB.' : `Upload failed (${status})`));
  }
};
