import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowRight, Users } from 'lucide-react'
import { approve } from '../../components/Approval'
import { Money } from '../../components/Privacy'
import { Button, Field, PageHead, Panel, Segmented, cx } from '../../components/ui'
import { isBase58Address, short } from '../../lib/bytes'
import { usePortfolio } from '../../lib/hooks'
import { BROWSER_CAP, transferPlan, type Asset } from '../../lib/plan'
import { fmtUsd } from '../../lib/solana'
import { useStore } from '../../lib/store'
import { useErrorToast } from '../../components/Toast'

export default function Send() {
  const account = useStore((s) => s.account)!
  const guardians = useStore((s) => s.guardians)
  const contacts = useStore((s) => s.contacts).filter((c) => (c.chain ?? 'solana') === 'solana')
  const sponsor = useStore((s) => s.sponsor)
  const policy = useStore((s) => s.policy)
  const h = usePortfolio(account.vault)
  const [params] = useSearchParams()
  const [to, setTo] = useState(params.get('to') ?? '')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')

  const addrOk = isBase58Address(to)
  useErrorToast(to && !addrOk && 'Not a valid Solana address.', 'Check the address', 800)
  const amt = Number(amount)
  const why = !to.trim() ? 'Enter who to send to.' : !addrOk ? 'That address is not valid.' : !(amt > 0) ? 'Enter an amount.' : null
  const have = asset === 'USDC' ? h.usdc : h.lamports !== null ? h.lamports / 1e9 : null
  const usd = asset === 'USDC' ? amt : h.price !== null ? amt * h.price : null
  const browser = account.passkey.kind === 'browser'
  const perTx = browser ? Math.min(policy.perTxLimit, BROWSER_CAP.perTx) : policy.perTxLimit
  const daily = browser ? Math.min(policy.dailyLimit, BROWSER_CAP.daily) : policy.dailyLimit

  async function submit() {
    const ok = await approve(transferPlan(to.trim(), amt, asset, h, memo.trim() || undefined))
    if (ok) {
      setAmount('')
      setMemo('')
    }
  }

  const quick = asset === 'USDC' ? [5, 20, 50] : [0.05, 0.1, 0.5]

  return (
    <>
      <PageHead title="Send">Every transfer is checked against your USDC limits, then signed with your passkey or PIN.</PageHead>

      <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]">
        <Panel label="Transfer" aside={<Segmented value={asset} onChange={(v) => (setAsset(v), setAmount(''))} options={[{ value: 'USDC', label: 'USDC' }, { value: 'SOL', label: 'SOL' }]} />}>
          <form
            className="space-y-5 p-5 sm:p-6"
            onSubmit={(e) => {
              e.preventDefault()
              if (!why) submit()
            }}
          >
            <Field
              label="Recipient"
              placeholder="Solana address"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              spellCheck={false}
              autoComplete="off"

            />

            <div className="rounded-2xl bg-raise p-5">
              <p className="micro">Amount</p>
              <div className="mt-1 flex items-baseline gap-2">
                {asset === 'USDC' && <span className="font-display text-4xl font-semibold text-faint">$</span>}
                <input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                  inputMode="decimal"
                  placeholder="0.00"
                  aria-label={`Amount in ${asset}`}
                  className="w-full min-w-0 bg-transparent font-display text-5xl font-semibold tracking-tight placeholder:text-faint focus:outline-none"
                />
                <span className="font-display text-lg font-semibold text-dim">{asset}</span>
              </div>
              <AnimatePresence>
                {asset === 'SOL' && amt > 0 && usd !== null && (
                  <motion.p initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="mt-1 text-sm text-dim">
                    About {fmtUsd(usd)} USDC
                  </motion.p>
                )}
              </AnimatePresence>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-dim">
                <span>
                  Available <Money dots={`•••• ${asset}`}>{have === null ? '—' : asset === 'USDC' ? `${fmtUsd(have)} USDC` : `${have.toFixed(4)} SOL`}</Money>
                </span>
                <span className="flex gap-1.5">
                  {quick.map((v) => (
                    <button key={v} type="button" onClick={() => setAmount(String(v))} className="rounded-full border border-line-strong bg-panel px-3 py-1 text-xs font-medium hover:border-fg">
                      {asset === 'USDC' ? `$${v}` : v}
                    </button>
                  ))}
                  {have !== null && have > 0 && (
                    <button type="button" onClick={() => setAmount(String(asset === 'USDC' ? Math.min(have, perTx) : have))} className="rounded-full border border-line-strong bg-panel px-3 py-1 text-xs font-medium hover:border-fg">
                      Max
                    </button>
                  )}
                </span>
              </div>
            </div>

            <Field label="Note (optional)" placeholder="Rent, dinner…" value={memo} maxLength={60} onChange={(e) => setMemo(e.target.value)} />

            <div className="flex items-center justify-between border-t border-line pt-5">
              <span className="text-sm text-dim">
                Fee <span className={sponsor.enabled ? 'font-medium text-mint' : 'text-fg'}>{sponsor.enabled ? 'sponsored' : 'about 0.000005 SOL'}</span>
              </span>
              <Button variant="primary" type="submit" why={why}>
                Review <ArrowRight className="size-4" />
              </Button>
            </div>
          </form>
        </Panel>

        <div className="space-y-5">
          <Panel label="Limits">
            <div className="grid grid-cols-2 divide-x divide-line">
              <div className="p-5">
                <p className="micro">Per transfer</p>
                <p className="mt-1 font-display text-xl font-semibold">{fmtUsd(perTx, 0)} USDC</p>
              </div>
              <div className="p-5">
                <p className="micro">Per day</p>
                <p className="mt-1 font-display text-xl font-semibold">{fmtUsd(daily, 0)} USDC</p>
              </div>
            </div>
          </Panel>
          {contacts.length > 0 && (
            <Panel label="Contacts">
              <ul className="divide-y divide-line">
                {contacts.slice(0, 6).map((c) => (
                  <li key={c.id}>
                    <button onClick={() => setTo(c.address)} className={cx('flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-raise', to === c.address && 'bg-acid/15')}>
                      <span className="grid size-8 place-items-center rounded-full bg-acid font-display text-sm font-bold text-on-acid">{c.name[0]?.toUpperCase()}</span>
                      <span className="flex-1 text-sm font-medium">{c.name}</span>
                      <span className="font-mono text-[11px] text-dim">{short(c.address, 5)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Panel label="Guardians">
            {guardians.length === 0 ? (
              <p className="flex items-center gap-3 px-5 py-4 text-sm text-dim">
                <Users className="size-4" /> Guardians you add show up here for quick sends.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {guardians.map((g) => (
                  <li key={g.id}>
                    <button onClick={() => setTo(g.address)} className={cx('flex w-full items-center justify-between px-5 py-3 text-left hover:bg-raise', to === g.address && 'bg-raise')}>
                      <span className="text-sm">{g.label}</span>
                      <span className="font-mono text-[11px] text-dim">{short(g.address, 5)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  )
}
