import { badRequest } from './errors.js';
import { VIDEO_FORMATS } from '../../shared/claims.js';

/** The video type in a request body: undefined when it isn't given, refused when it isn't one we know. */
export function videoFormat(value) {
  if (value !== undefined && !VIDEO_FORMATS.includes(value)) throw badRequest(`format must be one of ${VIDEO_FORMATS.join(', ')}`);
  return value;
}
