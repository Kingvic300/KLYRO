/** Paying from the wallet's own Solana account: the fee, then one approval on this device. Used by Send and by a cash-out. */
import { useCallback, useEffect, useState } from 'react'
import { btcDevice } from '../lib/btc'
import { explainPasskeyError } from '../lib/passkey'
import { sendSol } from '../lib/sol'
import { planSol, SOL_DECIMALS, solText, toSolUnits, unitsText, type SolAsset, type SolInfo } from '../lib/solTx'
import { myAddress, sol, type SolWallet } from '../lib/stellar'
import { useStore } from '../lib/store'
import { Money } from './Money'
import { Spin } from './Spin'
import { Button, Panel, SkeletonLines } from './ui'

export interface SolCoin {
  address: string
  asset: SolAsset
  balance: string
  /** What can be spent after the fee, as text. */
  most: string
}
/** Left out of "Max": the fee and the least a Solana account must hold, or all of it goes with "Send everything". */
const KEEP = 1_000_000n

export function solCoins(w: SolWallet | null): SolCoin[] {
  if (!w?.address) return []
  const lamports = BigInt(w.sol)
  const out: SolCoin[] = []
  if (lamports > 0n) out.push({ address: w.address, asset: 'SOL', balance: solText(lamports), most: solText(lamports > KEEP ? lamports - KEEP : 0n) })
  for (const [asset, units] of [['USDC', BigInt(w.usdc)], ['USDT', BigInt(w.usdt ?? 0)]] as const)
    if (units > 0n) out.push({ address: w.address, asset, balance: unitsText(units, 6), most: unitsText(units, 6) })
  return out
}
/** What the wallet holds on Solana, when it has an account there. */
export const useSolCoins = (): SolCoin[] => useSolWallet().coins

/** SOL a payment in USDC or USDT may need: the fee, opening the other side's account, and the least this one must keep. */
const FEE_ROOM = 2_000_000n
/** What a payment to a new address there costs, in SOL. Close enough to compare ways to pay; the review has the exact fee. */
export const SOL_PAY_COST = 0.001

/** The same coins. `ready`: this device can sign there and there is SOL for the fee, so Klyro may pick it unasked. */
export function useSolWallet() {
  const [w, setW] = useState<SolWallet | null>(null)
  const reload = useCallback(() => {
    const wallet = myAddress()
    if (wallet) sol.get(wallet).then(setW, () => {})
  }, [])
  useEffect(reload, [reload])
  return { coins: solCoins(w), address: w?.address ?? null, ready: !!w?.address && btcDevice().ok && BigInt(w.sol) >= FEE_ROOM, reload }
}

/** `amount` null: everything. `forWhom`: a line saying where it goes, instead of only the address. */
export function SolPay({ from, to, asset, amount, forWhom, onSent, onCancel }: { from: string; to: string; asset: SolAsset; amount: string | null; forWhom?: string; onSent: (id: string, state: 'done' | 'pending', sent: string) => void; onCancel: () => void }) {
  const wallet = myAddress()!
  const account = useStore((s) => s.account)!
  const [info, setInfo] = useState<SolInfo | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'' | 'sign' | 'send'>('')
  const [tries, setTries] = useState(0)
  const device = btcDevice()
  useEffect(() => {
    let live = true
    sol.sendInfo(wallet, to).then((i) => live && setInfo(i), (e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [wallet, to, tries])

  let plan: ReturnType<typeof planSol> | null = null
  let problem = ''
  if (info)
    try {
      const units = amount === null ? null : toSolUnits(amount, asset)
      if (amount !== null && units === null) throw new Error('Enter an amount.')
      if (info.address !== from) throw new Error('The wallet did not match. Nothing was sent.')
      if (!info.to?.plain) throw new Error('That address belongs to a program or a token account. Ask for their wallet address.')
      plan = planSol(info, asset, units)
    } catch (e) {
      problem = (e as Error).message
    }
  const confirm = async () => {
    if (!plan) return
    setBusy('sign')
    setError('')
    try {
      // The network's marker lasts about a minute: a fresh one, and the same plan or a stop.
      const now = await sol.sendInfo(wallet, to)
      const again = planSol(now, asset, plan.units)
      if (again.network + again.opening + again.klyro > plan.network + plan.opening + plan.klyro) {
        setInfo(now)
        throw new Error('The fee changed. Check it and confirm again.')
      }
      const r = await sendSol(wallet, account.passkey, now, again, to, () => setBusy('send'))
      onSent(r.id, r.state, unitsText(again.units, SOL_DECIMALS[asset]))
    } catch (e) {
      const cancelled = e instanceof Error && ['NotAllowedError', 'AbortError'].includes(e.name)
      setError(cancelled ? explainPasskeyError(e).title : e instanceof Error ? e.message : 'Could not send.')
      setTries((n) => n + 1)
    } finally {
      setBusy('')
    }
  }
  const row = (k: string, v: bigint, symbol: SolAsset = 'SOL') => (
    <div className="flex justify-between gap-4">
      <dt className="text-dim">{k}</dt>
      <dd className="text-right tabular-nums"><Money amount={unitsText(v, SOL_DECIMALS[symbol])} symbol={symbol} /></dd>
    </div>
  )
  const say = error || problem || (!device.ok ? `The Solana wallet opens on a phone or tablet. ${device.fix}` : '')
  return (
    <Panel label="Review">
      <div className="space-y-4 p-5 text-sm">
        {forWhom && <p>{forWhom}</p>}
        <dl className="space-y-3">
          <div><dt className="micro">To, on Solana</dt><dd className="font-mono break-all">{to}</dd></div>
          {plan ? (
            <>
              {/* Going through a swap, what arrives is the figure in `forWhom`, not what leaves here. */}
              {row(forWhom ? 'You send' : 'They receive', plan.units, asset)}
              {row('Network fee', plan.network)}
              {plan.opening > 0n && row(forWhom ? `Opening the ${asset} account there` : `Opening their ${asset} account`, plan.opening)}
              {plan.klyro > 0n && row('Klyro fee', plan.klyro)}
            </>
          ) : (
            !say && <SkeletonLines lines={3} />
          )}
        </dl>
        <p className="text-xs text-warn">Once sent, this can't be cancelled. Your Klyro spending limits do not apply to Solana.</p>
        {say && <p role="alert" className="text-bad">{say}</p>}
        <Button variant="primary" className="w-full" disabled={!!busy || !plan || !device.ok} onClick={confirm}>
          {busy ? <><Spin className="size-4" /> {busy === 'sign' ? 'Waiting for your fingerprint or face…' : 'Sending…'}</> : 'Confirm'}
        </Button>
        <Button className="w-full" disabled={!!busy} onClick={onCancel}>Cancel</Button>
      </div>
    </Panel>
  )
}
