/** Sending money as a link anyone can claim once: pick the asset, share the link, cancel it until it is claimed. */
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Gift, Link2, X } from 'lucide-react'
import { ShareButtons } from '../../components/ShareButtons'
import { reviewStellar } from '../../components/StellarReview'
import { useStellarState } from '../../components/StellarGate'
import { EvmLinkReview, useEvmHome } from '../../components/EvmLinkReview'
import { SuiSend, useSuiHome } from '../../components/SuiSend'
import { refreshChainBalances } from '../../components/ChainBalances'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { TokenLogo } from '../../components/TokenLogo'
import { Button, Field, Panel, cx } from '../../components/ui'
import { GiveawayMode } from './Giveaway'
import { claimStatus, claimUrl } from '../../lib/claim'
import { newSuiLink, suiClaimUrl } from '../../lib/suiLink'
import { evmClaimUrl, newEvmLink } from '../../lib/evmLink'
import { cancelEvmLink, evmLinks, newStellarSessionKey, signSuiTransfer, sui, type Asset, type EvmLinkItem, type EvmNetwork, type SuiLinkItem } from '../../lib/stellar'
import { getState, setState, useStore, type ClaimLink } from '../../lib/store'
import { fmtNgn, useWorth } from '../../lib/worth'

const DAYS = [1, 7, 30] as const
/** The contract allows 30 days; keep an hour of margin for clock drift. */
const endIn = (days: number) => Math.floor(Date.now() / 1000) + Math.min(days * 86_400, 30 * 86_400 - 3600)

/** Share text for WhatsApp and the share sheet. */
export const shareText = (what: string, url: string, note?: string | null) => `${note ? `${note}\n` : ''}${what} for you on Klyro. The first person to open this link gets it: ${url}`

const urlOf = (address: string, l: ClaimLink) => (l.chain === 'sui' ? suiClaimUrl(l.secret) : l.chain === 'evm' ? evmClaimUrl(l.secret) : claimUrl(address, l))
const networkOf = (l: ClaimLink) => (l.chain === 'sui' ? 'Sui' : l.chain === 'evm' ? (l.network ?? 'Base') : 'Stellar')

interface Coin {
  chain: 'stellar' | 'sui' | 'evm'
  network: string
  symbol: string
  evm?: EvmNetwork
  balance: string | undefined
}

