import { ArrowLeftRight, Banknote, BookUser, Code2, Gift, History, LayoutGrid, LineChart, Repeat, Settings, ShieldCheck, TrendingUp, type LucideIcon } from 'lucide-react'
import { HomeIcon, ReceiveIcon, SendIcon } from '../../components/NavIcons'

export type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; match?: string[]; soon?: boolean }

/**
 * One map of the app, shared by the desktop rail, the phone tabs and the command palette.
 * Money first, then the controls that make the account programmable, then the extras.
 */
export const overview: NavItem = { to: '/app', end: true, label: 'Overview', icon: HomeIcon, match: ['/app/portfolio', '/app/networks', '/app/statement'] }
export const pay: NavItem = { to: '/app/pay', label: 'Pay', icon: SendIcon, match: ['/app/requests', '/app/split', '/app/send'] }
export const recipients: NavItem = { to: '/app/contacts', label: 'Recipients', icon: BookUser, match: ['/app/people'] }
export const receive: NavItem = { to: '/app/receive', label: 'Receive', icon: ReceiveIcon }
export const naira: NavItem = { to: '/app/buy', label: 'Naira', icon: Banknote, match: ['/app/cash-out', '/app/bills', '/app/stellar-bills'] }
export const activity: NavItem = { to: '/app/history', label: 'Activity', icon: History }
export const security: NavItem = { to: '/app/security', label: 'Security', icon: ShieldCheck, match: ['/app/guardian'] }
export const automations: NavItem = { to: '/app/recurring', label: 'Automations', icon: Repeat }
export const developers: NavItem = { to: '/app/connect', label: 'Developers', icon: Code2, match: ['/app/dev'] }
export const settings: NavItem = { to: '/app/settings', label: 'Settings', icon: Settings, match: ['/app/delete-account'] }

export const groups: { name: string; items: NavItem[] }[] = [
  { name: 'Money', items: [overview, pay, receive, recipients, naira, activity] },
  { name: 'Control', items: [security, automations, developers] },
  {
    name: 'Apps',
    items: [
      { to: '/app/swap', label: 'Swap', icon: ArrowLeftRight },
      { to: '/app/earn', label: 'Earn', icon: TrendingUp },
      { to: '/app/rates', label: 'Dollar rate', icon: LineChart },
      { to: '/app/dapps', label: 'dApps', icon: LayoutGrid },
      { to: '/app/invite', label: 'Invite friends', icon: Gift },
    ],
  },
]

/** Phones: four tabs. Everything else is under Account. */
export const tabs: NavItem[] = [{ ...overview, label: 'Home' }, pay, activity]

export const allItems: NavItem[] = [...groups.flatMap((g) => g.items), settings]

export const isActive = (n: NavItem, pathname: string) => (n.end ? pathname === n.to : pathname.startsWith(n.to)) || !!n.match?.some((m) => pathname.startsWith(m))

/** The item a page belongs to: the most specific match wins (Security on /app/security/recovery, not Overview). */
export const current = (pathname: string) => {
  const exact = allItems.find((n) => pathname === n.to || (!n.end && pathname.startsWith(n.to + '/')))
  return exact ?? allItems.find((n) => isActive(n, pathname))
}
