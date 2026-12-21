/**
 * Public transparency page: the contracts that run Klyro, what the fee payer holds, how many wallets and
 * payments there are, how naira orders ended, and what is paused. Every on-chain fact links to an explorer
 * so anyone can check it without trusting Klyro.
 */
import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Footer, SiteNav } from './Landing'
import { SkeletonLines, cx } from '../components/ui'
import { TokenLogo } from '../components/TokenLogo'
import { stellar, type Transparency as T } from '../lib/stellar'

const n = (v: number) => v.toLocaleString('en-US')
const money = (v: string | null, d = 2) => (v === null ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d }))

function Check({ label, value, href }: { label: string; value: string; href: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-panel p-4">
      <p className="text-xs text-dim">{label}</p>
      <a href={href} target="_blank" rel="noreferrer" className="mt-1 flex items-center gap-1.5 font-mono text-xs break-all hover:underline">
        {value} <ExternalLink className="size-3 shrink-0 text-dim" />
      </a>
    </div>
  )
}

function Figure({ k, v, sub, tone }: { k: string; v: string; sub?: string; tone?: 'bad' | 'warn' }) {
  return (
    <div className="rounded-2xl border border-line bg-panel p-4">
      <p className="text-xs text-dim">{k}</p>
      <p className={cx('mt-1 font-display text-2xl font-semibold tabular-nums', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn')}>{v}</p>
      {sub && <p className="mt-0.5 text-xs text-dim">{sub}</p>}
    </div>
  )
}

const CAN = [
  'Build and simulate a payment, and explain it to you before you approve.',
  'Refuse to send a payment it thinks is risky.',
  'Pay the network fee, so you never need XLM for gas.',
]
const CANNOT = [
  'Move money without your fingerprint or face.',
  'Change a payment after you approve it: the contract checks your signature against exactly what you saw.',
  'Go over the limits, allowlist or lock you set: the contract enforces them on every key.',
]

export default function Transparency() {
  const [t, setT] = useState<T | null>(null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    stellar.transparency().then(setT, () => setErr(true))
  }, [])
  const ex = t?.explorer
  const pct = (a: number, b: number) => (a + b ? `${Math.round((a / (a + b)) * 100)}%` : '—')
  return (
    <div className="relative">
      <SiteNav />
      <main className="w-full px-5 pt-10 pb-24 sm:px-8 2xl:px-16">
        <h1 className="font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl">Transparency</h1>
        <p className="mt-4 max-w-2xl text-dim">
          What runs Klyro, what it holds and how it’s doing, in figures anyone can check. Contract addresses link to a public Stellar explorer. Totals only: nothing here is about any one person. Klyro has not been audited.
        </p>

        {err ? (
          <p className="mt-8 rounded-2xl bg-raise px-4 py-3 text-sm text-dim">The figures couldn’t load. Try again in a minute.</p>
        ) : !t ? (
          <SkeletonLines lines={8} className="mt-8" />
        ) : (
          <>
            <section className="mt-10">
              <h2 className="font-display text-xl font-semibold">What runs your wallet</h2>
              <p className="mt-1 text-sm text-dim">Each Klyro wallet is its own contract on Stellar {t.network}, made by the factory below from the account code with this hash.</p>
              <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <Check label="Factory contract" value={t.factory} href={`${ex}/contract/${t.factory}`} />
                <Check label="Account code (WASM hash)" value={t.accountWasm ?? 'unavailable'} href={`${ex}/contract/${t.factory}`} />
                <Check label="Fee payer" value={t.paymaster.address} href={`${ex}/account/${t.paymaster.address}`} />
                <Check label="USDC issuer (Circle)" value={t.usdcIssuer} href={`${ex}/asset/USDC-${t.usdcIssuer}`} />
              </div>
            </section>

            <section className="mt-10 grid gap-6 lg:grid-cols-2">
              <div className="rounded-2xl border border-line bg-panel p-5">
                <h2 className="font-medium">What Klyro’s server can do</h2>
                <ul className="mt-3 space-y-2 text-sm text-dim">
                  {CAN.map((c) => (
                    <li key={c}>• {c}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-2xl border border-line bg-panel p-5">
                <h2 className="font-medium">What it can’t do</h2>
                <ul className="mt-3 space-y-2 text-sm text-dim">
                  {CANNOT.map((c) => (
                    <li key={c}>• {c}</li>
                  ))}
                </ul>
              </div>
            </section>

            <section className="mt-10">
              <h2 className="font-display text-xl font-semibold">In numbers</h2>
              <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Figure k="Wallets made" v={n(t.wallets.total)} sub={`${n(t.wallets.last30d)} in the last 30 days`} />
                <Figure k="Payments, last 30 days" v={n(t.payments30d.confirmed)} sub={`${pct(t.payments30d.confirmed, t.payments30d.failed)} went through`} />
                <Figure k="Naira buys, last 30 days" v={n(t.naira30d.buys.delivered)} sub={`${n(t.naira30d.buys.refunded)} refunded, ${n(t.naira30d.buys.failed)} failed, ${n(t.naira30d.buys.open)} in progress`} />
                <Figure k="Cash-outs, last 30 days" v={n(t.naira30d.cashouts.paid)} sub={`${n(t.naira30d.cashouts.refunded)} refunded, ${n(t.naira30d.cashouts.failed)} failed, ${n(t.naira30d.cashouts.open)} in progress`} />
              </div>
              <p className="mt-3 text-xs text-dim">Money that can’t be delivered goes back to the payer automatically. “Failed” means nothing moved.</p>
            </section>

            <section className="mt-10 grid gap-6 lg:grid-cols-2">
              <div className="rounded-2xl border border-line bg-panel p-5">
                <h2 className="font-medium">Fee payer balance</h2>
                <p className="mt-1 text-sm text-dim">Klyro pays network fees from this account. Anyone can watch it on the explorer.</p>
                <div className="mt-4 flex flex-wrap gap-6">
                  <span className="flex items-center gap-2 tabular-nums">
                    <TokenLogo symbol="XLM" className="size-5" /> {money(t.paymaster.xlm)} XLM
                  </span>
                  <span className="flex items-center gap-2 tabular-nums">
                    <TokenLogo symbol="USDC" className="size-5" /> {money(t.paymaster.usdc)} USDC
                  </span>
                </div>
                {t.paymaster.checkedAt && <p className="mt-3 text-xs text-dim">Checked {new Date(t.paymaster.checkedAt).toLocaleString()}.</p>}
              </div>
              <div className="rounded-2xl border border-line bg-panel p-5">
                <h2 className="font-medium">Contract rent</h2>
                <p className="mt-1 text-sm text-dim">Stellar contracts pay rent to stay live. Klyro renews it before it runs out.</p>
                <ul className="mt-3 space-y-1 text-sm">
                  {t.rent.length === 0 && <li className="text-dim">Not checked yet.</li>}
                  {t.rent.map((r) => (
                    <li key={r.name} className="flex justify-between gap-3">
                      <span className="capitalize">{r.name}</span>
                      <span className={cx('tabular-nums', r.daysLeft !== null && r.daysLeft < 14 && 'text-warn')}>{r.daysLeft === null ? '—' : `${r.daysLeft} days left`}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            <section className="mt-10">
              <h2 className="font-display text-xl font-semibold">Paused right now</h2>
              {t.paused.length === 0 ? (
                <p className="mt-2 text-sm text-dim">Nothing. Every network Klyro runs is on.</p>
              ) : (
                <ul className="mt-3 space-y-2 text-sm">
                  {t.paused.map((p) => (
                    <li key={`${p.chain}:${p.network}`} className="rounded-2xl border border-line bg-panel px-4 py-3">
                      <span className="font-medium capitalize">{p.chain}</span> <span className="text-dim">({p.network})</span>, since {new Date(p.since).toLocaleDateString()}
                      {p.reason ? `: ${p.reason}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <p className="mt-12 text-xs text-dim">Updated {new Date(t.at).toLocaleString()}. Figures refresh every 5 minutes.</p>
          </>
        )}
      </main>
      <Footer />
    </div>
  )
}
