/** Mirrors backend/src/service/admin/roles.ts. The server enforces it; this only hides what would fail. */
export const ROLES = ['owner', 'operations', 'finance', 'support', 'developer', 'analyst', 'compliance'] as const
export type Role = (typeof ROLES)[number]
export type Permission = 'money' | 'disputes' | 'review' | 'lock' | 'notes' | 'team' | 'aml'
const PERMISSIONS: Record<Role, Permission[]> = {
  owner: ['money', 'disputes', 'review', 'lock', 'notes', 'team', 'aml'],
  operations: ['money', 'disputes', 'review', 'lock', 'notes'],
  finance: ['money', 'disputes', 'notes'],
  support: ['disputes', 'lock', 'notes'],
  developer: ['review', 'notes'],
  analyst: [],
  compliance: ['aml', 'notes'],
}
export const can = (role: Role, p: Permission) => PERMISSIONS[role]?.includes(p) ?? false
export const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including staff, server switches and compliance.',
  operations: 'Money actions, disputes, reviews, locking and notes.',
  finance: 'Money actions, disputes and notes.',
  support: 'Disputes, locking and notes. Cannot move money.',
  developer: 'Apps, webhooks, access and merchant reviews, and notes. Cannot move money.',
  analyst: 'Read only.',
  compliance: 'Sanctions and money laundering alerts, records of closed accounts, and notes. Cannot move money.',
}
