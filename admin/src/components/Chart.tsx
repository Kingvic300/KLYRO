import type { Series } from '../lib/api'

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
      <div className="mt-2 flex justify-between text-[11px] text-faint">
        <span>{series[0]?.day.slice(5)}</span>
        <span>{series.at(-1)?.day.slice(5)}</span>
      </div>
    </div>
  )
}
