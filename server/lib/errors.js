export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, details) => new HttpError(400, 'bad_request', message, details);
export const notFound = (what = 'Resource') => new HttpError(404, 'not_found', `${what} not found`);
export const conflict = (message, details) => new HttpError(409, 'conflict', message, details);

/** Thrown by providers. `retryable` drives the job runner's bounded retries. */
export class ProviderError extends Error {
  constructor(message, { retryable = false, code = 'provider_error' } = {}) {
    super(message);
    this.retryable = retryable;
    this.code = code;
  }
}
