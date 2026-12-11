import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Banknote,
  Check,
  Droplets,
  KeyRound,
  Plus,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react'
import { ReceiveIcon, SendIcon } from '../../components/NavIcons'
import { toast } from '../../components/Toast'
import { BalanceEye, Money } from '../../components/Privacy'
import { AnimatedNumber, CopyText, Panel, ago, cx, ease, rise } from '../../components/ui'
import { short } from '../../lib/bytes'
import { usePortfolio } from '../../lib/hooks'
import { explorer, fmtUsd, getSignatures, requestAirdrop, type SigInfo } from '../../lib/solana'
import { log, useStore } from '../../lib/store'

/* ---------------------------------------------------------------- balance hero */

function TopUp({ onAirdrop, busy }: { onAirdrop: () => void; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const options = [
    { icon: ShoppingCart, title: 'Buy with naira', sub: 'Bank transfer, USDC to your wallet', to: '/app/buy' },
    { icon: ReceiveIcon, title: 'Receive USDC', sub: 'Your address and QR code', to: '/app/receive' },
  ]
  return (
    <div className="relative">
      <Action icon={Plus} label="Top up" onClick={() => setOpen(!open)} />
      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
            <motion.div
              initial={{ opacity: 0, y: -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.97 }}
              transition={{ duration: 0.18, ease }}
              style={{ transformOrigin: 'top center' }}
              className="card absolute top-full left-1/2 z-40 mt-3 w-72 -translate-x-1/2 p-2 text-fg"
            >
              {options.map((o) => (
                <Link key={o.to} to={o.to} className="flex gap-3 rounded-xl p-3 hover:bg-raise">
                  <o.icon className="mt-0.5 size-4 shrink-0" />
                  <span>
                    <span className="block text-sm font-medium">{o.title}</span>
                    <span className="block text-xs text-dim">{o.sub}</span>
                  </span>
                </Link>
              ))}
              <a href="https://faucet.circle.com/" target="_blank" rel="noreferrer" className="flex gap-3 rounded-xl p-3 hover:bg-raise">
                <Droplets className="mt-0.5 size-4 shrink-0" />
                <span>
                  <span className="block text-sm font-medium">Devnet USDC faucet</span>
                  <span className="block text-xs text-dim">Circle’s faucet. Choose Solana devnet, paste your address.</span>
                </span>
              </a>
              <button onClick={() => (setOpen(false), onAirdrop())} disabled={busy} className="flex w-full gap-3 rounded-xl p-3 text-left hover:bg-raise disabled:opacity-50">
                <Droplets className="mt-0.5 size-4 shrink-0" />
                <span>
                  <span className="block text-sm font-medium">{busy ? 'Requesting…' : 'Get 1 SOL for fees'}</span>
                  <span className="block text-xs text-dim">Devnet airdrop. Only needed when fees aren’t sponsored.</span>
                </span>
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  )
}

function Action({ icon: Icon, label, to, onClick }: { icon: typeof Plus; label: string; to?: string; onClick?: () => void }) {
  const inner = (
    <>
      <span className="grid size-14 place-items-center rounded-full bg-acid text-on-acid shadow-[0_10px_24px_-10px] shadow-acid transition-transform duration-300 group-hover:-translate-y-1 group-active:scale-95">
        <Icon className="size-6" strokeWidth={2} />
      </span>
      <span className="text-sm font-medium">{label}</span>
    </>
  )
  const cls = 'group flex flex-col items-center gap-2'
  return to ? (
    <Link to={to} className={cls}>
      {inner}
    </Link>
  ) : (
    <button onClick={onClick} className={cls}>
      {inner}
    </button>
  )
}

/* ---------------------------------------------------------------- security score */

function Ring({ value }: { value: number }) {
  const r = 42
  const c = 2 * Math.PI * r
  return (
    <svg viewBox="0 0 100 100" className="size-28 -rotate-90">
      <circle cx="50" cy="50" r={r} fill="none" stroke="var(--k-line)" strokeWidth="9" />
      <motion.circle
        cx="50"
        cy="50"
        r={r}
        fill="none"
        stroke="var(--k-accent)"
        strokeWidth="9"
        strokeLinecap="round"
        strokeDasharray={c}
        initial={{ strokeDashoffset: c }}
        animate={{ strokeDashoffset: c * (1 - value) }}
        transition={{ duration: 1.2, ease, delay: 0.3 }}
      />
    </svg>
  )
}

/* ---------------------------------------------------------------- page */

export default function Overview() {
  const account = useStore((s) => s.account)!
  const guardians = useStore((s) => s.guardians)
  const timelockHours = useStore((s) => s.timelockHours)
  const sessions = useStore((s) => s.sessions)
  const sponsor = useStore((s) => s.sponsor)
  const mail = useStore((s) => s.email)
  const activity = useStore((s) => s.activity)
  const h = usePortfolio(account.vault)
  const [spin, setSpin] = useState(0)
  const [drop, setDrop] = useState(false)
  const [sigs, setSigs] = useState<SigInfo[]>([])

  useEffect(() => {
    getSignatures(account.vault, 6).then(setSigs).catch(() => setSigs([]))
  }, [account.vault, h.lamports])

  async function airdrop() {
    setDrop(true)
    try {
      const sig = await requestAirdrop(account.vault)
      log({ kind: 'airdrop', title: 'Devnet airdrop: 1 SOL for fees', status: 'confirmed', ref: sig })
      toast.success('Airdrop requested', '1 SOL for network fees is on its way.')
      setTimeout(h.refresh, 1500)
    } catch (e) {
      toast.error('Airdrop failed', `${e instanceof Error ? e.message : 'The faucet refused the request'}. The public faucet is rate-limited; try faucet.solana.com.`)
    } finally {
      setDrop(false)
    }
  }

  const checks = [
    { label: 'Hardware passkey signs', done: account.passkey.kind !== 'browser', to: '/app/settings' },
    { label: 'Guardians (recommended)', done: guardians.length >= 1, to: '/app/recovery', optional: true },
    { label: 'Recovery timelock of 24h or more', done: timelockHours >= 24, to: '/app/recovery' },
    { label: 'Email verified', done: !!mail?.verified, to: '/app/settings' },
  ]
  // Guardians are a recommendation: counted when added, never against you when not.
  const scored = checks.filter((c) => !('optional' in c) || c.done)
  const score = scored.filter((c) => c.done).length / scored.length

  const assets = [
    { sym: 'USDC', name: 'USD Coin', amount: h.usdc, usd: h.usdc, tone: 'bg-acid' },
    { sym: 'SOL', name: 'Solana', amount: h.lamports === null ? null : h.lamports / 1e9, usd: h.solUsd, tone: 'bg-fg' },
  ]
  const totalUsd = (h.usdc ?? 0) + (h.solUsd ?? 0)

  const feed = [
    ...activity.slice(0, 6).map((a) => ({ id: a.id, at: a.at, title: a.title, sub: a.detail ?? '', tone: a.status === 'failed' ? 'bad' : a.status === 'signed' ? 'warn' : 'ok', href: undefined as string | undefined })),
    ...sigs.map((s) => ({ id: s.signature, at: (s.blockTime ?? 0) * 1000, title: s.err ? 'Failed transaction' : 'On-chain transaction', sub: short(s.signature, 8), tone: s.err ? 'bad' : 'ok', href: explorer('tx', s.signature) })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 6)

  const live = sessions.filter((s) => !s.revokedAt && s.expiresAt > Date.now()).length

  return (
    <div className="space-y-5">
      {/* Row 1 */}
      <div className="grid gap-5 xl:grid-cols-[1.7fr_1fr]">
        <motion.section variants={rise} className="theme-dark relative overflow-hidden rounded-[28px] bg-panel p-6 text-fg sm:p-8">
          <div className="grid-field pointer-events-none absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_80%_0%,black,transparent_70%)]" />
          <div className="relative flex items-start justify-between gap-4">
            <div>
              <p className="text-sm text-dim">Total balance</p>
              <p className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold text-faint sm:text-5xl">$</span>
                <span className="font-display text-6xl font-semibold tracking-[-0.04em] tabular-nums sm:text-7xl">
                  <Money dots='••••••'>{h.total === null ? '—' : <AnimatedNumber value={h.total} format={(n) => fmtUsd(n)} />}</Money>
                </span>
                <span className="font-display text-lg font-semibold text-dim">USDC</span>
              </p>
            </div>
            <div className='flex shrink-0 gap-2'>
            <BalanceEye className='size-10' tone='dark' />
            <button
              onClick={() => (setSpin((n) => n + 1), h.refresh())}
              className="grid size-10 shrink-0 place-items-center rounded-full border border-line text-dim hover:text-fg"
              aria-label="Refresh balance"
            >
              <RefreshCw className="size-4" style={{ transform: `rotate(${spin * 360}deg)`, transition: 'transform 0.7s ease' }} />
            </button>
            </div>
          </div>

          <div className="relative mt-5 flex flex-wrap gap-2">
            <span className="rounded-full border border-line px-3 py-1 text-sm"><Money dots='••••'>{h.usdc === null ? '—' : fmtUsd(h.usdc)}</Money> USDC</span>
            <span className="rounded-full border border-line px-3 py-1 text-sm">
              <Money dots='••••'>{h.lamports === null ? '—' : (h.lamports / 1e9).toFixed(4)}</Money> SOL{h.solUsd !== null && <span className="text-dim"> ≈ <Money dots='••••'>{fmtUsd(h.solUsd)}</Money></span>}
            </span>
            <span className="rounded-full border border-line px-3 py-1 text-sm text-dim">Fees {sponsor.enabled ? 'sponsored' : 'paid in SOL'}</span>
          </div>

          <div className="relative mt-8 flex flex-wrap items-end justify-between gap-6">
            <div className="flex gap-6 sm:gap-8">
              <Action icon={SendIcon} label="Send" to="/app/send" />
              <Action icon={ReceiveIcon} label="Receive" to="/app/receive" />
              <TopUp onAirdrop={airdrop} busy={drop} />
              <Action icon={ArrowLeftRight} label="Swap" to="/app/swap" />
            </div>
            <div className="min-w-0">
              <p className="text-xs text-dim">Your address</p>
              <CopyText value={account.vault} display={short(account.vault, 6)} className="text-sm" />
            </div>
          </div>
        </motion.section>

        <Panel label="Security">
          <div className="flex items-center gap-5 p-5">
            <div className="relative grid place-items-center">
              <Ring value={score} />
              <span className="absolute font-display text-2xl font-semibold">
                {checks.filter((c) => c.done).length}/{checks.length}
              </span>
            </div>
            <p className="text-sm leading-relaxed text-dim">
              {score === 1 ? 'Everything recommended is set up.' : 'Finish these so a lost device never means lost funds.'}
            </p>
          </div>
          <ul className="border-t border-line">
            {checks.map((c, i) => (
              <motion.li key={c.label} initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.4 + i * 0.07 }}>
                <Link to={c.to} className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-raise">
                  <span className={cx('grid size-6 shrink-0 place-items-center rounded-full', c.done ? 'bg-mint text-white' : 'border-2 border-dashed border-line-strong')}>
                    {c.done && <Check className="size-3.5" strokeWidth={3} />}
                  </span>
                  <span className={cx('flex-1 text-sm', c.done ? 'text-dim line-through decoration-line-strong' : 'font-medium')}>{c.label}</span>
                  {!c.done && <ArrowRight className="size-4 text-faint transition-transform group-hover:translate-x-0.5" />}
                </Link>
              </motion.li>
            ))}
          </ul>
        </Panel>
      </div>

      {/* Row 2 */}
      <div className="grid gap-5 xl:grid-cols-[1fr_1.2fr]">
        <Panel label="Assets" aside={<Link to="/app/tokens" className="text-sm text-dim hover:text-fg">All tokens</Link>}>
          <div className="px-5 pt-5">
            <div className="flex h-2.5 overflow-hidden rounded-full bg-line">
              {assets.map((a) => (
                <motion.span
                  key={a.sym}
                  initial={{ width: 0 }}
                  animate={{ width: totalUsd > 0 && a.usd !== null ? `${(a.usd / totalUsd) * 100}%` : '0%' }}
                  transition={{ duration: 1, ease, delay: 0.3 }}
                  className={cx('h-full', a.tone)}
                />
              ))}
            </div>
          </div>
          <ul className="divide-y divide-line">
            {assets.map((a) => (
              <li key={a.sym} className="flex items-center gap-4 px-5 py-4">
                <span className={cx('grid size-11 place-items-center rounded-full font-display text-sm font-bold', a.sym === 'USDC' ? 'bg-acid text-on-acid' : 'bg-fg text-ink')}>{a.sym}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{a.name}</span>
                  <span className="block text-sm text-dim">
                    <Money dots='••••'>{a.amount === null ? '—' : a.sym === 'USDC' ? fmtUsd(a.amount) : a.amount.toFixed(4)}</Money> {a.sym}
                  </span>
                </span>
                <span className="text-right">
                  <span className="block font-display text-lg font-semibold tabular-nums"><Money dots='$••••'>{a.usd === null ? '—' : `$${fmtUsd(a.usd)}`}</Money></span>
                  <span className="block text-xs text-dim">{totalUsd > 0 && a.usd !== null ? `${Math.round((a.usd / totalUsd) * 100)}%` : ''}</span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel label="Recent activity" aside={<Link to="/app/activity" className="text-sm text-dim hover:text-fg">See all</Link>}>
          {feed.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <p className="font-medium">No activity yet</p>
              <p className="mt-1 max-w-xs text-sm text-dim">Top up with USDC, then send or set up recovery. Everything you sign shows here.</p>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {feed.map((f, i) => {
                const row = (
                  <>
                    <span className={cx('grid size-9 shrink-0 place-items-center rounded-full', f.tone === 'bad' ? 'bg-bad/12 text-bad' : f.tone === 'warn' ? 'bg-acid/25 text-acid-ink' : 'bg-mint/12 text-mint')}>
                      {f.href ? <ArrowUpRight className="size-4" /> : <Check className="size-4" strokeWidth={2.5} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{f.title}</span>
                      <span className="block truncate text-xs text-dim">{f.sub}</span>
                    </span>
                    <span className="shrink-0 text-xs text-faint">{f.at ? ago(f.at) : ''}</span>
                  </>
                )
                return (
                  <motion.li key={f.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 + i * 0.05 }}>
                    {f.href ? (
                      <a href={f.href} target="_blank" rel="noreferrer" className="flex items-center gap-3 px-5 py-3 hover:bg-raise">
                        {row}
                      </a>
                    ) : (
                      <div className="flex items-center gap-3 px-5 py-3">{row}</div>
                    )}
                  </motion.li>
                )
              })}
            </ul>
          )}
        </Panel>
      </div>

      {/* Row 3 */}
      <div className="grid gap-5 sm:grid-cols-3">
        {[
          { icon: Banknote, title: 'Naira', body: 'Buy USDC by bank transfer, or cash out to any Nigerian bank.', to: '/app/buy' },
          { icon: TrendingUp, title: 'Dollar rate', body: 'See what a dollar costs in naira today, and how it moved.', to: '/app/rates' },
          { icon: KeyRound, title: 'Sessions', body: live ? `${live} app${live > 1 ? 's' : ''} can act within limits right now.` : 'Let an app act within limits, without a prompt each time.', to: '/app/sessions' },
        ].map((t) => (
          <motion.div key={t.title} variants={rise}>
            <Link to={t.to} className="card group flex h-full flex-col p-5 transition-transform hover:-translate-y-1">
              <span className="grid size-10 place-items-center rounded-xl bg-raise transition-colors group-hover:bg-acid group-hover:text-on-acid">
                <t.icon className="size-5" strokeWidth={1.7} />
              </span>
              <p className="mt-4 font-display text-lg font-semibold">{t.title}</p>
              <p className="mt-1 text-sm leading-relaxed text-dim">{t.body}</p>
            </Link>
          </motion.div>
        ))}
      </div>

    </div>
  )
}
