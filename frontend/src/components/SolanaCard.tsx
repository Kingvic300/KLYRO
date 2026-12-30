/** The wallet's own Solana account inside Receive: make it from the passkey, receive SOL, USDC and USDT, and send them. */
import { useCallback, useEffect, useState } from 'react'
import { ArrowUpRight, Check, Info, ShieldCheck, Smartphone } from 'lucide-react'
import { Link } from 'react-router-dom'
import { btcDevice, PrfUnsupported } from '../lib/btc'
import { explainPasskeyError } from '../lib/passkey'
import { makeSolWallet } from '../lib/sol'
import { parseSolAddress, toSolUnits, type SolAsset } from '../lib/solTx'
import { rememberOwnSolana } from '../lib/solanaWallet'
import { myAddress, sol, StellarError, type SolWallet } from '../lib/stellar'
import { useStore } from '../lib/store'
import { AmountPad, Money } from './Money'
import { ProtectFirst } from './ProtectFirst'
import { QrCode } from './QrCode'
import { FromChips } from './SendCard'
import { SolPay, solCoins, type SolCoin } from './SolPay'
import { Spin } from './Spin'
import { toast } from './Toast'
import { Button, CopyText, Field, Panel, SkeletonPanel } from './ui'

const reason = (e: unknown) => (e instanceof PrfUnsupported || e instanceof StellarError ? e.message : e instanceof Error && ['NotAllowedError', 'AbortError'].includes(e.name) ? explainPasskeyError(e).title : (e as Error).message)

