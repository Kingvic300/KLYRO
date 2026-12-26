/** A row of small bars, one per day, for a table cell. Days with nothing keep a faint mark. */
export function Spark({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(1, ...values)
  return (
    <span role="img" aria-label={label} className="flex h-7 items-end gap-[2px]">
      {values.map((v, i) => (
        <span key={i} className={v ? 'w-[3px] rounded-[1px] bg-acid' : 'w-[3px] rounded-[1px] bg-line-strong'} style={{ height: `${v ? Math.max(12, (v / max) * 100) : 7}%` }} />
      ))}
    </span>
  )
}
/** The last 30 days as a full series, from rows that skip quiet days. */
export function last30(rows: { day: string; n: number }[]) {
  return Array.from({ length: 30 }, (_, i) => {
    const day = new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10)
    return { day, n: rows.find((r) => r.day === day)?.n ?? 0 }
  })
}
