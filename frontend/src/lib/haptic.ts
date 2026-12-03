/** A short buzz on phones that support it (Android). Quietly does nothing elsewhere. */
export function haptic(kind: 'tap' | 'success' | 'warn' = 'tap') {
  try {
    navigator.vibrate?.(kind === 'success' ? [12, 60, 24] : kind === 'warn' ? [30, 40, 30] : 10)
  } catch {
    /* not allowed */
  }
}
