/**
 * What each chain can do, from the server's chain profiles (GET /v1/chains), and how to say it.
 * Screens use these instead of hard-coding per-chain claims, so the app never promises a protection a
 * chain does not have. Rule of wording (docs/MULTICHAIN_PLAN.md §3.1, §6):
 *   onchain  "the account enforces it": holds wherever you sign
 *   relayer  "Klyro checks it when you use Klyro": signing elsewhere skips it
 *   none     not available on that chain
 */
import { useEffect, useState } from 'react'
import { chainProfiles, type AccountStatus, type Capability, type ChainAccount, type ChainProfile } from './stellar'

/** The protections a person cares about, in the order they are shown. */
export const PROTECTIONS: Capability[] = ['limits', 'lock', 'allowlist', 'recovery', 'multi_device', 'sessions']

export const CAPABILITY_LABEL: Record<Capability, string> = {
  derive: 'Address known in advance',
  deploy: 'Account deployment',
  send: 'Sending',
  simulate: 'Checked before signing',
  sponsor: 'No gas token needed',
  tokens: 'Tokens',
  multi_device: 'More than one device',
  recovery: 'Guardian recovery',
  limits: 'Spending limits',
  allowlist: 'Approved recipients',
  lock: 'Emergency lock',
  sessions: 'Wallet PIN and automations',
  batch: 'Several actions at once',
  joint_sign: 'One confirmation across chains',
}

/** Groups a profile's protections by where they hold. */
export function protections(p: Pick<ChainProfile, 'capabilities'>) {
  const out = {
    onchain: [] as Capability[],
    relayer: [] as Capability[],
    none: [] as Capability[],
  }
  for (const c of PROTECTIONS) out[p.capabilities[c] ?? 'none'].push(c)
  return out
}

export const canSend = (p: ChainProfile | undefined) => !!p && p.enabled && p.capabilities.send !== undefined && p.capabilities.send !== 'none'

export const CONTROLLER_LABEL: Record<ChainProfile['controller'], string> = {
  native_passkey: 'Your fingerprint or face is the account key',
  programmable_passkey: 'Smart account that checks your fingerprint or face',
  passkey_assisted: 'Passkey-assisted',
  watch_only: 'Watch only',
}

/** A chain account's lifecycle in words, with the dot tone to show it. */
export function statusOf(a: Pick<ChainAccount, 'status' | 'available' | 'lastError'>, p?: ChainProfile): { label: string; detail: string; tone: 'acid' | 'warn' | 'bad' | 'dim' } {
  if (p && !p.enabled)
    return {
      label: 'Paused by Klyro',
      detail: p.pausedReason ? `Sending is paused: ${p.pausedReason}. Your funds stay there.` : 'Sending is paused for now. Your funds stay there.',
      tone: 'warn',
    }
  if (!a.available)
    return {
      label: 'Not running here',
      detail: 'This Klyro server does not run this network now. The address is still yours.',
      tone: 'dim',
    }
  const by: Record<AccountStatus, { label: string; detail: string; tone: 'acid' | 'warn' | 'bad' | 'dim' }> = {
    derived: {
      label: 'Address ready',
      detail: 'You can receive here. The account is created on-chain with its first transaction.',
      tone: 'dim',
    },
    registered: {
      label: 'Ready to receive',
      detail: 'Set up by Klyro. It goes on-chain with its first transaction.',
      tone: 'dim',
    },
    active: { label: 'Active', detail: 'Live on-chain.', tone: 'acid' },
    suspended: {
      label: 'Suspended',
      detail: 'Klyro suspended this account. Contact support.',
      tone: 'bad',
    },
    unavailable: {
      label: 'Unavailable',
      detail: a.lastError ?? 'Klyro could not set this account up. It retries on its own.',
      tone: 'bad',
    },
  }
  return by[a.status]
}

let cache: { at: number; p: Promise<ChainProfile[]> } | null = null
/** The profiles, fetched once a minute at most and shared by every screen. Null while loading or when the server is unreachable. */
export function useChainProfiles(): ChainProfile[] | null {
  const [list, setList] = useState<ChainProfile[] | null>(null)
  useEffect(() => {
    if (!cache || Date.now() - cache.at > 60_000) cache = { at: Date.now(), p: chainProfiles.list().then((r) => r.chains) }
    let live = true
    cache.p.then(
      (l) => live && setList(l),
      () => {
        cache = null
      },
    )
    return () => {
      live = false
    }
  }, [])
  return list
}

export const profileOf = (list: ChainProfile[] | null, chain: string, network?: string) => list?.find((p) => p.chain === chain && (network === undefined || p.network === network))
