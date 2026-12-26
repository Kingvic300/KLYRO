/**
 * What the person who gets a claim link sees (/claim#…): who sent it, how much, and one button. It works once; after that it says so.
 * A giveaway (/claim?g=…) uses the same page: one share for each Klyro wallet, until they run out.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AlertTriangle, ArrowRight, Check, Clock, ExternalLink, PackageOpen, ReceiptText, Undo2 } from 'lucide-react'
import { Mark } from '../components/Logo'
import { Button, Field, cx } from '../components/ui'
import { NetworkLogo, TokenLogo } from '../components/TokenLogo'
import { SuccessScreen } from '../components/SuccessScreen'
import { Spin } from '../components/Spin'
import { claim, claimStatus, readClaimFragment } from '../lib/claim'
import { claimSui, linkAddress, readSuiFragment, slushUrl } from '../lib/suiLink'
import { evmWallet, ensureSignedIn, type EvmLinkInfo, isStellarAddress, looksLikeUsername, mySuiAddress, sessionPublicKey, short, stellar, StellarError, sui, usernames } from '../lib/stellar'
import { claimEvm, evmLinkOf, readEvmFragment } from '../lib/evmLink'
import { connectError, findEvmWallets, findSuiWallets, type SolWallet } from '../lib/solanaProviders'
import { useStore } from '../lib/store'
import { fmtNgn, useWorth } from '../lib/worth'

export const PENDING_CLAIM = 'klyro.pendingClaim'
/** Links claimed on this device, so opening one again says "you got this", not "someone took it". */
const CLAIMED = 'klyro.claimed'
const claimedHere = (): Record<string, Got> => {
  try {
    return JSON.parse(localStorage.getItem(CLAIMED) ?? '{}') as Record<string, Got>
  } catch {
    return {}
  }
}

interface Money {
  amount: string
  asset: string
}
interface Got extends Money {
  /** Stellar: the receipt. Other networks: where to see it. */
  hash?: string
  network?: string
  explorer?: string
}
type OpenLink = { state: 'open'; from: string | null; note: string | null; expiresAt?: number; /** A giveaway: how many shares there were, and are. */ shares?: number; left?: number } & Money
type Seen = OpenLink | { state: 'claimed' | 'expired' | 'cancelled' }

