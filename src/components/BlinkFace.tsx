/** Face-scan glyph whose eyes blink. Matches lucide ScanFace geometry. */
export function BlinkFace({ className = 'size-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <g className="origin-[12px_9px] animate-blink">
        <path d="M9 9h.01M15 9h.01" strokeWidth="2.6" />
      </g>
    </svg>
  )
}
