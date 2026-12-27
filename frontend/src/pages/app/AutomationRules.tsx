/**
 * Rules: "when X happens, send to Y". Each runs on its own session key, fixed by the account
 * contract to one token, one recipient and a total until it expires, so Klyro's servers can never
 * send anywhere else or more than the owner approved here.
 */
import { Busy } from '../../components/Spin'
import { AmountField, useMoney } from '../../components/Money'
import { useEffect, useState } from 'react'
import { ArrowDownToLine, Pause, PiggyBank, TrendingUp, Zap } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { SignInPrompt, usePrivate } from '../../components/StellarGate'
import { Button, Empty, Field, Panel, Segmented, ago, until } from '../../components/ui'
import { toast } from '../../components/Toast'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { AssetPicker } from '../../components/AssetPicker'
import { useStore } from '../../lib/store'
import { ensureSignedIn, market, newStellarSessionKey, short, stellar, type Asset, type AutomationInput, type AutomationRule } from '../../lib/stellar'
import { usePayee } from '../../lib/automation'

type Kind = AutomationInput['kind']
const KINDS: { value: Kind; label: string }[] = [
  { value: 'split_incoming', label: 'Split income' },
  { value: 'sweep_above', label: 'Cap balance' },
  { value: 'price_trigger', label: 'At a price' },
]
const ICON: Record<Kind, typeof Zap> = {
  split_incoming: ArrowDownToLine,
  sweep_above: PiggyBank,
  price_trigger: TrendingUp,
}
const decimal = (v: string) => v.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1')
const okAmount = (v: string) => /^\d{1,15}(\.\d{1,7})?$/.test(v) && Number(v) > 0

