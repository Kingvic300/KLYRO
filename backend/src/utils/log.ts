import pino from 'pino'

/** Structured JSON logs. Secrets, tokens, assertions and codes are redacted wherever they appear. */
export const REDACT = [
  'authorization', '*.authorization', 'headers.authorization', 'req.headers.authorization',
  'token', '*.token', 'accessToken', '*.accessToken', 'refreshToken', '*.refreshToken',
  'secretKey', '*.secretKey', 'apiKey', '*.apiKey', 'otp', '*.otp', 'nin', '*.nin',
  'signature_der', 'assertion', '*.assertion', 'clientDataJSON', '*.clientDataJSON',
]

export const log = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  base: { service: 'klyro-backend' },
  redact: { paths: REDACT, censor: '[redacted]' },
  timestamp: pino.stdTimeFunctions.isoTime,
})
export type Logger = typeof log
