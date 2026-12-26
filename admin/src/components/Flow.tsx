/** Naira in and out as one stream: what people bought on the left, what they cashed out on the right, and the difference splitting off or joining. */
const W = 1000
const H = 150
const THICK = 104

/** A band from one height on the left edge to another on the right. */
const band = (y0: number, h0: number, y1: number, h1: number) => `M0,${y0}C${W * 0.45},${y0} ${W * 0.55},${y1} ${W},${y1}V${y1 + h1}C${W * 0.55},${y1 + h1} ${W * 0.45},${y0 + h0} 0,${y0 + h0}Z`

export function NairaFlow({ bought, cashed }: { bought: number; cashed: number }) {
  const top = Math.max(bought, cashed)
  if (!top) return <p className="py-6 text-sm text-dim">No naira moved in this period.</p>
  const through = (Math.min(bought, cashed) / top) * THICK
  const rest = THICK - through
  const more = bought >= cashed
  const gap = rest > 0.5 && through > 0.5 ? H - THICK : 0
  // The bigger side is one whole block in the middle; on the other side it has split in two, with a gap between.
  const mid = (H - THICK) / 2
  const upper = mid - gap / 2
  const lower = mid + through + gap / 2
  const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`
  return (
    <div className="grid grid-cols-2 items-center gap-x-6 gap-y-3 md:grid-cols-[auto_minmax(0,1fr)_auto]">
      <Side label="Naira in" value={naira(bought)} note="bought USDC and other coins" />
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${naira(bought)} bought, ${naira(cashed)} cashed out`} className="order-last col-span-2 h-24 w-full md:order-none md:col-span-1 md:h-32">
        {through > 0.5 && <path d={more ? band(mid, through, upper, through) : band(upper, through, mid, through)} fill="var(--k-accent)" />}
        {rest > 0.5 && <path d={more ? band(mid + through, rest, lower, rest) : band(lower, rest, mid + through, rest)} fill="var(--k-fg)" fillOpacity="0.2" />}
      </svg>
      <Side end label="Naira out" value={naira(cashed)} note={bought === cashed ? 'cashed out to banks' : `${naira(Math.abs(bought - cashed))} ${more ? 'less than came in' : 'more than came in'}`} />
    </div>
  )
}

function Side({ label, value, note, end }: { label: string; value: string; note: string; end?: boolean }) {
  return (
    <div className={end ? 'text-right md:text-left' : ''}>
      <p className="text-sm text-dim">{label}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight num sm:text-2xl">{value}</p>
      <p className="mt-1 text-xs text-dim">{note}</p>
    </div>
  )
}
