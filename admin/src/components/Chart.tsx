import { useState } from 'react'
import type { Series } from '../lib/api'

/** 2026-12-26 as 26 Dec. */
const dayName = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '')

/** Daily bars with the total, for the overview. Hover a bar for its day and value. */
export function Bars({ title, series, value = (d) => d.n, format = (n) => n.toLocaleString() }: { title: string; series: Series; value?: (d: Series[number]) => number; format?: (n: number) => string }) {
  const vals = series.map(value)
  const max = Math.max(1, ...vals)
  const total = vals.reduce((a, b) => a + b, 0)
  return (
    <div className="card min-w-0 p-4">
      <p className="micro">{title}</p>
      <p className="mt-1.5 font-display text-[22px] leading-none font-semibold num">{format(total)}</p>
      <div className="mt-4 flex h-24 items-end gap-[2px]" role="img" aria-label={`${title}: ${format(total)} over ${series.length} days`}>
        {series.map((d, i) => (
          <div key={d.day} title={`${d.day}: ${format(vals[i])}`} className="group relative h-full min-w-0 flex-1">
            <div className="absolute inset-x-0 bottom-0 rounded-t-[2px] bg-fg/75 transition-colors group-hover:bg-acid" style={{ height: `${Math.max(vals[i] ? 4 : 1, (vals[i] / max) * 100)}%`, opacity: vals[i] ? 1 : 0.15 }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-faint">
        <span>{dayName(series[0]?.day)}</span>
        <span>{dayName(series.at(-1)?.day)}</span>
      </div>
    </div>
  )
}

/**
 * A daily line with a soft fill, gridlines and a hover readout: the one large chart on the overview.
 * Shows the last `days` points; the earlier half of the series is drawn faint for comparison.
 */
export function Trend({ series, value = (d) => d.n, format = (n) => n.toLocaleString(), height = 220, previous, tone = 'text-acid' }: { series: Series; value?: (d: Series[number]) => number; format?: (n: number) => string; height?: number; previous?: number[]; tone?: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const vals = series.map(value)
  const max = Math.max(1, ...vals, ...(previous ?? [])) * 1.1
  const W = 1000
  const H = height
  const x = (i: number) => (series.length < 2 ? 0 : (i / (series.length - 1)) * W)
  const y = (v: number) => H - (v / max) * (H - 8)
  // A gentle curve through the points; flat control handles keep it from overshooting a day's value.
  const line = vals
    .map((v, i) => {
      if (!i) return `M${x(0).toFixed(1)},${y(v).toFixed(1)}`
      const mid = ((x(i - 1) + x(i)) / 2).toFixed(1)
      return `C${mid},${y(vals[i - 1]!).toFixed(1)} ${mid},${y(v).toFixed(1)} ${x(i).toFixed(1)},${y(v).toFixed(1)}`
    })
    .join('')
  const past = previous?.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  const ticks = [0.25, 0.5, 0.75, 1].map((t) => Math.round((max / 1.1) * t))
  const h = hover ?? vals.length - 1
  return (
    <div className="relative">
      <div className="mb-3 flex items-baseline gap-3">
        <p className="font-display text-[22px] leading-none font-semibold num">{format(vals[h] ?? 0)}</p>
        <p className="text-sm text-dim">
          {dayName(series[h]?.day)}
          {previous && `, ${format(previous[h] ?? 0)} the period before (dashed)`}
        </p>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className={`block w-full overflow-visible ${tone}`}
        style={{ height }}
        role="img"
        aria-label={`Daily values from ${series[0]?.day} to ${series.at(-1)?.day}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setHover(Math.max(0, Math.min(series.length - 1, Math.round(((e.clientX - r.left) / r.width) * (series.length - 1)))))
        }}
      >
        {past && <path d={past} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" className="text-faint" />}
        {ticks.map((t) => (
          <line key={t} x1="0" x2={W} y1={y(t)} y2={y(t)} stroke="var(--k-line)" vectorEffect="non-scaling-stroke" />
        ))}
        <defs>
          <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.16" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${line}L${W},${H}L0,${H}Z`} fill="url(#trend-fill)" />
        <path d={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        <line x1={x(h)} x2={x(h)} y1="0" y2={H} stroke="var(--k-line-strong)" vectorEffect="non-scaling-stroke" />
        <circle cx={x(h)} cy={y(vals[h] ?? 0)} r="4" fill="var(--k-panel)" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-2 flex justify-between text-xs text-faint">
        <span>{dayName(series[0]?.day)}</span>
        <span>{dayName(series.at(-1)?.day)}</span>
      </div>
    </div>
  )
}
