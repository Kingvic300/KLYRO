/** Single-key shortcuts on desktop. They do nothing while typing in a field or with a modifier held. */
export const SHORTCUTS: { key: string; label: string; to?: string; action?: 'palette' | 'help' | 'hide' }[] = [
  { key: 'P', label: 'Pay someone', to: '/app/pay' },
  { key: 'R', label: 'Receive', to: '/app/receive' },
  { key: 'H', label: 'History', to: '/app/history' },
  { key: 'B', label: 'Bills and airtime', to: '/app/bills' },
  { key: 'G', label: 'Go home', to: '/app' },
  { key: '.', label: 'Hide or show balances', action: 'hide' },
  { key: '/', label: 'Search pages and actions', action: 'palette' },
  { key: '?', label: 'Show these shortcuts', action: 'help' },
]

export const keyFor = (to: string) => SHORTCUTS.find((s) => s.to === to)?.key

/** True when the key press belongs to a text field, so shortcuts must stay out of the way. */
export function typing(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
}