/** Pay → Link: money for one person, or a giveaway for many. */
export function LinkMode() {
  const [many, setMany] = useState(() => new URLSearchParams(location.search).get('for') === 'many')
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Who the link is for" className="flex gap-1 rounded-full bg-raise p-1">
        {[false, true].map((m) => (
          <button key={String(m)} type="button" aria-pressed={many === m} onClick={() => setMany(m)} className={cx('flex-1 rounded-full px-3 py-2 text-sm font-medium', many === m ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
            {m ? 'Many people' : 'One person'}
          </button>
        ))}
      </div>
      {many ? <GiveawayMode /> : <OneLink />}
    </div>
  )
}

/** Put money in a link; the first person to open it gets it. */
function OneLink() {
  const { address, state, reload } = useStellarState()
  const { home, reload: reloadSui } = useSuiHome()
  const { home: evmHome, reload: reloadEvm } = useEvmHome()
  const links = useStore((s) => s.claimLinks)
  const [pick, setPick] = useState('Stellar-USDC')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [days, setDays] = useState<(typeof DAYS)[number]>(7)
  const [made, setMade] = useState<ClaimLink | null>(null)
  // A Sui link waiting for its passkey. Its secret is saved first, so it can't be lost once the money is in it.
  const [making, setMaking] = useState<ClaimLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [turn, setTurn] = useState(0)

  const coins: Coin[] = [
    { chain: 'stellar', network: 'Stellar', symbol: 'USDC', balance: state?.balances.USDC },
    { chain: 'stellar', network: 'Stellar', symbol: 'XLM', balance: state?.balances.XLM },
    ...(home?.canSend ? (['USDC', 'SUI'] as const).map((symbol) => ({ chain: 'sui' as const, network: 'Sui', symbol, balance: home.balances[symbol] ?? '0' })) : []),
    ...(evmHome?.canSend ? evmHome.networks.flatMap(({ net, balances }) => ['USDC', net.native].map((symbol) => ({ chain: 'evm' as const, network: net.name, symbol, balance: balances[symbol] ?? '0', evm: net }))) : []),
  ]
  const coin = coins.find((c) => `${c.network}-${c.symbol}` === pick) ?? coins[0]!
  const worth = useWorth({ [coin.symbol]: Number(amount) || 0 })
  const tooMuch = coin.balance !== undefined && Number(amount) > Number(coin.balance)

  const keep = (l: ClaimLink) => setState((s) => ({ ...s, claimLinks: [l, ...s.claimLinks.filter((x) => x.key !== l.key)].slice(0, 50) }))
  const finish = (l: ClaimLink) => {
    setMade(l)
    setMaking(null)
    setAmount('')
    setNote('')
    setTurn((t) => t + 1)
  }

  async function create() {
    const message = note.trim() || undefined
    if (coin.chain !== 'stellar') {
      setBusy(true)
      try {
        const k = await (coin.chain === 'sui' ? newSuiLink() : newEvmLink())
        const l: ClaimLink = { key: k.key, secret: k.secret, chain: coin.chain, network: coin.network, asset: coin.symbol, amount, note: message, createdAt: Date.now(), expiresAt: 0 }
        keep(l)
        setMaking(l)
      } finally {
        setBusy(false)
      }
      return
    }
    const k = newStellarSessionKey()
    const l: ClaimLink = { key: k.publicKey, secret: k.secret, asset: coin.symbol, amount, note: message, createdAt: Date.now(), expiresAt: endIn(days) }
    const r = await reviewStellar({ type: 'create_session', sessionKey: l.key, asset: coin.symbol as Asset, limit: amount, expiresAt: l.expiresAt, recipient: null, label: 'Claim link' })
    if (!r) return
    keep(l)
    finish(l)
    reload()
  }

  return (
    <div className="space-y-4">
      <Panel label="Send a link" aside={<Gift className="size-3.5 text-dim" />}>
        <AnimatePresence mode="wait">
          {made && address ? (
            <motion.div key="made" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="space-y-4 p-5">
              <div className="flex items-center gap-3">
                <TokenLogo symbol={made.asset} network={networkOf(made)} className="size-11" />
                <p className="font-display text-2xl font-semibold">
                  {made.amount} {made.asset} link ready
                </p>
              </div>
              <p className="text-sm text-dim">
                It works once: the first person to claim it gets the money, so share it only with the person it is for. {made.chain ? 'The money is in the link now. You can cancel and get it back until it is claimed.' : 'Until it is claimed, the money stays in your wallet and you can cancel the link.'}
              </p>
              <p className="break-all rounded-xl bg-raise px-3.5 py-3 font-mono text-xs text-dim">{urlOf(address, made)}</p>
              <ShareButtons url={urlOf(address, made)} text={shareText(`${made.amount} ${made.asset}`, urlOf(address, made), made.note)} />
              <Button variant="quiet" onClick={() => setMade(null)}>
                Make another link
              </Button>
            </motion.div>
          ) : making ? (
            <motion.div key="review" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="p-5">
              {making.chain === 'evm' && coin.evm ? (
                <EvmLinkReview
                  network={coin.evm}
                  link={making}
                  onCancel={() => setMaking(null)}
                  onSent={() => {
                    finish(making)
                    reloadEvm()
                  }}
                />
              ) : (
                <SuiSend
                  to=""
                  asset={making.asset as 'USDC' | 'SUI'}
                  amount={making.amount}
                  link={{ key: making.key, note: making.note }}
                  onCancel={() => setMaking(null)}
                  onSent={() => {
                    finish(making)
                    reloadSui()
                  }}
                />
              )}
            </motion.div>
          ) : (
            <motion.div key="form" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-4 p-5">
              <p className="text-sm text-dim">Put money in a link and send it on WhatsApp or anywhere. It can be claimed once, by the first person to open it, even without a Klyro wallet.</p>
              <div>
                <p className="micro mb-1.5" id="link-asset">
                  What they get
                </p>
                <div role="radiogroup" aria-labelledby="link-asset" className="grid grid-cols-2 gap-2">
                  {coins.map((c) => {
                    const id = `${c.network}-${c.symbol}`
                    const on = c === coin
                    return (
                      <button key={id} type="button" role="radio" aria-checked={on} onClick={() => setPick(id)} className={cx('flex min-w-0 items-center gap-2.5 rounded-2xl border p-3 text-left transition-colors', on ? 'border-fg bg-raise' : 'border-line hover:border-line-strong')}>
                        <TokenLogo symbol={c.symbol} network={c.network} className="size-9" />
                        <span className="min-w-0">
                          <span className="block text-sm font-medium">{c.symbol}</span>
                          <span className="block truncate text-xs text-dim tabular-nums">
                            {c.network}, {c.balance === undefined ? '…' : +Number(c.balance).toFixed(c.symbol === 'USDC' ? 2 : 4)}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="flex items-baseline gap-3">
                <input
                  data-amount
                  inputMode="decimal"
                  aria-label={`Amount in ${coin.symbol}`}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="0.00"
                  className="w-full min-w-0 bg-transparent font-display text-5xl font-semibold tracking-tight placeholder:text-faint focus:outline-none"
                />
                <span className="shrink-0 text-lg text-dim">{coin.symbol}</span>
              </div>
              {worth.ngn !== null && Number(amount) > 0 && <p className="text-xs text-dim">≈ {fmtNgn(worth.ngn)}</p>}
              <Field label="Message (optional)" placeholder="Happy birthday!" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
              {coin.chain === 'stellar' ? (
                <div>
                  <p className="micro mb-1.5">Expires after</p>
                  <div className="flex gap-1 rounded-full bg-raise p-1">
                    {DAYS.map((d) => (
                      <button key={d} type="button" onClick={() => setDays(d)} className={cx('flex-1 rounded-full px-3 py-1.5 text-sm', days === d ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
                        {d === 1 ? '1 day' : `${d} days`}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-dim">This link doesn't expire. Cancel it any time before it is claimed. They can claim into Klyro, or into {coin.chain === 'sui' ? 'Phantom, Slush, OKX or any other Sui wallet' : `MetaMask, Rabby, Phantom or any other wallet that has ${coin.network}`}.</p>
              )}
              <Button variant="primary" className="h-12 w-full text-base" disabled={busy || !(Number(amount) > 0) || tooMuch} onClick={create}>
                <Link2 className="size-4" /> Create link
              </Button>
              {tooMuch && <p className="text-xs text-warn">That is more than your balance.</p>}
            </motion.div>
          )}
        </AnimatePresence>
      </Panel>
      {address && <MyLinks key={turn} address={address} links={links} onSui={!!home?.enabled} onEvm={!!evmHome?.enabled} changed={() => (reload(), reloadSui(), reloadEvm())} />}
    </div>
  )
}

type State = 'open' | 'claimed' | 'expired' | 'cancelled' | 'unknown'
interface Mine {
  key: string
  asset: string
  amount: string
  note?: string | null
  at: number
  expiresAt?: number
  state?: State
  /** Only on the device that made it: Klyro never has the secret. */
  url?: string
  sui?: SuiLinkItem
  evm?: EvmLinkItem
}

const SAY: Record<State, string> = { open: 'Waiting to be claimed', claimed: 'Claimed', expired: 'Expired', cancelled: 'Cancelled', unknown: 'Status unknown' }

function MyLinks({ address, links, onSui, onEvm, changed }: { address: string; links: ClaimLink[]; onSui: boolean; onEvm: boolean; changed: () => void }) {
  const [status, setStatus] = useState<Record<string, State>>({})
  const [far, setFar] = useState<SuiLinkItem[]>([])
  const [evm, setEvm] = useState<EvmLinkItem[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  useEffect(() => {
    let live = true
    for (const l of links.filter((x) => !x.chain).slice(0, 20)) claimStatus(address, l.key).then((s) => live && setStatus((m) => ({ ...m, [l.key]: s.state })), () => live && setStatus((m) => ({ ...m, [l.key]: 'unknown' })))
    return () => {
      live = false
    }
  }, [address, links])
  useEffect(() => {
    let live = true
    if (onSui) sui.links(address).then((r) => live && setFar(r.items), () => {})
    return () => {
      live = false
    }
  }, [address, onSui])
  useEffect(() => {
    let live = true
    if (onEvm) evmLinks.mine(address).then((r) => live && setEvm(r.items), () => {})
    return () => {
      live = false
    }
  }, [address, onEvm])

  const items: Mine[] = [
    ...links.filter((l) => !l.chain).map((l) => ({ key: l.key, asset: l.asset, amount: l.amount, note: l.note, at: l.createdAt, expiresAt: l.expiresAt, state: l.cancelled ? ('cancelled' as const) : status[l.key], url: claimUrl(address, l) })),
    ...far.map((f) => {
      const local = links.find((l) => l.key === f.key)
      return { key: f.key, asset: f.asset, amount: f.amount, note: f.note, at: Date.parse(f.at), state: f.state, url: local && suiClaimUrl(local.secret), sui: f }
    }),
    ...evm.map((f) => {
      const local = links.find((l) => l.key === f.key)
      return { key: f.key, asset: f.symbol, amount: f.amount, note: f.note, at: Date.parse(f.at), state: f.state, url: local && evmClaimUrl(local.secret), evm: f }
    }),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 20)
  if (!items.length) return null

  const cancel = async (l: Mine) => {
    if (l.evm) {
      await cancelEvmLink(address, l.evm)
      setEvm((all) => all.map((x) => (x.key === l.key ? { ...x, state: 'cancelled' } : x)))
      refreshChainBalances()
    } else if (!l.sui) {
      if (!(await reviewStellar({ type: 'revoke_session', sessionKey: l.key }))) return false
      setState((st) => ({ ...st, claimLinks: st.claimLinks.map((x) => (x.key === l.key ? { ...x, cancelled: true } : x)) }))
    } else {
      const { account, stellarPasskey } = getState()
      const rec = account?.passkey ?? stellarPasskey
      if (!rec) throw new Error('This device has no fingerprint or face sign-in for Klyro.')
      const review = await sui.linkCancel(address, rec.publicKey, l.sui)
      const s = await signSuiTransfer(review)
      await sui.submit(review.id!, s.publicKey, s.assertion)
      setFar((all) => all.map((x) => (x.key === l.key ? { ...x, state: 'cancelled' } : x)))
      refreshChainBalances()
    }
    changed()
  }

  return (
    <Panel label="Your links">
      <ul className="divide-y divide-line">
        {items.map((l) => (
          <li key={l.key} className="px-5 py-3">
            <div className="flex items-center gap-3">
              <TokenLogo symbol={l.asset} network={l.sui ? 'Sui' : (l.evm?.networkName ?? 'Stellar')} className="size-9" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {l.amount} {l.asset}
                  {l.note ? <span className="font-normal text-dim">, {l.note}</span> : null}
                </span>
                <span className={cx('block text-xs', l.state === 'claimed' ? 'text-mint' : 'text-dim')}>
                  {l.state ? SAY[l.state] : 'Checking…'}
                  {l.state === 'open' && l.expiresAt ? `, expires ${new Date(l.expiresAt * 1000).toLocaleDateString()}` : ''}
                </span>
              </span>
              {l.state === 'open' && (
                <>
                  {l.url && (
                    <button type="button" onClick={() => setOpen(open === l.key ? null : l.key)} className="rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:border-line-strong">
                      Share
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setCancelling({ title: 'Cancel this link?', what: `${l.amount} ${l.asset}`, note: `Nobody can claim it after this${l.sui || l.evm ? `, and the money goes back to your ${l.evm?.networkName ?? 'Sui'} balance` : ''}. You approve it with your fingerprint or face.`, run: () => cancel(l) })}
                    className="grid size-8 place-items-center rounded-full text-faint hover:bg-raise hover:text-bad"
                    aria-label={`Cancel the ${l.amount} ${l.asset} link`}
                    title="Cancel link"
                  >
                    <X className="size-4" />
                  </button>
                </>
              )}
            </div>
            {l.state === 'open' && l.url && open === l.key && (
              <div className="mt-3">
                <ShareButtons url={l.url} text={shareText(`${l.amount} ${l.asset}`, l.url, l.note)} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </Panel>
  )
}
