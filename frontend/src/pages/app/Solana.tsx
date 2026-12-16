import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { motion } from 'motion/react'
import { ChevronDown, Coins, TrendingDown, TrendingUp, TriangleAlert, Wallet } from 'lucide-react'
import { Link } from 'react-router-dom'
import { LineChart } from '../../components/Charts'
import { Logo } from '../../components/Logo'
import { Button, Empty, Field, PageHead, Panel, SkeletonLines, cx } from '../../components/ui'
import { addMySolana } from '../../lib/solanaWallet'
import { useStore } from '../../lib/store'
import { market, short, type SellCheck, type SolanaPortfolio, type SolanaToken } from '../../lib/stellar'
import { fmtNgn, useNgnRate } from '../../lib/worth'
import { CoinGeckoNote } from '../../components/CoinGeckoNote'

const KEY = 'klyro.solana.address'
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const usd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** Long-tail prices are tiny: keep four significant figures rather than rounding to nothing. */
const price = (n: number) => (n >= 1 ? usd(n) : `$${n.toLocaleString(undefined, { maximumSignificantDigits: 4 })}`)

type Provider = { connect: () => Promise<{ publicKey: { toString: () => string } }> }
const injected = () => (window as unknown as { solana?: Provider }).solana

export default function Solana({ inApp = true }: { inApp?: boolean }) {
  const [address, setAddress] = useState(() => localStorage.getItem(KEY) ?? '')
  const [input, setInput] = useState(address)
  const [data, setData] = useState<SolanaPortfolio | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const rate = useNgnRate()
  const added = useStore((s) => s.watchWallets.some((w) => w.chain === 'solana' && w.address === address))
  const add = () => addMySolana(address)

  const load = useCallback((a: string) => {
    setLoading(true)
    setError('')
    market
      .solana(a)
      .then(setData, (e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    if (address) load(address)
  }, [address, load])

  const show = (a: string) => {
    if (!ADDRESS.test(a)) return setError('That is not a Solana address.')
    localStorage.setItem(KEY, a)
    setInput(a)
    if (a === address) return load(a)
    setData(null)
    setAddress(a)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    show(input.trim())
  }
  // Connecting only reads the public address; nothing is ever signed here.
  const connect = () =>
    injected()
      ?.connect()
      .then(
        (r) => {
          const a = r.publicKey.toString()
          // Connecting the wallet is saying it is yours.
          if (inApp) addMySolana(a)
          show(a)
        },
        () => setError('The wallet did not share its address.'),
      )

  const money = (n: number) => (rate ? fmtNgn(n * rate) : usd(n))
  const solid = data?.tokens.filter((t) => !t.thin) ?? []
  const thin = data?.tokens.filter((t) => t.thin) ?? []

  return (
    <>
      <PageHead title="Solana tokens">Every token a Solana wallet holds, long-tail ones included, priced by CoinGecko and shown in naira. Read-only. <Link to="/coingecko" className="font-medium text-acid-ink underline underline-offset-2">See what CoinGecko does here</Link>.</PageHead>
      <motion.div initial="hidden" animate="show" className="grid gap-5">
        <Panel>
          <form onSubmit={submit} className="flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
            <Field className="min-w-0 flex-1" label="Solana address" placeholder="Paste an address" value={input} onChange={(e) => setInput(e.target.value)} autoComplete="off" spellCheck={false} />
            <div className="flex gap-2">
              <Button type="submit" variant="primary" className="flex-1 sm:flex-none">
                Show
              </Button>
              {!!injected() && (
                <Button type="button" onClick={connect} className="flex-1 sm:flex-none">
                  <Wallet className="size-4" /> Connect
                </Button>
              )}
            </div>
          </form>
          {error && (
            <p role="alert" className="border-t border-line px-5 py-3 text-sm text-bad">
              {error}
            </p>
          )}
        </Panel>

        {loading && !data && (
          <Panel>
            <SkeletonLines lines={5} className="p-5" />
          </Panel>
        )}

        {data && (
          <>
            <Panel label={short(data.address)} aside={<span className="text-xs text-dim">{loading ? 'Updating' : 'Solana'}</span>}>
              <div className="p-5">
                <p className="font-display text-4xl font-semibold tracking-tight tabular-nums">{money(data.totalUsd)}</p>
                <p className="mt-1 text-sm text-dim tabular-nums">
                  {usd(data.totalUsd)}
                  {!!data.totalUsd && (
                    <span className={cx('ml-2', data.dayChangeUsd >= 0 ? 'text-mint' : 'text-bad')}>
                      {data.dayChangeUsd >= 0 ? '+' : '-'}
                      {money(Math.abs(data.dayChangeUsd))} today
                    </span>
                  )}
                </p>
                {inApp &&
                  (added ? (
                    <p className="mt-3 text-xs text-dim">
                      Counted in your net worth on the{' '}
                      <Link to="/app/portfolio" className="underline">
                        Tokens page
                      </Link>
                      .
                    </p>
                  ) : (
                    <Button type="button" onClick={add} className="mt-3">
                      This is mine: add to my net worth
                    </Button>
                  ))}
              </div>
            </Panel>

            <Panel label="Tokens">
              {solid.length ? <List tokens={solid} money={money} /> : <Empty icon={<Coins className="size-5" />} title="No priced tokens">This address holds nothing CoinGecko can price with a real market.</Empty>}
            </Panel>

            {!!thin.length && (
              <Panel label="Thin markets" aside={<TriangleAlert className="size-3.5 text-dim" />}>
                <p className="border-b border-line px-5 py-3 text-xs text-dim">Very little money is pooled behind these, so their price may not be one you can sell at. They are left out of the total. Treat unexpected tokens with care.</p>
                <List tokens={thin} money={money} />
              </Panel>
            )}

            <p className="text-center text-xs text-dim">
              {data.unpriced > 0 && `${data.unpriced} token${data.unpriced === 1 ? '' : 's'} with no price left out. `}
              <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="underline">
                Data by CoinGecko
              </a>
            </p>
          </>
        )}
      </motion.div>
    </>
  )
}

export function List({ tokens, money }: { tokens: SolanaToken[]; money: (n: number) => string }) {
  const [open, setOpen] = useState('')
  return (
    <ul className="divide-y divide-line">
      {tokens.map((t, i) => {
        const up = (t.change24h ?? 0) >= 0
        return (
          <li key={`${t.mint}:${i}`}>
            <button type="button" aria-expanded={open === t.mint} onClick={() => setOpen(open === t.mint ? '' : t.mint)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-raise">
              {t.image ? <img src={t.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-8 shrink-0 rounded-full" /> : <span className="grid size-8 shrink-0 place-items-center rounded-full bg-raise text-xs font-semibold">{t.symbol.slice(0, 2)}</span>}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{t.name}</span>
                <span className="block truncate text-xs text-dim tabular-nums">
                  {t.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })} {t.symbol}, {price(t.usd)}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-medium tabular-nums">{money(t.value)}</span>
                {t.change24h !== null && (
                  <span className={cx('flex items-center justify-end gap-1 text-xs tabular-nums', up ? 'text-mint' : 'text-bad')}>
                    {up ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
                    {Math.abs(t.change24h).toFixed(1)}%
                  </span>
                )}
              </span>
              <ChevronDown className={cx('size-4 shrink-0 text-dim transition-transform', open === t.mint && 'rotate-180')} />
            </button>
            {open === t.mint && (
              <>
                <SellCheckCard token={t} money={money} />
                <History token={t} />
              </>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const VERDICT = {
  sellable: { label: 'Looks sellable', tone: 'text-mint' },
  risky: { label: 'Risky', tone: 'text-warn' },
  worthless: { label: 'Effectively worthless', tone: 'text-bad' },
} as const

/** "Can I really cash this out?": the likely proceeds of selling it all, not price times amount. */
function SellCheckCard({ token, money }: { token: SolanaToken; money: (n: number) => string }) {
  const [check, setCheck] = useState<SellCheck | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    market.sellCheck(token.mint, token.amount).then(setCheck, (e: Error) => setError(e.message))
  }, [token.mint, token.amount])
  return (
    <div className="mx-5 mb-4 rounded-2xl bg-raise/60 p-4">
      <p className="text-sm font-semibold">Can I really cash this out?</p>
      {error ? (
        <p className="mt-2 text-xs text-bad">{error}</p>
      ) : !check ? (
        <SkeletonLines lines={3} className="mt-3" />
      ) : (
        <>
          <p className={cx('mt-2 text-sm font-medium', VERDICT[check.verdict].tone)}>{VERDICT[check.verdict].label}</p>
          <p className="mt-1 font-display text-2xl font-semibold tabular-nums">about {money(check.estimateUsd)}</p>
          <p className="text-xs text-dim">if you sold all of it now. Listed value: {money(check.paperUsd)}.</p>
          {!!check.warnings.length && (
            <ul className="mt-3 space-y-1.5 text-xs">
              {check.warnings.map((w) => (
                <li key={w} className="flex gap-2">
                  <TriangleAlert className="mt-0.5 size-3 shrink-0 text-warn" />
                  {w}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-dim">
            Pooled: {usd(check.liquidityUsd)}, traded today: {usd(check.volume24hUsd)}
            {check.holders !== null && `, ${check.holders.toLocaleString()} holders`}
            {check.ageDays !== null && `, trading for at least ${check.ageDays} days`}
          </p>
          <CoinGeckoNote
            className="mt-1"
            what={`Pool size, volume, holders and the honeypot, mint and freeze checks come from CoinGecko's on-chain data. A rough estimate, not an offer or advice.${check.checked ? '' : ' Safety details are not available for this token.'}`}
          />
        </>
      )}
    </div>
  )
}

function History({ token }: { token: SolanaToken }) {
  const [points, setPoints] = useState<{ t: number; v: number }[] | null>(null)
  useEffect(() => {
    const from = token.coinId ? market.history(token.coinId, 30) : token.pool ? market.solanaHistory(token.pool, token.mint) : Promise.resolve({ prices: [] as [number, number][] })
    from.then(
      (h) => setPoints(h.prices.map(([t, v]) => ({ t, v }))),
      () => setPoints([]),
    )
  }, [token.coinId, token.pool, token.mint])
  return (
    <div className="px-5 pb-4">
      {!points ? (
        <SkeletonLines lines={3} />
      ) : points.length > 1 ? (
        <LineChart points={points} height={140} format={price} label={`${token.symbol} price, last 30 days`} />
      ) : (
        <p className="text-xs text-dim">No price history for this token yet.</p>
      )}
      <p className="mt-2 break-all font-mono text-xs text-dim">{token.mint}</p>
    </div>
  )
}

/** The same screen for someone without a wallet: it only reads public data. */
export function SolanaPublic() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <Logo />
        <Link to="/app" className="text-sm font-medium text-dim hover:text-fg">
          Open Klyro
        </Link>
      </header>
      <Solana inApp={false} />
    </div>
  )
}

/** The Solana wallets the person has added as their own, priced in full. */
export function useSolanaWatched() {
  const wallets = useStore((s) => s.watchWallets)
  const key = wallets.filter((w) => w.chain === 'solana').map((w) => w.address).join()
  const [data, setData] = useState<SolanaPortfolio[]>([])
  useEffect(() => {
    let live = true
    Promise.all((key ? key.split(',') : []).map((a) => market.solana(a).catch(() => null))).then((all) => live && setData(all.filter((x): x is SolanaPortfolio => !!x)))
    return () => {
      live = false
    }
  }, [key])
  return data
}