export function Rules() {
  const address = useStore((s) => s.stellar!.address)
  const list = usePrivate((a) => stellar.automations(a))
  const [kind, setKind] = useState<Kind>('split_incoming')
  const [to, setTo] = useState('')
  const [label, setLabel] = useState('')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [percent, setPercent] = useState('10')
  const [keep, setKeep] = useState('')
  const [priceOp, setPriceOp] = useState<'above' | 'below'>('above')
  const [priceUsd, setPriceUsd] = useState('')
  const [amount, setAmount] = useState('')
  const [limit, setLimit] = useState('')
  const [days, setDays] = useState('30')
  const [busy, setBusy] = useState(false)
  const [xlm, setXlm] = useState<number | null>(null)
  const { payee, error: payeeError } = usePayee(to)
  const money = useMoney()

  useEffect(() => {
    if (kind !== 'price_trigger') return
    market.prices(['stellar']).then(
      (p) => setXlm(p.stellar?.usd ?? null),
      () => {},
    )
  }, [kind])

  // A price rule sends one fixed amount, so that is its whole limit.
  const cap = kind === 'price_trigger' ? amount : limit
  const nDays = Number(days)
  const specOk = kind === 'split_incoming' ? Number(percent) > 0 && Number(percent) <= 100 : kind === 'sweep_above' ? /^\d{1,15}(\.\d{1,7})?$/.test(keep) : Number(priceUsd) > 0 && okAmount(amount)
  const ready = !!payee && specOk && okAmount(cap) && nDays >= 1 && nDays <= 30

  const input = (): AutomationInput =>
    kind === 'split_incoming' ? { kind, percent: Number(percent) } : kind === 'sweep_above' ? { kind, keep } : { kind, priceOp, priceUsd: Number(priceUsd), amount }

  const sentence =
    kind === 'split_incoming'
      ? `Each time someone pays you ${asset}, send ${Number(percent) || 0}% of it`
      : kind === 'sweep_above'
        ? `Whenever your ${asset} is over ${money(keep || '0', asset)}, send the extra`
        : `Once XLM is ${priceOp} $${priceUsd || '0'}, send ${money(amount || '0', asset)}`

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel label="New rule" aside={<Zap className="size-3.5 text-dim" />}>
        <div className="space-y-4 p-5">
          <Segmented value={kind} options={KINDS} onChange={setKind} />
          <div className="grid grid-cols-[1fr_auto] items-start gap-2">
            {kind === 'split_incoming' && (
              <Field
                label="Percent of each payment"
                inputMode="decimal"
                value={percent}
                onChange={(e) => setPercent(decimal(e.target.value))}
              />
            )}
            {kind === 'sweep_above' && (
              <AmountField label="Keep up to" asset={asset} placeholder="100" value={keep} onChange={setKeep} />
            )}
            {kind === 'price_trigger' && <AmountField label="Send" asset={asset} placeholder="50" value={amount} onChange={setAmount} />}
            <AssetPicker value={asset} onChange={setAsset} className="mt-6 h-10 px-4" />
          </div>
          {kind === 'split_incoming' && <p className="-mt-2 text-xs text-dim">Only payments from other people are split: never swaps, refunds, dollars you buy, or money from the recipient.</p>}
          {kind === 'sweep_above' && <p className="-mt-2 text-xs text-dim">Checked every 10 minutes; anything over this goes to the recipient.</p>}
          {kind === 'price_trigger' && (
            <div className="space-y-2">
              <Segmented
                value={priceOp}
                options={[
                  { value: 'above', label: 'XLM rises to' },
                  { value: 'below', label: 'XLM falls to' },
                ]}
                onChange={setPriceOp}
              />
              <Field
                label="Price in dollars"
                inputMode="decimal"
                placeholder={xlm ? xlm.toFixed(4) : '0.50'}
                value={priceUsd}
                onChange={(e) => setPriceUsd(decimal(e.target.value))}
                hint={xlm ? `XLM is $${xlm.toFixed(4)} now.` : undefined}
              />
            </div>
          )}
          <Field
            label="To"
            placeholder="Klyro ID, phone or address"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            hint={payeeError ? <span className="text-bad">{payeeError}</span> : payee ? `Sends to ${payee.name ? `${payee.name}, ` : ''}${short(payee.address)}` : undefined}
          />
          <Field label="Name" placeholder="Savings, tithe, rent fund" value={label} onChange={(e) => setLabel(e.target.value)} />
          <div className="grid gap-3 sm:grid-cols-2">
            {kind !== 'price_trigger' && <AmountField label="Send at most" asset={asset} placeholder="200" value={limit} onChange={setLimit} />}
            <Field label="Days (max 30)" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          </div>
          <p className="text-xs text-dim">
            {sentence}
            {payee ? ` to ${payee.name ?? short(payee.address)}` : ''}. {kind === 'price_trigger' ? 'It runs once, then turns off.' : `It stops after ${money(cap || '0', asset)} in total.`} After{' '}
            {days || '0'} days the key expires on its own.
          </p>
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || !ready}
            onClick={async () => {
              if (!payee || !ready) return
              const k = newStellarSessionKey()
              setBusy(true)
              try {
                const ok = await reviewStellar({
                  type: 'create_session',
                  sessionKey: k.publicKey,
                  asset,
                  limit: cap,
                  expiresAt: Math.floor(Date.now() / 1000) + nDays * 86_400 - 60,
                  recipient: payee.address,
                  label: label || payee.name || 'Automation',
                })
                if (!ok) return
                await ensureSignedIn()
                await stellar.createAutomation(address, {
                  ...input(),
                  to: payee.address,
                  asset,
                  label: label || payee.name || undefined,
                  sessionSecret: k.secret,
                })
                toast.success('Rule on', kind === 'price_trigger' ? 'It checks the price every few minutes.' : 'It checks every few minutes.')
                setTo('')
                setLabel('')
                setLimit('')
                setAmount('')
                list.reload()
              } catch (e) {
                toast.error('Rule not saved', (e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? <Busy>Turning on…</Busy> : 'Review and turn on'}
          </Button>
        </div>
      </Panel>
      <Panel label="Rules">
        {list.needsSignIn ? (
          <SignInPrompt onSignIn={list.signIn} what="your rules" />
        ) : !list.data?.items.length ? (
          <Empty icon={<Zap className="size-5" />} title="No rules yet">
            Split what comes in, keep your balance at a level, or pay when XLM reaches a price.
          </Empty>
        ) : (
          <>
            <ul className="divide-y divide-line">
              {list.data.items.map((r) => (
                <RuleRow
                  key={r.id}
                  r={r}
                  onStop={async () => {
                    await stellar.stopAutomation(address, r.id)
                    await reviewStellar({
                      type: 'revoke_session',
                      sessionKey: r.sessionKey,
                    })
                    list.reload()
                  }}
                />
              ))}
            </ul>
            {list.data.runs.length > 0 && (
              <div className="border-t border-line px-5 py-3">
                <p className="mb-2 text-xs font-medium text-faint">Recent runs</p>
                <ul className="space-y-1.5">
                  {list.data.runs.slice(0, 8).map((x, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 text-xs">
                      <span className="min-w-0 truncate text-dim">
                        {list.data!.items.find((r) => r.id === x.ruleId)?.label ?? 'Rule'}, {ago(new Date(x.at).getTime())}
                        {x.error && <span className="text-bad">, {x.error}</span>}
                      </span>
                      <span className={`shrink-0 font-mono ${x.status === 'sent' ? 'text-fg' : 'text-faint line-through'}`}>−{x.amount}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </Panel>
    </div>
  )
}

function RuleRow({ r, onStop }: { r: AutomationRule; onStop: () => Promise<void> }) {
  const Icon = ICON[r.kind]
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  return (
    <li className="flex items-center justify-between gap-3 px-5 py-3">
      <div className="flex min-w-0 items-start gap-3">
        <span className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-full ${r.active ? 'bg-acid/15 text-acid-ink' : 'bg-raise text-faint'}`}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 text-sm">
          <p className={r.active ? '' : 'text-dim'}>{r.summary}</p>
          <p className="text-xs text-dim">
            {r.active ? `On, key ends ${until(new Date(r.endsAt).getTime())}` : 'Off'}, {r.runs} sent
            {r.lastError && <span className="text-bad">, {r.lastError}</span>}
          </p>
        </div>
      </div>
      {r.active && (
        <Button
          variant="danger"
          className="h-8 shrink-0 px-3 text-xs"
          onClick={() =>
            setCancelling({
              title: 'Cancel this rule?',
              what: 'Automation rule',
              note: <>{r.summary} It stops running. You then approve removing its key with your fingerprint or face.</>,
              run: onStop,
            })
          }
        >
          <Pause className="size-3.5" /> Cancel
        </Button>
      )}
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </li>
  )
}
