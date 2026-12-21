/**
 * Small, dependency-free charts: one-series line with a crosshair tooltip, one-series bars with
 * per-bar tooltips, a stacked allocation bar with a labelled legend, and a sparkline.
 * Colors come from --series-N (the validated categorical palette), in fixed order.
 */
import { useId, useRef, useState } from 'react'
import { KlyroEmpty } from './KlyroEmpty'

const fmtUsd = (n: number) => `$${n.toLocaleString(undefined, { maximumFractionDigits: n < 10 ? 2 : 0 })}`

export function LineChart({ points, height = 180, format = fmtUsd, label }: { points: { t: number; v: number }[]; height?: number; format?: (n: number) => string; label: string }) {
  const ref = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const id = useId()
  if (points.length < 2)
    return (
      <KlyroEmpty title="Not enough data yet">Your chart starts filling in tomorrow, after the first daily snapshot.</KlyroEmpty>
    )
  const W = 600
  const H = height
  const pad = { l: 8, r: 8, t: 12, b: 22 }
  const vs = points.map((p) => p.v)
  const min = Math.min(...vs)
  const max = Math.max(...vs)
  const span = max - min || 1
  const x = (i: number) => pad.l + (i / (points.length - 1)) * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b)
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('')
  const area = `${d}L${x(points.length - 1)},${H - pad.b}L${x(0)},${H - pad.b}Z`
  const h = hover !== null ? points[hover] : null
  return (
    <figure className="relative">
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none"
        role="img"
        aria-label={`${label}: from ${format(points[0].v)} to ${format(points[points.length - 1].v)}`}
        onPointerMove={(e) => {
          const r = ref.current!.getBoundingClientRect()
          const fx = ((e.clientX - r.left) / r.width) * W
          setHover(Math.max(0, Math.min(points.length - 1, Math.round(((fx - pad.l) / (W - pad.l - pad.r)) * (points.length - 1)))))
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--series-1)" stopOpacity="0.18" />
            <stop offset="1" stopColor="var(--series-1)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="var(--k-line, currentColor)" strokeOpacity="0.4" />
        <path d={area} fill={`url(#${id})`} />
        <path d={d} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <text x={pad.l} y={H - 6} className="fill-[var(--k-dim,#888)] text-xs">
          {new Date(points[0].t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </text>
        <text x={W - pad.r} y={H - 6} textAnchor="end" className="fill-[var(--k-dim,#888)] text-xs">
          {new Date(points[points.length - 1].t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
        </text>
        {h && hover !== null && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="currentColor" strokeOpacity="0.25" />
            <circle cx={x(hover)} cy={y(h.v)} r="4.5" fill="var(--series-1)" stroke="var(--k-panel,#fff)" strokeWidth="2" />
          </>
        )}
      </svg>
      {h && hover !== null && (
        <div className="pointer-events-none absolute top-0 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs shadow" style={{ left: `clamp(0px, calc(${(x(hover) / W) * 100}% - 50px), calc(100% - 110px))` }}>
          <p className="text-dim">{new Date(h.t).toLocaleDateString()}</p>
          <p className="font-mono">{format(h.v)}</p>
        </div>
      )}
    </figure>
  )
}

export function Bars({ bars, height = 140, format = fmtUsd, label }: { bars: { label: string; v: number; note?: string }[]; height?: number; format?: (n: number) => string; label: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(...bars.map((b) => b.v), 1)
  return (
    <figure className="relative" aria-label={label}>
      <div className="flex items-end gap-[2px]" style={{ height }}>
        {bars.map((b, i) => (
          <button
            key={i}
            type="button"
            className="group relative flex h-full flex-1 items-end"
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(null)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            aria-label={`${b.label}: ${format(b.v)}`}
          >
            <span className="w-full rounded-t-[4px] bg-[var(--series-1)] transition-opacity group-hover:opacity-80" style={{ height: `${Math.max(b.v > 0 ? 2 : 0, (b.v / max) * 100)}%` }} />
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-dim">
        <span>{bars[0]?.label}</span>
        <span>{bars[bars.length - 1]?.label}</span>
      </div>
      {hover !== null && (
        <div className="pointer-events-none absolute -top-2 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs shadow" style={{ left: `clamp(0px, calc(${((hover + 0.5) / bars.length) * 100}% - 50px), calc(100% - 110px))` }}>
          <p className="text-dim">{bars[hover].label}</p>
          <p className="font-mono">{format(bars[hover].v)}</p>
          {bars[hover].note && <p className="text-dim">{bars[hover].note}</p>}
        </div>
      )}
    </figure>
  )
}

/** Stacked share bar. Slots follow the order given, so give it a stable order (by asset, not by size). */
/** Each token in its own brand colour, so the same token looks the same everywhere. */
const TOKEN_COLOR: Record<string, string> = { USDC: '#2775ca', XLM: 'var(--k-fg)', SOL: '#9945ff', ETH: '#627eea', STRK: '#ec796b', SUI: '#4da2ff', USDT: '#26a17b' }
const colorOf = (label: string, i: number) => TOKEN_COLOR[label] ?? `var(--series-${(i % 6) + 1})`

export function Allocation({ parts }: { parts: { label: string; v: number }[] }) {
  const total = parts.reduce((a, p) => a + p.v, 0)
  const shown = parts.filter((p) => p.v > 0)
  if (!total) return <p className="text-sm text-dim">Nothing held yet. Receive or buy some dollars and your mix shows here.</p>
  return (
    <div className="space-y-3">
      <div className="flex h-3 gap-[2px] overflow-hidden rounded-full" role="img" aria-label={shown.map((p) => `${p.label} ${Math.round((p.v / total) * 100)}%`).join(', ')}>
        {parts.map((p, i) => p.v > 0 && <span key={p.label} title={`${p.label}: ${fmtUsd(p.v)}`} style={{ width: `${(p.v / total) * 100}%`, background: colorOf(p.label, i) }} />)}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
        {parts.map(
          (p, i) =>
            p.v > 0 && (
              <li key={p.label} className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-[3px]" style={{ background: colorOf(p.label, i) }} />
                {p.label} <span className="font-mono text-dim">{((p.v / total) * 100).toFixed(1)}%</span>
              </li>
            ),
        )}
      </ul>
    </div>
  )
}

/** `quiet`: a grey line, for lists where the percent beside it already carries the colour. */
export function Sparkline({ values, up, quiet }: { values: number[]; up: boolean; quiet?: boolean }) {
  if (values.length < 2) return null
  const min = Math.min(...values)
  const span = Math.max(...values) - min || 1
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * 100).toFixed(1)},${(28 - ((v - min) / span) * 26).toFixed(1)}`).join('')
  return (
    <svg viewBox="0 0 100 30" className="h-7 w-20" aria-hidden="true">
      <path d={d} fill="none" stroke={quiet ? 'var(--color-dim)' : up ? 'var(--color-mint, #10b981)' : 'var(--color-bad, #ef4444)'} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
