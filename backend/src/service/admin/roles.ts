/**
 * What each staff role may change. Every role can read the console. Anything not listed here
 * needs an Owner, so a new staff route is closed to other roles until someone adds it.
 */
export const ROLES = ['owner', 'operations', 'finance', 'support', 'developer', 'analyst'] as const
export type Role = (typeof ROLES)[number]
export type Permission = 'money' | 'disputes' | 'review' | 'lock' | 'notes' | 'team'

export const PERMISSIONS: Record<Role, Permission[]> = {
  owner: ['money', 'disputes', 'review', 'lock', 'notes', 'team'],
  operations: ['money', 'disputes', 'review', 'lock', 'notes'],
  finance: ['money', 'disputes', 'notes'],
  support: ['disputes', 'lock', 'notes'],
  developer: ['review', 'notes'],
  analyst: [],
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
]

export function allowed(role: Role, method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true
  const hit = ROUTES.find(([re]) => re.test(path.split('?')[0]!.replace(/\/$/, '')))
  if (!hit) return role === 'owner'
  return hit[1] === null || PERMISSIONS[role].includes(hit[1])
}
