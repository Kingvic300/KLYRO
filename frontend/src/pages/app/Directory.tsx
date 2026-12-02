/**
 * Earn and dApps: curated directories of apps on each chain, with the chain always named. Klyro
 * lists and links out; no money moves through Klyro here. Stellar is live; other chains come later.
 */
import { useState } from 'react'
import { ArrowUpRight, Info } from 'lucide-react'
import { PageHead, Panel, cx } from '../../components/ui'

type Chain = 'stellar' | 'solana' | 'ethereum' | 'base'
const CHAINS: { id: Chain; name: string; live: boolean }[] = [
  { id: 'stellar', name: 'Stellar', live: true },
  { id: 'solana', name: 'Solana', live: false },
  { id: 'ethereum', name: 'Ethereum', live: false },
  { id: 'base', name: 'Base', live: false },
]

interface Entry {
  name: string
  url: string
  kind: string
  what: string
  /** For Earn: where the yield comes from, and the main risk, in plain words. */
  risk?: string
}

const EARN: Record<Chain, Entry[]> = {
  stellar: [
    { name: 'Blend', url: 'https://mainnet.blend.capital', kind: 'Lending', what: 'Lend USDC or XLM to borrowers and earn interest. Withdraw when the pool has cash available.', risk: 'Interest comes from borrowers. Risks: smart-contract bugs and bad debt in the pool.' },
    { name: 'Aquarius', url: 'https://aqua.network', kind: 'Liquidity', what: 'Provide liquidity to Stellar trading pools and earn trading fees plus AQUA rewards.', risk: 'Fees and rewards vary. Risks: impermanent loss when prices move, and AQUA price swings.' },
    { name: 'Soroswap', url: 'https://app.soroswap.finance', kind: 'Liquidity', what: 'Add liquidity to Soroswap pools and earn a share of every swap through them.', risk: 'Earnings follow trading volume. Risk: impermanent loss when prices move.' },
    { name: 'Phoenix', url: 'https://app.phoenix-hub.io', kind: 'Liquidity', what: 'Provide liquidity on the Phoenix exchange and earn trading fees.', risk: 'Earnings follow trading volume. Risk: impermanent loss when prices move.' },
  ],
  solana: [],
  ethereum: [],
  base: [],
}

const DAPPS: Record<Chain, Entry[]> = {
  stellar: [
    { name: 'Soroswap', url: 'https://app.soroswap.finance', kind: 'Exchange', what: 'Swap Stellar tokens at the best price across pools. Klyro uses Soroswap for its own XLM-USDC swaps.' },
    { name: 'Aquarius', url: 'https://aqua.network', kind: 'Exchange', what: 'Trade and provide liquidity on Stellar, with AQUA rewards.' },
    { name: 'Phoenix', url: 'https://app.phoenix-hub.io', kind: 'Exchange', what: 'A Soroban exchange for swapping and liquidity.' },
    { name: 'Blend', url: 'https://mainnet.blend.capital', kind: 'Lending', what: 'Borrow and lend on Stellar.' },
    { name: 'Allbridge Core', url: 'https://core.allbridge.io', kind: 'Bridge', what: 'Move stablecoins between Stellar and other chains.' },
    { name: 'StellarExpert', url: 'https://stellar.expert', kind: 'Explorer', what: 'Look up any Stellar account, transaction or token.' },
  ],
  solana: [],
  ethereum: [],
  base: [],
}

function Directory({ entries, note }: { entries: Record<Chain, Entry[]>; note: string }) {
  const [chain, setChain] = useState<Chain>('stellar')
  const c = CHAINS.find((x) => x.id === chain)!
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Chain">
        {CHAINS.map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={chain === x.id}
            onClick={() => setChain(x.id)}
            className={cx('inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm', chain === x.id ? 'border-fg bg-panel font-medium text-fg' : 'border-line text-dim hover:border-line-strong')}
          >
            {x.name}
            {!x.live && <span className="rounded-full bg-raise px-1.5 py-px text-[10px] text-faint">Soon</span>}
          </button>
        ))}
      </div>
      {!c.live ? (
        <Panel>
          <p className="p-6 text-sm text-dim">{c.name} is coming soon to Klyro. Everything here runs on Stellar today.</p>
        </Panel>
      ) : (
        <>
          <p className="flex gap-2 rounded-2xl border border-line bg-panel px-4 py-3 text-sm text-dim">
            <Info className="mt-0.5 size-4 shrink-0" />
            <span>{note}</span>
          </p>
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {entries[chain].map((e) => (
              <a key={e.name} href={e.url} target="_blank" rel="noreferrer noopener" className="group card flex flex-col gap-3 p-5 transition-colors hover:border-line-strong">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-display text-lg font-semibold">{e.name}</p>
                    <p className="text-xs text-dim">
                      {e.kind} · {c.name}
                    </p>
                  </div>
                  <ArrowUpRight className="size-4 text-dim transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                </div>
                <p className="text-sm">{e.what}</p>
                {e.risk && <p className="mt-auto rounded-xl bg-raise px-3 py-2 text-xs text-dim">{e.risk}</p>}
              </a>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

const CONNECT_NOTE =
  'These are other teams’ apps on their own sites, not part of Klyro. Most connect a regular Stellar wallet (Freighter, Lobstr…) rather than a Klyro smart wallet: to use your Klyro funds there, send them to that wallet first. Check the address before you send.'

export function Earn() {
  return (
    <>
      <PageHead title="Earn">Ways to earn on your crypto, by chain. Klyro lists them; you deposit on the app's own site.</PageHead>
      <Directory entries={EARN} note={`${CONNECT_NOTE} Earnings are never guaranteed: read each app's risks before you deposit.`} />
    </>
  )
}

export function DApps() {
  return (
    <>
      <PageHead title="dApps">Apps on each chain you can use alongside Klyro.</PageHead>
      <Directory entries={DAPPS} note={CONNECT_NOTE} />
    </>
  )
}