/** `onMade`: what to do with a wallet just made, where the card is only there to make one. */
export function SolanaCard({ onMade }: { onMade?: () => void } = {}) {
  const account = useStore((s) => s.account)!
  const wallet = myAddress() ?? ''
  const [w, setW] = useState<SolWallet | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const device = btcDevice()
  const load = useCallback(() => {
    sol.get(wallet).then((r) => (setW(r), setError('')), (e: Error) => setError(e.message))
  }, [wallet])
  useEffect(load, [load])
  // A deposit shows up on its own.
  useEffect(() => {
    if (!w?.address) return
    const t = setInterval(() => !document.hidden && load(), 20_000)
    return () => clearInterval(t)
  }, [w?.address, load])
  // On a computer the wallet is made on the phone that scanned the code: watch for it, then carry on here.
  const waiting = !!w?.enabled && !w.address && !device.ok
  useEffect(() => {
    if (!waiting) return
    let live = true
    const look = () =>
      !document.hidden &&
      sol.get(wallet).then((r) => {
        if (!live || !r.address) return
        live = false
        rememberOwnSolana(wallet, r.address)
        setW(r)
        toast.success('Solana wallet ready', 'Made on your phone.')
        onMade?.()
      }, () => {})
    const t = setInterval(look, 4_000)
    document.addEventListener('visibilitychange', look)
    return () => {
      live = false
      clearInterval(t)
      document.removeEventListener('visibilitychange', look)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, wallet])

  const make = async () => {
    setBusy(true)
    setError('')
    try {
      const made = await makeSolWallet(wallet, account.passkey)
      setW(made)
      if (made.address) rememberOwnSolana(wallet, made.address)
      toast.success('Solana wallet ready', onMade ? 'You can buy SOL into it now.' : 'Your Solana address is below.')
      onMade?.()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }

  if (!w) return error ? <Panel label="Solana"><p className="p-5 text-sm text-dim">{error}</p></Panel> : <SkeletonPanel />
  if (!w.enabled) return <Panel label="Solana"><p className="p-5 text-sm text-dim">{w.reason ?? 'Solana is not available yet.'}</p></Panel>
  if (!w.address)
    return (
      <Panel label="Make your Solana wallet">
        <div className="space-y-4 p-5">
          <ul className="space-y-3 text-sm">
            <li className="flex gap-3"><Smartphone className="mt-0.5 size-5 shrink-0 text-dim" /><span>Hold SOL, USDC and USDT on Solana at your own address. Made on your phone, with your fingerprint or face.</span></li>
            <li className="flex gap-3"><ShieldCheck className="mt-0.5 size-5 shrink-0 text-dim" /><span>Klyro stores only the address, never the key. It opens with the same key as your Bitcoin wallet, which is made too if you have none.</span></li>
            <li className="flex gap-3"><Info className="mt-0.5 size-5 shrink-0 text-dim" /><span>If you lose this phone, only a backup device or a recovery code that covers Bitcoin brings this money back. <Link to="/app/security/recovery" className="underline underline-offset-2">Make a code</Link> after this.</span></li>
          </ul>
          {!device.ok ? (
            <div className="flex flex-col items-center gap-3 sm:flex-row sm:gap-5">
              <QrCode url={`${location.origin}/app/receive?net=sol`} scanLine={false} />
              <div className="space-y-2 text-sm text-dim">
                <p>Scan this with your phone camera. On the phone, sign in to this same account and tap Make my Solana wallet.</p>
                <p className="flex items-center gap-2"><Spin className="size-4" /> Waiting for your phone. This page moves on by itself.</p>
              </div>
            </div>
          ) : (
            <Button variant="primary" className="w-full" disabled={busy} onClick={make}>
              {busy ? <><Spin className="size-4" /> Waiting for your fingerprint or face…</> : 'Make my Solana wallet'}
            </Button>
          )}
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        </div>
      </Panel>
    )

  const coins = solCoins(w)
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <ProtectFirst network="Solana" />
      {sending ? (
        <SolSend from={w.address} coins={coins} onDone={() => (setSending(false), load())} />
      ) : (
        <Panel label="Balance">
          <div className="space-y-3 p-5">
            {(['SOL', 'USDC', 'USDT'] as const).map((a) => (
              <p key={a} className="font-display text-2xl font-semibold tabular-nums"><Money amount={coins.find((c) => c.asset === a)?.balance ?? '0'} symbol={a} /></p>
            ))}
            {w.balanceKnown === false && <p className="text-sm text-dim">The balance could not be read just now. Try again in a moment.</p>}
            {coins.length > 0 && (device.ok ? (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button variant="primary" onClick={() => setSending(true)}><ArrowUpRight className="size-4" /> Send</Button>
                <Link to="/app/cash-out" className="inline-flex h-11 items-center rounded-full border border-line px-5 text-sm font-medium">Cash out to naira</Link>
              </div>
            ) : (
              <p className="text-sm text-dim">To send, open Klyro on your phone: the key is made there from your fingerprint or face.</p>
            ))}
            {coins.some((c) => c.asset !== 'SOL') && !coins.some((c) => c.asset === 'SOL') && <p className="text-sm text-warn">Solana's fee is paid in SOL. Receive a little SOL here before you send your {coins.map((c) => c.asset).join(' or ')}.</p>}
          </div>
        </Panel>
      )}
      <Panel label="Receive on Solana">
        <div className="flex flex-col items-center gap-4 p-5">
          <QrCode url={w.address} scanLine={false} />
          <CopyText value={w.address} display={w.address} className="max-w-full text-center text-sm [overflow-wrap:anywhere]" />
          <p className="text-center text-sm text-dim">Send only SOL, USDC or USDT, on the Solana network, to this address. Klyro cannot show or send other tokens sent here.</p>
        </div>
      </Panel>
    </div>
  )
}

function SolSend({ from, coins, onDone }: { from: string; coins: SolCoin[]; onDone: () => void }) {
  const [asset, setAsset] = useState<SolAsset>(coins[0]!.asset)
  const [amount, setAmount] = useState('')
  const [all, setAll] = useState(false)
  const [to, setTo] = useState('')
  const [review, setReview] = useState(false)
  const [sent, setSent] = useState<{ id: string; state: 'done' | 'pending'; amount: string } | null>(null)
  const coin = coins.find((c) => c.asset === asset) ?? coins[0]!
  const dest = parseSolAddress(to)
  const units = toSolUnits(amount, asset)
  const why = !all && !units ? 'Enter an amount.' : !to.trim() ? 'Enter their Solana address.' : !dest ? 'That is not a Solana wallet address.' : dest === from ? 'That is your own address.' : null
  if (sent)
    return (
      <Panel label="Sent">
        <div className="space-y-3 p-5">
          <p className="flex items-center gap-2 font-medium"><Check className="size-5 text-mint" /> <Money amount={sent.amount} symbol={asset} /> {sent.state === 'done' ? 'sent' : 'is on its way'}</p>
          {sent.state === 'pending' && <p className="text-sm text-dim">Solana has not confirmed it yet. Check the transaction before you send again.</p>}
          <a className="block break-all text-sm underline" href={`https://solscan.io/tx/${sent.id}`} target="_blank" rel="noreferrer">View transaction {sent.id.slice(0, 12)}…</a>
          <Button className="w-full" onClick={onDone}>Done</Button>
        </div>
      </Panel>
    )
  if (review) return <SolPay from={from} to={dest!} asset={asset} amount={all ? null : amount} onCancel={() => setReview(false)} onSent={(id, state, n) => setSent({ id, state, amount: n })} />
  return (
    <Panel label="Send on Solana">
      <div className="space-y-4 p-5">
        <FromChips value={asset} onChange={(k) => (setAsset(k as SolAsset), setAmount(''), setAll(false))} coins={coins.map((c) => ({ key: c.asset, symbol: c.asset, network: 'Solana', balance: c.balance }))} />
        <div>
          {all ? <p className="font-display text-3xl font-semibold">Everything</p> : <AmountPad asset={asset} value={amount} onChange={setAmount} have={coin.balance} most={coin.most} />}
          <button type="button" className="mt-1.5 text-sm text-dim underline underline-offset-4 hover:text-fg" onClick={() => setAll((v) => !v)}>{all ? 'Type an amount instead' : `Send all my ${asset}`}</button>
        </div>
        <Field label="To address" placeholder="Solana address" value={to} onChange={(e) => setTo(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        <Button variant="primary" className="w-full" disabled={!!why} why={why} onClick={() => setReview(true)}><ArrowUpRight className="size-4" /> Review</Button>
        <Button className="w-full" onClick={onDone}>Cancel</Button>
      </div>
    </Panel>
  )
}
