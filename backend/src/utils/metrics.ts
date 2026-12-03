/** Process-local counters and gauges, exported in Prometheus text format at GET /v1/metrics. */
const counters = new Map<string, number>()
const gauges = new Map<string, number>()
const key = (name: string, labels: Record<string, string | number> = {}) => {
  const l = Object.entries(labels).map(([k, v]) => `${k}="${String(v).replace(/"/g, '')}"`).join(',')
  return l ? `${name}{${l}}` : name
}
export const metrics = {
  inc(name: string, labels?: Record<string, string | number>, by = 1) {
    const k = key(name, labels)
    counters.set(k, (counters.get(k) ?? 0) + by)
  },
  gauge(name: string, value: number, labels?: Record<string, string | number>) {
    gauges.set(key(name, labels), value)
  },
  render() {
    const lines: string[] = []
    for (const [k, v] of counters) lines.push(`klyro_${k} ${v}`)
    for (const [k, v] of gauges) lines.push(`klyro_${k} ${v}`)
    return lines.sort().join('\n') + '\n'
  },
  reset() {
    counters.clear()
    gauges.clear()
  },
}
