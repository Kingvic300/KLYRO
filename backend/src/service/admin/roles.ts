/**
 * What each staff role may change. Every role can read the console, except compliance alerts. Anything not listed here
 * needs an Owner, so a new staff route is closed to other roles until someone adds it.
 */
export const ROLES = ['owner', 'operations', 'finance', 'support', 'developer', 'analyst', 'compliance'] as const
export type Role = (typeof ROLES)[number]
export type Permission = 'money' | 'disputes' | 'review' | 'lock' | 'notes' | 'team' | 'aml'

export const PERMISSIONS: Record<Role, Permission[]> = {
  owner: ['money', 'disputes', 'review', 'lock', 'notes', 'team', 'aml'],
  operations: ['money', 'disputes', 'review', 'lock', 'notes'],
  finance: ['money', 'disputes', 'notes'],
  support: ['disputes', 'lock', 'notes'],
  developer: ['review', 'notes'],
  analyst: [],
  compliance: ['aml', 'notes'],
}

const ROUTES: [RegExp, Permission | null][] = [
  [/\/logout$/, null],
  [/\/deposits\/[^/]+\/(forward|resolve)$/, 'money'],
  [/\/recurring\/[^/]+\/stop$/, 'money'],
  [/\/webhooks\/[^/]+\/retry$/, 'review'],
  [/\/disputes\/[^/]+\/(answer|triage|notes)$/, 'disputes'],
  [/\/apps\/[^/]+\/revoke$/, 'review'],
  [/\/access-requests\/[^/]+\/(approve|reject)$/, 'review'],
  [/\/merchants\/[^/]+\/review$/, 'review'],
  [/\/support\/[^/]+\/(reply|close)$/, 'disputes'],
  [/\/ids\/[^/]+\/status$/, 'review'],
  [/\/errors\/[^/]+\/status$/, 'review'],
  [/\/users\/[^/]+\/lock$/, 'lock'],
  [/\/recoveries\/[^/]+\/link$/, 'lock'],
  [/\/users\/[^/]+\/notes$/, 'notes'],
  [/\/aml\/.+$/i, 'aml'],
]

export function allowed(role: Role, method: string, path: string): boolean {
  // Compliance alerts are not for every role to read: nobody may learn they are being looked at.
  if (/\/aml(\/|$)/i.test(path)) return PERMISSIONS[role].includes('aml')
  if (method === 'GET' || method === 'HEAD') return true
  const hit = ROUTES.find(([re]) => re.test(path.split('?')[0]!.replace(/\/$/, '')))
  if (!hit) return role === 'owner'
  return hit[1] === null || PERMISSIONS[role].includes(hit[1])
}
