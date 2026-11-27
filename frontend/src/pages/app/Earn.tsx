import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { Loader2, TrendingUp } from 'lucide-react'
import { approve } from '../../components/Approval'
import { Button, Field, PageHead, Panel, cx } from '../../components/ui'
import { short } from '../../lib/bytes'
import { useBalance } from '../../lib/hooks'
import { stakePlan } from '../../lib/plan'
import { fmtSol, getEpochInfo, getValidators, type Validator } from '../../lib/solana'
import { useStore } from '../../lib/store'

export default function Earn() {
  const account = useStore((s) => s.account)!
  const { lamports } = useBalance(account.vault)
  const [vals, setVals] = useState<Validator[] | null>(null)
  const [epoch, setEpoch] = useState<{ epoch: number; pct: number } | null>(null)
  const [pick, setPick] = useState<string | null>(null)
  const [amount, setAmount] = useState('1')

  useEffect(() => {
    getValidators().then((v) => setVals(v.slice(0, 12))).catch(() => setVals([]))
    getEpochInfo().then((e) => setEpoch({ epoch: e.epoch, pct: e.slotIndex / e.slotsInEpoch })).catch(() => {})
  }, [])

  const total = vals?.reduce((n, v) => n + v.activatedStake, 0) ?? 0

  return (
    <>
      <PageHead title="Earn">Stake SOL with a devnet validator. Rewards are paid each epoch, minus the validator’s commission.</PageHead>
      <div className="grid gap-5 lg:grid-cols-[1fr_minmax(0,360px)]">
        <Panel label="Validators by stake">
          {!vals ? (
            <div className="grid place-items-center p-12 text-dim">
              <Loader2 className="size-5 animate-spin" />
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {vals.map((v, i) => (
                <motion.li key={v.votePubkey} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.03 }}>
                  <button onClick={() => setPick(v.votePubkey)} className={cx('flex w-full items-center gap-4 px-5 py-3 text-left transition-colors', pick === v.votePubkey ? 'bg-acid/15' : 'hover:bg-raise')}>
                    <span className="w-6 text-sm text-faint">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-sm">{short(v.votePubkey, 8)}</span>
                      <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-line">
                        <motion.span initial={{ width: 0 }} animate={{ width: `${(v.activatedStake / total) * 100 * 3}%` }} transition={{ duration: 1, delay: 0.2 + i * 0.03 }} className="block h-full max-w-full rounded-full bg-acid" />
                      </span>
                    </span>
                    <span className="text-right text-sm">
                      <span className="block font-medium">{fmtSol(v.activatedStake, 0)} SOL</span>
                      <span className="block text-dim">{v.commission}% commission</span>
                    </span>
                  </button>
                </motion.li>
              ))}
            </ul>
          )}
        </Panel>
        <div className="space-y-5">
          {epoch && (
            <Panel label={`Epoch ${epoch.epoch}`}>
              <div className="p-5">
                <div className="h-2 overflow-hidden rounded-full bg-line">
                  <motion.div initial={{ width: 0 }} animate={{ width: `${epoch.pct * 100}%` }} transition={{ duration: 1.2 }} className="h-full rounded-full bg-acid" />
                </div>
                <p className="mt-2 text-sm text-dim">{Math.round(epoch.pct * 100)}% through. New stake activates when it ends.</p>
              </div>
            </Panel>
          )}
          <Panel label="Stake">
            <form
              className="space-y-4 p-5"
              onSubmit={(e) => {
                e.preventDefault()
                if (pick) approve(stakePlan(pick, Number(amount), lamports))
              }}
            >
              <p className="text-sm text-dim">{pick ? <>Validator <span className="font-mono text-fg">{short(pick, 6)}</span></> : 'Pick a validator from the list.'}</p>
              <Field label="Amount" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="SOL" inputMode="decimal" />
              <Button variant="primary" type="submit" disabled={!pick || !(Number(amount) > 0)} className="w-full">
                <TrendingUp className="size-4" /> Review stake
              </Button>
            </form>
          </Panel>
        </div>
      </div>
    </>
  )
}
