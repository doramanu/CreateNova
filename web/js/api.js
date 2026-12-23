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
  exportPackage: (id, body) => request('POST', `/projects/${id}/exports`, body)
};
