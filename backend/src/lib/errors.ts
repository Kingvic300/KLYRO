/** One error shape for every route: { error, code } (+ retryAfterSeconds on 429). Codes never get renamed. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

export const bad = (message: string, code = 'invalid_request', extra?: Record<string, unknown>) => new ApiError(400, code, message, extra)
export const unauthorized = (message = 'Sign in again.') => new ApiError(401, 'unauthorized', message)
export const notFound = (message = 'Not found.') => new ApiError(404, 'not_found', message)
export const unavailable = (message: string, code = 'unavailable') => new ApiError(503, code, message)
