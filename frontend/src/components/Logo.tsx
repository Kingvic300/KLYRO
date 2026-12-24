import { Link } from 'react-router-dom'

/**
 * Keyhole mark: the round head is a face, the yellow dot is its eye.
 * The eye blinks every few seconds (disabled under reduced motion).
 */
export function Mark({ className = 'size-8', blink = true }: { className?: string; blink?: boolean }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <circle cx="16" cy="12" r="10" fill="var(--k-fg)" />
      <path d="M11.6 19.5 9.7 27.6A1.9 1.9 0 0 0 11.55 30h8.9a1.9 1.9 0 0 0 1.85-2.4l-1.9-8.1Z" fill="var(--k-fg)" />
      <g data-blink={blink ? '' : undefined} className="origin-[16px_12px]">
        <path d="M9.4 12C13 7.6 19 7.6 22.6 12 19 16.4 13 16.4 9.4 12Z" fill="var(--k-accent)" />
        {/* Pupil stays dark in both themes so the eye reads on the white dark-mode keyhole. */}
        <circle cx="16" cy="12" r="2.3" fill="var(--k-on-accent)" data-look={blink ? '' : undefined} className="transition-transform duration-500" />
      </g>
    </svg>
  )
}

export function Logo({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="group flex items-center gap-2 text-fg" aria-label="Klyro home">
      <Mark className="size-8 transition-transform duration-300 group-hover:-rotate-6" />
      <span className="font-display text-[21px] font-bold tracking-[-0.04em]">klyro</span>
    </Link>
  )
}
