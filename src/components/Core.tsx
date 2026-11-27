import { Fingerprint } from 'lucide-react'
import { cx } from './ui'

type Mode = 'idle' | 'scan' | 'ok' | 'bad'

/** Biometric pulse: rings breathe out from the fingerprint. Decorative. */
export function Core({ mode = 'idle', className }: { mode?: Mode; className?: string }) {
  const tone = mode === 'bad' ? 'text-bad' : mode === 'ok' ? 'text-mint' : 'text-acid-ink'
  const bg = mode === 'bad' ? 'bg-bad' : mode === 'ok' ? 'bg-mint' : 'bg-acid'
  return (
    <div className={cx('relative grid aspect-square place-items-center', tone, className)} aria-hidden>
      {[0, 0.85, 1.7].map((d) => (
        <span
          key={d}
          className={cx('absolute inset-[22%] rounded-full border-2 border-current', mode === 'idle' ? 'animate-pulse-ring opacity-0' : mode === 'scan' ? 'animate-pulse-ring' : 'opacity-0')}
          style={{ animationDelay: `${d}s`, animationDuration: mode === 'scan' ? '1.6s' : undefined }}
        />
      ))}
      <span className={cx('absolute inset-[22%] rounded-full opacity-10 transition-colors duration-500', bg)} />
      <span className="absolute inset-[30%] rounded-full border border-current/25 bg-panel shadow-[var(--k-shadow)] transition-colors duration-500" />
      <span className="relative grid size-[40%] place-items-center overflow-hidden rounded-full">
        <Fingerprint className="size-[70%] transition-colors duration-500" strokeWidth={1.4} />
        {mode === 'scan' && <span className={cx('absolute inset-x-0 h-1/2 animate-scan bg-gradient-to-b from-transparent to-transparent opacity-30', 'via-current')} />}
      </span>
    </div>
  )
}
