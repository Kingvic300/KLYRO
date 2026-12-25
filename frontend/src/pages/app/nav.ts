/** Every navigation entry of the wallet, used by the sidebar, the phone tabs and the command palette. */
import { Activity, AtSign, ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, ChartPie, Receipt, BookUser, Code2, CreditCard, Coins, Gift, History, LineChart, Repeat, Settings, ShieldCheck, type LucideIcon } from 'lucide-react'
import { HomeIcon, ReceiveIcon, SendIcon } from '../../components/NavIcons'

export type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; match?: string[]; soon?: boolean }

/**
 * One map of the app, shared by the desktop rail, the phone tabs and the command palette.
 * Money first, then what you manage (recipients, automations, security), then the extras.
 */
export const overview: NavItem = { to: '/app', end: true, label: 'Home', icon: HomeIcon, match: ['/app/portfolio', '/app/networks', '/app/gno', '/app/statement', '/app/spending'] }
export const pay: NavItem = { to: '/app/pay', label: 'Send', icon: SendIcon, match: ['/app/requests', '/app/split', '/app/send'] }
export const recipients: NavItem = { to: '/app/contacts', label: 'Recipients', icon: BookUser, match: ['/app/people'] }
/** Every way money comes in (bank, any wallet or network, a friend) is one page; the route is Klyro's job. */
export const receive: NavItem = { to: '/app/receive', label: 'Receive', icon: ReceiveIcon, match: ['/app/add'] }
/** Naira in: buy any token with naira. Cash out and Bills are their own entries, not tabs hidden behind Buy. */
export const buy: NavItem = { to: '/app/buy', label: 'Buy', icon: ArrowDownToLine }
/** Naira out: dollars to a Nigerian bank account. */
export const cashOut: NavItem = { to: '/app/cash-out', label: 'Cash out', icon: ArrowUpFromLine }
/** Airtime, data, electricity and TV. */
export const bills: NavItem = { to: '/app/bills', label: 'Bills', icon: Receipt, match: ['/app/stellar-bills'] }
/** Not live: it needs a card partner first. */
export const card: NavItem = { to: '/app/card', label: 'Dollar card', icon: CreditCard, soon: true }
/** Swap between the tokens in your wallet (Stellar and Starknet). */
export const swap: NavItem = { to: '/app/swap', label: 'Swap', icon: ArrowLeftRight }
export const activity: NavItem = { to: '/app/history', label: 'History', icon: History }
export const security: NavItem = { to: '/app/security', label: 'Security', icon: ShieldCheck, match: ['/app/guardian'] }
/** The name people pay you by, and the networks it takes. */
export const klyroId: NavItem = { to: '/app/id', label: 'Klyro ID', icon: AtSign }
/** Each payment shared out as its owner set: keep, people, bank. */
export const payday: NavItem = { to: '/app/payday', label: 'Payday', icon: ChartPie }
export const automations: NavItem = { to: '/app/recurring', label: 'Automations', icon: Repeat }
export const developers: NavItem = { to: '/app/connect', label: 'Developers', icon: Code2, match: ['/app/dev'] }
export const settings: NavItem = { to: '/app/settings', label: 'Settings', icon: Settings, match: ['/app/delete-account'] }

export const groups: { name: string; items: NavItem[] }[] = [
  // What people do every day, most used first.
  { name: 'Money', items: [overview, payday, activity, pay, receive, buy, cashOut, bills, swap, card] },
  // Who you pay, what runs by itself, and the rules that protect it all.
  { name: 'Manage', items: [klyroId, recipients, automations, security] },
  {
    name: 'Explore',
    items: [
      { to: '/app/market', label: 'Market', icon: LineChart },
      { to: '/app/coingecko', label: 'CoinGecko data', icon: Activity },
      { to: '/app/solana', label: 'Solana tokens', icon: Coins },
      { to: '/app/rates', label: 'Dollar rate', icon: LineChart },
      developers,
      { to: '/app/invite', label: 'Invite friends', icon: Gift },
    ],
  },
]

/** Phones: Home, Send, Activity, then Menu, which opens everything else. */
export const tabs: NavItem[] = [overview, pay, activity]

export const allItems: NavItem[] = [...groups.flatMap((g) => g.items), settings]

export const isActive = (n: NavItem, pathname: string) => (n.end ? pathname === n.to : pathname.startsWith(n.to)) || !!n.match?.some((m) => pathname.startsWith(m))

/** The item a page belongs to: the most specific match wins (Security on /app/security/recovery, not Overview). */
export const current = (pathname: string) => {
  const exact = allItems.find((n) => pathname === n.to || (!n.end && pathname.startsWith(n.to + '/')))
  return exact ?? allItems.find((n) => isActive(n, pathname))
}
