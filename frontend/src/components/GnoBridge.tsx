/** Moving GNOT from the wallet's Gno account to a Solana wallet over Gno's official bridge, and following each send. */
import { Approx } from './Money'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { BRIDGE_DEPOSIT, bridgeTerms, bridgeToSolana, FEE, gnotText, isSolanaWallet, toUgnot, type BridgeTerms } from '../lib/gnoChain'
import { GNO } from '../lib/gno'
import { gnoBridge, myAddress, type GnoBridgeTransfer } from '../lib/stellar'
import type { Pending } from '../pages/app/Gno'
import { toast } from './Toast'
import { TokenLogo } from './TokenLogo'
import { Button, CopyText, Field, Panel } from './ui'

const STATUS: Record<GnoBridgeTransfer['status'], string> = { sending: 'Confirming on Gno', bridging: 'On its way to Solana', arrived: 'Arrived on Solana', failed: 'Not sent' }
/** Sends signed here that the server has not confirmed it follows yet. */
const unsavedKey = (wallet: string) => `klyro.gno.bridge.${wallet}`
const unsaved = (wallet: string): string[] => {
  try {
    return JSON.parse(localStorage.getItem(unsavedKey(wallet)) ?? '[]') as string[]
  } catch {
    return []
  }
}
const keep = (wallet: string, hashes: string[]) => {
  try {
    localStorage.setItem(unsavedKey(wallet), JSON.stringify(hashes))
  } catch {
    /* storage blocked: the send is still recorded by the request that follows it */
  }
}

export function GnoBridge({ balance, canSign, review }: { balance: number | null; canSign: boolean; review: (p: Pending) => void }) {
  const wallet = myAddress()
  const [enabled, setEnabled] = useState(false)
  const [terms, setTerms] = useState<BridgeTerms | null>(null)
  const [unreadable, setUnreadable] = useState(false)
  const [items, setItems] = useState<GnoBridgeTransfer[]>([])
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const saving = useRef(false)

  const load = useCallback(async () => {
    if (!wallet || saving.current) return
    saving.current = true
    try {
      for (const hash of unsaved(wallet)) {
        await gnoBridge.record(wallet, hash)
        keep(wallet, unsaved(wallet).filter((h) => h !== hash))
      }
      setItems((await gnoBridge.list(wallet)).items)
    } catch {
      /* tried again on the next pass; what was last read stays on screen */
    } finally {
      saving.current = false
    }
  }, [wallet])

  useEffect(() => {
    if (!wallet) return
    gnoBridge.config().then((c) => setEnabled(c.enabled), () => {})
    void load()
    const t = setInterval(() => !document.hidden && void load(), 20_000)
    return () => clearInterval(t)
  }, [wallet, load])
  useEffect(() => {
    if (!enabled) return
    const read = () => bridgeTerms(GNO).then((t) => (setTerms(t), setUnreadable(false)), () => setUnreadable(true))
    void read()
    const t = setInterval(() => !document.hidden && void read(), 60_000)
    return () => clearInterval(t)
  }, [enabled])

  if (!wallet || (!enabled && !items.length)) return null

  const submit = () => {
    if (!terms) return
    const dest = to.trim()
    const ugnot = toUgnot(amount)
    if (!isSolanaWallet(dest)) return setError('That is not a Solana wallet address.')
    if (!ugnot) return setError('Enter an amount, with at most 6 decimals.')
    if (ugnot < terms.minimum) return setError(`The bridge takes at least ${gnotText(terms.minimum)} GNOT.`)
    if (ugnot > terms.maximum) return setError(`The bridge takes at most ${gnotText(terms.maximum)} GNOT at a time.`)
    const most = ugnot + terms.fee + FEE.bridge + BRIDGE_DEPOSIT
    if (balance !== null && most > balance) return setError(`You need up to ${gnotText(most)} GNOT for this, with the fees.`)
    setError('')
    review({
      title: `Send ${gnotText(ugnot)} GNOT to Solana`,
      lines: [
        ['To, on Solana', dest],
        ['Arrives', `${gnotText(ugnot)} GNOT on Solana, usually within minutes. After a change of Gno's validators it can take 7 days.`],
        ['Bridge fee', `${gnotText(terms.fee)} GNOT`],
        ['Network fee', `${gnotText(FEE.bridge)} GNOT, plus a storage deposit of at most ${gnotText(BRIDGE_DEPOSIT)} GNOT`],
        ['Before you confirm', 'Use a wallet you control, not an exchange address. This cannot be undone. The bridge is run by Gno, not Klyro, and is still in its testing phase.'],
      ],
      run: async (key) => {
        const signed = (hash: string) => keep(wallet, [...unsaved(wallet), hash])
        try {
          await bridgeToSolana(GNO, key, dest, ugnot, terms, signed)
        } finally {
          // Also after a lost answer: the server finds out on Gno whether it went through.
          void load()
        }
        toast.success('GNOT sent to the bridge', `${gnotText(ugnot)} GNOT is on its way to Solana.`)
      },
    })
  }

  return (
    <Panel label="Send GNOT to Solana">
      <div className="space-y-4 p-5">
        {enabled && (
          <>
            <p className="flex items-center gap-2 text-sm"><TokenLogo symbol="GNOT" className="size-6" /> Gno <ArrowRight className="size-4 text-dim" /> <TokenLogo symbol="SOL" className="size-6" /> Solana</p>
            {!terms ? (
              <p className="text-sm text-dim">{unreadable ? 'The bridge could not be read just now.' : 'Reading the bridge…'}</p>
            ) : terms.paused ? (
              <p role="status" className="text-sm text-warn">The bridge is not taking sends right now. Its guardians paused it, and only they can open it again. This page updates by itself.</p>
            ) : !canSign ? (
              <p className="text-sm text-dim">Open Klyro on your phone to send.</p>
            ) : (
              <>
                <Field label="To Solana wallet" placeholder="Solana address" value={to} onChange={(e) => setTo(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
                <Field label="Amount (GNOT)" placeholder={gnotText(terms.minimum)} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                    <Approx amount={amount} symbol="GNOT" />
                <p className="text-sm text-dim">Bridge fee {gnotText(terms.fee)} GNOT. GNOT on Solana cannot be swapped to USDC yet.</p>
                {error && <p role="alert" className="text-sm text-bad">{error}</p>}
                <Button className="w-full" onClick={submit} disabled={!to || !amount}>Review</Button>
              </>
            )}
          </>
        )}
        {items.length > 0 && (
          <ul className="divide-y divide-line">
            {items.map((i) => (
              <li key={i.id} className="space-y-1 py-3 text-sm">
                <p className="flex items-center gap-2 font-medium"><TokenLogo symbol="GNOT" className="size-5" /> {i.amount ? `${gnotText(Number(i.amount))} GNOT` : 'GNOT'} <span className={i.status === 'failed' ? 'text-bad' : 'text-dim'}>{STATUS[i.status]}</span></p>
                {i.recipient && <p className="break-all text-dim">To {i.recipient}</p>}
                {i.error && <p className="text-dim">{i.error}</p>}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <CopyText value={i.messageId ?? i.gnoTx} display={i.messageId ? 'Copy bridge id' : 'Copy transaction hash'} />
                  {i.status === 'bridging' && <a href="https://bridge.gno.world/status" target="_blank" rel="noreferrer" className="underline underline-offset-4">Bridge status</a>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}
