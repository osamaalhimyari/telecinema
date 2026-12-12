/**
 * The one error a source script (or the engine) throws on purpose. `key` is a
 * translatable message key (e.g. `topcinema_not_found`, `source_unavailable`)
 * and `status` the HTTP status the API answers with, so "the site had
 * nothing" (404) stays distinct from "we couldn't reach the site" (502).
 */
export class SourceError extends Error {
  constructor(
    public key: string,
    public status = 502
  ) {
    super(key)
  }
}

export const NOT_FOUND = 'source_not_found'
export const UNAVAILABLE = 'source_unavailable'
export const TIMEOUT = 'source_timeout'
