import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Activity, ExternalLink } from 'lucide-react'
import { Footer, SiteNav } from './Landing'
import { Panel, Skeleton, cx } from '../components/ui'
import { market, type SellCheck } from '../lib/stellar'

type Info = Awaited<ReturnType<typeof market.coingecko>>

const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`
}

const usd = (n: number) => (n >= 1000 ? `$${Math.round(n).toLocaleString()}` : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toPrecision(2)}`)
const TONE = { sellable: 'text-mint', risky: 'text-warn', worthless: 'text-bad' } as const
const LABEL = { sellable: 'Looks sellable', risky: 'Risky', worthless: 'Worthless' } as const
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** Live proof: well-known long-tail tokens, checked by CoinGecko's on-chain data a moment ago. */
function Sample() {
  const [s, setS] = useState<Awaited<ReturnType<typeof market.coingeckoSample>> | null>(null)
  useEffect(() => {
    market.coingeckoSample().then(setS, () => setS({ at: '', saleUsd: 1000, tokens: [] }))
  }, [])
  return (
    <Panel label={`What a ${s ? usd(s.saleUsd) : '$1,000'} sale would really fetch`}>
      {!s ? (
        <div className="p-5"><Skeleton className="h-32 w-full" /></div>
      ) : s.tokens.length === 0 ? (
        <p className="px-5 py-6 text-sm text-dim">CoinGecko did not answer just now. Try again in a minute.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-left text-[13px]">
            <thead className="text-xs text-dim">
              <tr className="border-b border-line">
                <th className="px-5 py-2 font-medium">Token</th>
                <th className="py-2 font-medium">Price</th>
                <th className="py-2 font-medium">Pooled money</th>
                <th className="py-2 font-medium">Top 10 hold</th>
                <th className="py-2 font-medium">You would get</th>
                <th className="px-5 py-2 font-medium">Verdict</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {s.tokens.map((t) => (
                <tr key={t.symbol}>
                  <td className="px-5 py-2.5 font-semibold">{t.symbol}</td>
                  <td>{usd(t.priceUsd)}</td>
                  <td>{usd(t.liquidityUsd)}</td>
                  <td>{t.top10Pct === null ? 'n/a' : `${Math.round(t.top10Pct)}%`}</td>
                  <td>{usd(t.estimateUsd)}</td>
                  <td className={cx('px-5 font-medium', TONE[t.verdict])}>{LABEL[t.verdict]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-line px-5 py-3 text-xs text-dim">Read from CoinGecko on-chain data and refreshed every five minutes. Not advice: it shows how the check works.</p>
    </Panel>
  )
}

/** Paste any Solana token address and run the same check Klyro runs, right here. */
function TryIt() {
  const [mint, setMint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [res, setRes] = useState<(SellCheck & { price: number }) | null>(null)
  const go = async (e: FormEvent) => {
    e.preventDefault()
    const m = mint.trim()
    setError('')
    setRes(null)
    if (!MINT.test(m)) return setError('That does not look like a Solana token address.')
    setBusy(true)
    try {
      const one = await market.sellCheck(m, 1)
      const r = one.paperUsd > 0 ? await market.sellCheck(m, 1000 / one.paperUsd) : one
      setRes({ ...r, price: one.paperUsd })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label="Try the sell check on any Solana token">
      <form onSubmit={go} className="flex flex-col gap-2 p-5 sm:flex-row">
        <input value={mint} onChange={(e) => setMint(e.target.value)} placeholder="Paste a token address (mint)" aria-label="Token address" className="h-11 flex-1 rounded-xl border border-line bg-transparent px-3 font-mono text-sm" />
        <button disabled={busy} className="h-11 rounded-full bg-acid px-5 text-sm font-semibold text-on-acid disabled:opacity-60">
          {busy ? 'Asking CoinGecko…' : 'Check'}
        </button>
      </form>
      {error && <p className="px-5 pb-4 text-sm text-bad">{error}</p>}
      {res && (
        <div className="space-y-2 border-t border-line p-5 text-sm">
          <p className={cx('font-display text-lg font-semibold', TONE[res.verdict])}>{LABEL[res.verdict]}</p>
          <p>
            Price {usd(res.price)}. Selling {usd(1000)} would fetch about <b>{usd(res.estimateUsd)}</b>. Pooled behind it: {usd(res.liquidityUsd)}; traded today: {usd(res.volume24hUsd)}.
          </p>
          {res.warnings.map((w) => (
            <p key={w} className="text-warn">{w}</p>
          ))}
        </div>
      )}
    </Panel>
  )
}

/** Where Klyro uses CoinGecko, which endpoints, and the calls it is making right now. Nothing here is a person's address or search. */
export function CoinGeckoBody() {
  const [info, setInfo] = useState<Info | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const load = () => market.coingecko().then((r) => live && (setInfo(r), setError('')), (e: Error) => live && setError(e.message))
    load()
    const t = setInterval(load, 10_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])

  return (
    <div className="space-y-5">
      <Panel label="How Klyro uses CoinGecko">
        <div className="space-y-3 p-5 text-sm leading-relaxed">
          <p>
            Klyro is a passkey wallet. Every price, chart and token check you see in it comes from the{' '}
            <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="font-medium text-acid-ink underline underline-offset-2">
              CoinGecko API
            </a>
            . It is how a wallet can show a Solana token that has no exchange listing, work out whether it can really be sold, and price a balance in dollars and naira.
          </p>
          <p className="text-dim">The list below is what the code calls, and the table under it is what it is calling now. Addresses, token lists and search words are never shown.</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Link to="/solana" className="inline-flex h-10 items-center rounded-full bg-acid px-4 text-sm font-semibold text-on-acid">
              Try it: paste a Solana address
            </Link>
            <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-medium">
              CoinGecko API <ExternalLink className="size-3.5" />
            </a>
          </div>
        </div>
      </Panel>

      {error && <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">Could not load the live numbers: {error}</p>}

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="card p-5">
          <p className="micro">Plan in use</p>
          <p className="mt-2 font-display text-2xl font-semibold">{info ? (info.tier === 'pro' ? 'Pro API key' : 'Public tier') : <Skeleton className="h-7 w-24" />}</p>
        </div>
        <div className="card p-5">
          <p className="micro">Calls today</p>
          <p className="mt-2 font-display text-2xl font-semibold tabular-nums">{info ? info.today.total.toLocaleString() : <Skeleton className="h-7 w-16" />}</p>
        </div>
        <div className="card p-5">
          <p className="micro">Features on CoinGecko</p>
          <p className="mt-2 font-display text-2xl font-semibold tabular-nums">{info ? info.features.length : <Skeleton className="h-7 w-10" />}</p>
        </div>
      </div>

      <Sample />
      <TryIt />

      <Panel label="How a number gets to your screen">
        <ol className="space-y-2 p-5 text-sm leading-relaxed">
          <li><b>1. You paste a Solana address.</b> Klyro reads the tokens it holds straight from the chain.</li>
          <li><b>2. CoinGecko prices them.</b> One batched on-chain call returns each token's price and pool, including tokens no exchange lists.</li>
          <li><b>3. Each token is checked.</b> Pool size, 24-hour volume, holder spread, age and the honeypot, mint and freeze flags come from CoinGecko too.</li>
          <li><b>4. Klyro does the sums.</b> It estimates what selling would really fetch, since each sale moves the price, and shows a plain verdict with the reasons.</li>
          <li><b>5. Results are cached</b> for one to five minutes, so a busy page does not hammer the API.</li>
        </ol>
      </Panel>

      <Panel label="What it is used for">
        <ul className="divide-y divide-line">
          {(info?.features ?? []).map((f) => (
            <li key={f.name} className="space-y-2 px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-display text-[15px] font-semibold">{f.name}</span>
                <span className="text-xs text-dim tabular-nums">{(info?.today.byFeature[f.name] ?? 0).toLocaleString()} calls today</span>
              </div>
              <p className="text-sm leading-relaxed text-dim">{f.what}</p>
              <div className="flex flex-wrap gap-1.5">
                {f.endpoints.map((e) => (
                  <code key={e} className="rounded-md bg-raise px-2 py-0.5 font-mono text-[11px]">
                    {e}
                  </code>
                ))}
              </div>
              <Link to={f.where} className="inline-block text-sm font-medium text-acid-ink underline underline-offset-2">
                See it in Klyro
              </Link>
            </li>
          ))}
          {!info && <li className="p-5"><Skeleton className="h-24 w-full" /></li>}
        </ul>
      </Panel>

      <Panel label="Calls to CoinGecko, live" aside={<span className="flex items-center gap-1.5 text-xs text-dim"><Activity className="size-3.5" /> refreshes every 10 seconds</span>}>
        {!info ? (
          <div className="p-5"><Skeleton className="h-24 w-full" /></div>
        ) : info.recent.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-dim">No calls yet. Open the Solana page and paste an address to make some.</p>
        ) : (
          <ul className="max-h-[26rem] divide-y divide-line overflow-y-auto">
            {info.recent.map((r, i) => (
              <li key={`${r.at}-${i}`} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 px-5 py-2.5 text-[13px] sm:grid-cols-[6rem_9rem_1fr_auto]">
                <span className="text-dim tabular-nums">{ago(r.at)}</span>
                <span className="font-medium">{r.feature}</span>
                <code className="col-span-2 truncate font-mono text-[11px] text-dim sm:col-span-1">{r.path}</code>
                <span className={cx('text-right tabular-nums', r.status >= 400 ? 'text-bad' : 'text-fg')}>
                  {r.status} · {r.ms} ms · {r.tier}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <p className="text-xs text-dim">Market data by CoinGecko. Prices are estimates. A token's sell check is an estimate from pooled money, not a quote.</p>
    </div>
  )
}

/** The public page: no sign-in, so anyone can see it. */
export default function CoinGecko() {
  return (
    <>
      <SiteNav />
      <main className="mx-auto max-w-3xl px-4 py-10">
        <h1 className="mb-6 font-display text-3xl font-semibold tracking-tight">CoinGecko in Klyro</h1>
        <CoinGeckoBody />
      </main>
      <Footer />
    </>
  )
}
