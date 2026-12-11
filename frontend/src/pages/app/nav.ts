import { ArrowLeftRight, Banknote, Waypoints, BookUser, Code2, Gift, History, LayoutGrid, LineChart, Repeat, Settings, ShieldCheck, TrendingUp, type LucideIcon } from 'lucide-react'
import { HomeIcon, ReceiveIcon, SendIcon } from '../../components/NavIcons'

export type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; match?: string[]; soon?: boolean }

/**
 * One map of the app, shared by the desktop rail, the phone tabs and the command palette.
 * Money first, then what you manage (recipients, automations, security), then the extras.
 */
export const overview: NavItem = { to: '/app', end: true, label: 'Overview', icon: HomeIcon, match: ['/app/portfolio', '/app/networks', '/app/statement'] }
export const pay: NavItem = { to: '/app/pay', label: 'Pay', icon: SendIcon, match: ['/app/requests', '/app/split', '/app/send'] }
export const recipients: NavItem = { to: '/app/contacts', label: 'Recipients', icon: BookUser, match: ['/app/people'] }
/** Every way money comes in (bank, any wallet or network, a friend) is one page; the route is Klyro's job. */
export const addMoney: NavItem = { to: '/app/add', label: 'Add money', icon: ReceiveIcon, match: ['/app/receive', '/app/buy'] }
export const cashOut: NavItem = { to: '/app/cash-out', label: 'Cash out', icon: Banknote, match: ['/app/bills', '/app/stellar-bills'] }
/** Power tools: out of the menus (Pay and Add money route through them), still in search and by link. */
export const crossChain: NavItem = { to: '/app/cross-chain', label: 'Cross-chain', icon: Waypoints }
export const swap: NavItem = { to: '/app/swap', label: 'Swap', icon: ArrowLeftRight }
export const activity: NavItem = { to: '/app/history', label: 'Activity', icon: History }
export const security: NavItem = { to: '/app/security', label: 'Security', icon: ShieldCheck, match: ['/app/guardian'] }
export const automations: NavItem = { to: '/app/recurring', label: 'Automations', icon: Repeat }
export const developers: NavItem = { to: '/app/connect', label: 'Developers', icon: Code2, match: ['/app/dev'] }
export const settings: NavItem = { to: '/app/settings', label: 'Settings', icon: Settings, match: ['/app/delete-account'] }

export const groups: { name: string; items: NavItem[] }[] = [
  // What people do every day, most used first.
  { name: 'Money', items: [overview, activity, pay, addMoney, cashOut] },
  // Who you pay, what runs by itself, and the rules that protect it all.
  { name: 'Manage', items: [recipients, automations, security] },
  {
    name: 'Explore',
    items: [
      { to: '/app/earn', label: 'Earn', icon: TrendingUp },
      { to: '/app/rates', label: 'Dollar rate', icon: LineChart },
      { to: '/app/dapps', label: 'dApps', icon: LayoutGrid },
      developers,
      { to: '/app/invite', label: 'Invite friends', icon: Gift },
    ],
  },
]

/** Phones: Home, Pay, Activity, then Menu, which opens everything else. */
export const tabs: NavItem[] = [{ ...overview, label: 'Home' }, pay, activity]

export const allItems: NavItem[] = [...groups.flatMap((g) => g.items), settings, crossChain, swap]

export const isActive = (n: NavItem, pathname: string) => (n.end ? pathname === n.to : pathname.startsWith(n.to)) || !!n.match?.some((m) => pathname.startsWith(m))

/** The item a page belongs to: the most specific match wins (Security on /app/security/recovery, not Overview). */
export const current = (pathname: string) => {
  const exact = allItems.find((n) => pathname === n.to || (!n.end && pathname.startsWith(n.to + '/')))
  return exact ?? allItems.find((n) => isActive(n, pathname))
}