export default function Claim() {
  const [link] = useState(() => {
    const g = new URLSearchParams(location.search).get('g')
    if (g && /^[\w-]{8,40}$/.test(g)) return { network: 'Stellar' as const, giveaway: g, id: `g:${g}` }
    const s = readSuiFragment(location.hash)
    if (s) return { network: 'Sui' as const, secret: s, id: s.slice(0, 12) }
    const e = readEvmFragment(location.hash)
    // Which network it is on comes with the link's details.
    if (e) return { network: 'EVM' as const, secret: e, id: `e:${e.slice(0, 12)}` }
    const f = readClaimFragment(location.hash)
    return f ? { network: 'Stellar' as const, ...f, id: sessionPublicKey(f.secret) } : null
  })
  const mine = useStore((s) => s.stellar?.address ?? null)
  const hasWallet = useStore((s) => !!s.account)
  const nav = useNavigate()
  const [seen, setSeen] = useState<Seen | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [got, setGot] = useState<Got | null>(null)
  const [celebrate, setCelebrate] = useState(false)

  const [evm, setEvm] = useState<EvmLinkInfo | null>(null)
  const network = link?.network === 'EVM' ? (got?.network ?? evm?.networkName ?? '') : (link?.network ?? '')

  const look = async () => {
    if (!link) return
    if ('giveaway' in link) {
      const { state, ...s } = await stellar.giveaway(link.giveaway!)
      setSeen(state === 'open' ? { state, ...s } : { state })
    } else if (link.network === 'Stellar') {
      const s = await claimStatus(link.sender, sessionPublicKey(link.secret))
      setSeen(s.state === 'open' ? { ...s, from: short(link.sender), note: link.note } : { state: s.state })
    } else if (link.network === 'EVM') {
      const s = await evmLinkOf(link.secret)
      setEvm(s)
      if (s.state !== 'unknown') setSeen(s.state === 'open' ? { state: 'open', amount: s.amount, asset: s.symbol, from: s.from, note: s.note } : { state: s.state })
    } else {
      const s = await sui.link(await linkAddress(link.secret))
      setSeen(s.state === 'open' ? { state: 'open', amount: s.amount, asset: s.asset, from: s.from, note: s.note } : { state: s.state })
    }
  }
  useEffect(() => {
    if (!link) return
    // The link is in the address bar; the pending copy is only for after making a wallet.
    localStorage.removeItem(PENDING_CLAIM)
    const before = claimedHere()[link.id]
    if (before) return setGot(before)
    look().catch((e: Error) => setError(e.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** `dest` null: this device's own Klyro wallet. */
  async function take(dest: string | null) {
    if (!link || seen?.state !== 'open') return
    setError('')
    setBusy(true)
    try {
      let g: Got
      if ('giveaway' in link) {
        await ensureSignedIn()
        const r = await stellar.claimGiveaway(mine!, link.giveaway!)
        g = { amount: r.amount, asset: r.asset, hash: r.hash ?? undefined }
      } else if (link.network === 'EVM') {
        let to = dest?.trim() ?? ''
        if (dest === null) {
          await ensureSignedIn()
          to = (await evmWallet.home(mine!)).address
        }
        if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error(`Enter a ${network} address: 0x and 40 characters.`)
        const r = await claimEvm(link.secret, evm!, to)
        g = { amount: seen.amount, asset: seen.asset, explorer: r.explorer, network }
      } else if (link.network === 'Sui') {
        const to = dest?.trim() ?? (await mySuiAddress())
        if (!to) throw new Error('This device can’t receive on Sui. Enter a Sui address instead.')
        if (!/^0x[0-9a-fA-F]{64}$/.test(to)) throw new Error('Enter a Sui address: 0x and 64 characters.')
        const r = await claimSui(link.secret, to)
        g = { amount: seen.amount, asset: seen.asset, explorer: r.explorer }
      } else {
        let to = dest?.trim() ?? mine ?? ''
        if (!isStellarAddress(to)) {
          if (!looksLikeUsername(to)) throw new Error('Enter a Stellar address (G…, M… or C…) or a Klyro ID (name@klyro).')
          to = (await usernames.resolve(to)).address
        }
        const r = await claim(link.sender, link.secret, to)
        g = { amount: r.amount, asset: r.asset, hash: r.hash }
      }
      localStorage.setItem(CLAIMED, JSON.stringify({ ...claimedHere(), [link.id]: g }))
      setGot(g)
      setCelebrate(true)
    } catch (e) {
      // Someone was faster, or the sender cancelled while this page was open: show that, not an error.
      if (e instanceof StellarError && (e.code === 'claimed' || e.code === 'cancelled' || e.code === 'expired')) return setSeen({ state: e.code })
      setError((e as Error).message)
      look().catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  const giveaway = !!link && 'giveaway' in link
  const makeWallet = () => {
    localStorage.setItem(PENDING_CLAIM, location.search + location.hash)
    nav('/app')
  }

  return (
    <main className="flex min-h-dvh flex-col items-center bg-ink px-5 py-6">
      <Link to="/" className="inline-flex items-center gap-2" aria-label="Klyro home">
        <Mark className="size-7" blink={false} />
        <span className="font-display font-semibold">Klyro</span>
      </Link>
      <div className="my-auto w-full max-w-sm py-8">
        {!link ? (
          <Ended icon={<AlertTriangle />} title="This link is incomplete" body="Part of it was cut off. Ask the sender to share it again." />
        ) : got ? (
          <>
            {celebrate && <SuccessScreen verb="It's yours" big={`${got.amount} ${got.asset}`} sub={`on ${network}`} receiptHash={got.hash} check={got.explorer ? { network, url: got.explorer } : undefined} onDone={() => setCelebrate(false)} />}
            <Ended
              good
              icon={<Check />}
              title="You claimed this"
              body={`${got.amount} ${got.asset} is in the wallet you chose. This link is used up.`}
            >
              {hasWallet && (
                <Link to="/app" className="block">
                  <Button variant="primary" className="h-12 w-full text-base">
                    Open my wallet
                  </Button>
                </Link>
              )}
              {got.hash && (
                <Link to={`/receipt/${got.hash}`} className="block">
                  <Button className="w-full">
                    <ReceiptText className="size-4" /> Receipt
                  </Button>
                </Link>
              )}
              {got.explorer && (
                <a href={got.explorer} target="_blank" rel="noreferrer" className="block">
                  <Button className="w-full">
                    <NetworkLogo network={network} className="size-4" /> View on {network}
                  </Button>
                </a>
              )}
            </Ended>
          </>
        ) : !seen ? (
          error ? (
            <Ended icon={<AlertTriangle />} title="We can't open this link" body={error}>
              <Button className="w-full" onClick={() => (setError(''), look().catch((e: Error) => setError(e.message)))}>
                Try again
              </Button>
              {link.network === 'Sui' && 'secret' in link && <InSlush secret={link.secret} />}
            </Ended>
          ) : (
            <Spin className="mx-auto size-6 text-dim" />
          )
        ) : seen.state === 'claimed' ? (
          <Ended icon={<PackageOpen />} title={giveaway ? 'All taken' : 'Already taken'} body={giveaway ? 'Every share of this giveaway is gone. The first people to open it got them.' : 'Someone claimed this money before you. Each link works only once, so there is nothing left in it.'}>
            <SendOne hasWallet={hasWallet} />
          </Ended>
        ) : seen.state === 'expired' ? (
          <Ended icon={<Clock />} title="This link has expired" body="Nobody claimed it in time, so the money stayed with the sender. Ask them for a new one." />
        ) : seen.state === 'cancelled' ? (
          <Ended icon={<Undo2 />} title="The sender cancelled this link" body="The money went back to them. Ask them if you were expecting it." />
        ) : seen.state !== 'open' ? null : (
          <Open seen={seen} network={network} evm={link.network === 'EVM'} busy={busy} error={error} mine={!!mine} hasWallet={hasWallet} onTake={take} onMakeWallet={makeWallet} slush={link.network === 'Sui' ? link.secret : undefined} />
        )}
      </div>
    </main>
  )
}

/** The gift itself: a ticket with who it is from and what is in it, then how to take it. */
function Open({ seen, network, evm, busy, error, mine, hasWallet, onTake, onMakeWallet, slush }: { seen: OpenLink; network: string; /** Base, Monad and the like. */ evm: boolean; busy: boolean; error: string; mine: boolean; hasWallet: boolean; onTake: (to: string | null) => void; onMakeWallet: () => void; slush?: string }) {
  const [other, setOther] = useState(false)
  const [to, setTo] = useState('')
  // Wallets in this browser (an extension, or a wallet app's own browser): claiming into one takes a tap, no copying.
  const [wallets, setWallets] = useState<SolWallet[]>([])
  const [asking, setAsking] = useState('')
  const [refused, setRefused] = useState('')
  useEffect(() => {
    if (evm || network === 'Sui') (evm ? findEvmWallets() : findSuiWallets()).then(setWallets, () => {})
  }, [network, evm])
  const into = async (w: SolWallet) => {
    setRefused('')
    setAsking(w.id)
    try {
      onTake(await w.connect())
    } catch (e) {
      setRefused(connectError(e))
    } finally {
      setAsking('')
    }
  }
  const worth = useWorth({ [seen.asset]: Number(seen.amount) })
  const size = seen.amount.length > 9 ? 'text-4xl' : 'text-6xl'
  return (
    <div className="space-y-5">
      <section aria-label="Your money" className="relative overflow-hidden rounded-[28px] border border-line bg-panel text-center">
        <div className="bg-acid px-6 pt-7 pb-12 text-on-acid">
          <h1 className="font-display text-2xl leading-tight font-semibold">{seen.from ? `${seen.from} ${seen.shares ? 'is giving out money' : 'sent you money'}` : seen.shares ? 'Someone is giving out money' : 'Someone sent you money'}</h1>
          {seen.note && <p className="mx-auto mt-2 max-w-64 text-base break-words">“{seen.note}”</p>}
        </div>
        <div className="-mt-9 flex justify-center">
          <span className="rounded-full bg-panel p-1.5">
            <TokenLogo symbol={seen.asset} network={network} className="size-15" />
          </span>
        </div>
        <div className="px-6 pt-3 pb-6">
          <p className={cx('font-display font-semibold tracking-tight tabular-nums', size)}>{seen.amount}</p>
          <p className="mt-1 text-sm text-dim">
            {seen.asset} on {network}
            {worth.ngn !== null && worth.ngn > 0 ? `, about ${fmtNgn(worth.ngn)}` : ''}
          </p>
        </div>
        {/* The tear line of a ticket: it is used once. */}
        <div aria-hidden className="relative border-t border-dashed border-line-strong">
          <span className="absolute -top-3 -left-3 size-6 rounded-full border border-line bg-ink" />
          <span className="absolute -top-3 -right-3 size-6 rounded-full border border-line bg-ink" />
        </div>
        <p className="px-6 py-4 text-xs text-dim">
          {seen.shares ? `${seen.left} of ${seen.shares} shares left. One for each Klyro wallet.` : 'Works once. The first person to claim gets it.'}{seen.expiresAt ? ` Expires ${new Date(seen.expiresAt * 1000).toLocaleDateString()}.` : ''}
        </p>
      </section>

      {hasWallet && !mine ? (
        <p className="flex items-center justify-center gap-2 text-sm text-dim">
          <Spin className="size-4" /> Setting up your wallet…
        </p>
      ) : other ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            onTake(to)
          }}
        >
          {wallets.length > 0 && (
            <div className="space-y-2">
              <p className="micro">In this browser</p>
              {wallets.map((w) => (
                <button key={w.id} type="button" disabled={busy || !!asking} onClick={() => into(w)} className="flex w-full items-center gap-3 rounded-2xl border border-line p-3 text-left text-sm font-medium hover:border-line-strong disabled:opacity-60">
                  {w.icon ? <img src={w.icon} alt="" className="size-8 rounded-lg" /> : <NetworkLogo network={network} className="size-8" />}
                  <span className="min-w-0 flex-1 truncate">Claim to {w.name}</span>
                  {asking === w.id ? <Spin className="size-4" /> : <ArrowRight className="size-4 text-dim" />}
                </button>
              ))}
              {refused && (
                <p role="alert" className="text-xs text-bad">
                  {refused}
                </p>
              )}
              <p className="micro pt-2">Or paste an address</p>
            </div>
          )}
          <Field label={evm || network === 'Sui' ? `Your ${network} address` : 'Stellar address or Klyro ID'} placeholder={evm || network === 'Sui' ? '0x…' : 'G… or tolu@klyro'} value={to} onChange={(e) => setTo(e.target.value)} />
          <p className="text-xs text-dim">
            {evm ? `Copy your address from MetaMask, Rabby, Phantom, Trust Wallet or any wallet that has ${network}. Don’t use an exchange’s deposit address unless it accepts ${seen.asset} on ${network}.` : network === 'Sui' ? 'Copy your Sui address from Phantom, Slush, OKX Wallet, Trust Wallet, Backpack or any wallet that has Sui. Don’t use an Ethereum address: they look alike but are shorter.' : `Copy your Stellar address from LOBSTR, Freighter or any wallet that has Stellar.${seen.asset === 'USDC' ? ' It must be able to hold USDC.' : ''}`}
          </p>
          <Button type="submit" variant="primary" className="h-12 w-full text-base" disabled={busy || !to.trim()}>
            {busy && <Spin className="size-4" />} Claim to this address
          </Button>
          <Button type="button" variant="quiet" className="w-full" disabled={busy} onClick={() => setOther(false)}>
            Back
          </Button>
          {slush && <InSlush secret={slush} />}
        </form>
      ) : (
        <div className="space-y-2.5">
          <Button variant="primary" className="h-14 w-full text-lg" disabled={busy} onClick={() => (mine ? onTake(null) : onMakeWallet())}>
            {busy && <Spin className="size-4" />} {busy ? 'Claiming…' : mine ? `Claim ${seen.amount} ${seen.asset}` : 'Claim with a free Klyro wallet'}
          </Button>
          {!mine && <p className="text-center text-xs text-dim">Takes about a minute, with your face or fingerprint.</p>}
          {!seen.shares && (
            <Button variant="quiet" className="w-full" disabled={busy} onClick={() => setOther(true)}>
              {mine ? 'Send it to another address' : 'I have a wallet already'}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-3 text-left text-sm text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}
        </p>
      )}
    </div>
  )
}

function InSlush({ secret }: { secret: string }) {
  return (
    <a href={slushUrl(secret)} rel="noreferrer" className="flex items-center justify-center gap-1.5 py-2 text-sm text-dim underline-offset-4 hover:text-fg hover:underline">
      <NetworkLogo network="Sui" className="size-4" /> Open in Slush instead <ExternalLink className="size-3.5" />
    </a>
  )
}

function SendOne({ hasWallet }: { hasWallet: boolean }) {
  return (
    <Link to={hasWallet ? '/app/pay?mode=link' : '/'} className="block">
      <Button className="w-full">
        {hasWallet ? 'Send someone a link' : 'See what Klyro does'} <ArrowRight className="size-4" />
      </Button>
    </Link>
  )
}

/** A link with nothing to claim: what happened, in one glance. */
function Ended({ icon, title, body, good, children }: { icon: ReactNode; title: string; body: string; good?: boolean; children?: ReactNode }) {
  return (
    <section role="status" className="rounded-[28px] border border-line bg-panel px-6 py-8 text-center">
      <span className={cx('mx-auto grid size-16 place-items-center rounded-full [&>svg]:size-7', good ? 'bg-mint text-white' : 'bg-raise text-dim')}>{icon}</span>
      <h1 className="mt-5 font-display text-2xl font-semibold">{title}</h1>
      <p className="mx-auto mt-2 max-w-72 text-sm text-dim">{body}</p>
      {children && <div className="mt-6 space-y-2.5">{children}</div>}
    </section>
  )
}
