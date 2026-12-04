import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import { AlertTriangle, CheckCircle2, Gift, Loader2, ReceiptText } from 'lucide-react'
import { Mark } from '../components/Logo'
import { Button, Field } from '../components/ui'
import { claim, claimStatus, readClaimFragment, type ClaimStatus } from '../lib/claim'
import { isStellarAddress, looksLikeUsername, sessionPublicKey, short, usernames, type Sent } from '../lib/stellar'
import { useStore } from '../lib/store'
import { ErrorToast } from '../components/Toast'

export const PENDING_CLAIM = 'klyro.pendingClaim'

/** Public page for a claim link (/claim#a=…&k=…): the first person to claim gets the money. */
export default function Claim() {
  const link = readClaimFragment(location.hash)
  const mine = useStore((s) => s.stellar?.address ?? null)
  const hasWallet = useStore((s) => !!s.account)
  const nav = useNavigate()
  const [status, setStatus] = useState<ClaimStatus | null>(null)
  const [error, setError] = useState('')
  const [other, setOther] = useState(false)
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<(Sent & { amount: string; asset: string }) | null>(null)

  useEffect(() => {
    if (!link) return
    // The link is in the address bar; the pending copy is only for after making a wallet.
    localStorage.removeItem(PENDING_CLAIM)
    claimStatus(link.sender, sessionPublicKey(link.secret)).then(setStatus, (e: Error) => setError(e.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function go(dest: string) {
    if (!link) return
    setError('')
    setBusy(true)
    try {
      let address = dest.trim()
      if (!isStellarAddress(address)) {
        if (!looksLikeUsername(address)) throw new Error('Enter a Stellar address (G…, M… or C…) or a Klyro @username.')
        address = (await usernames.resolve(address)).address
      }
      setDone(await claim(link.sender, link.secret, address))
    } catch (e) {
      setError((e as Error).message)
      claimStatus(link.sender, sessionPublicKey(link.secret)).then(setStatus, () => {})
    } finally {
      setBusy(false)
    }
  }

  const makeWallet = () => {
    localStorage.setItem(PENDING_CLAIM, location.hash)
    nav('/app')
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-ink p-6">
      <div className="card w-full max-w-sm p-6 text-center">
        <Link to="/" className="mb-6 inline-flex items-center gap-2">
          <Mark className="size-7" blink={false} />
          <span className="font-display font-semibold">Klyro</span>
        </Link>
        {!link ? (
          <p className="text-sm text-bad">This link is incomplete. Ask the sender to share it again.</p>
        ) : done ? (
          <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="space-y-3">
            <CheckCircle2 className="mx-auto size-12 text-mint" />
            <p className="font-display text-2xl font-semibold">
              {done.amount} {done.asset} is yours
            </p>
            <p className="text-sm text-dim">It is in your wallet now.</p>
            <div className="flex justify-center gap-2 pt-2">
              <Link to={`/receipt/${done.hash}`}>
                <Button>
                  <ReceiptText className="size-4" /> Receipt
                </Button>
              </Link>
              {hasWallet && (
                <Link to="/app">
                  <Button variant="primary">Open wallet</Button>
                </Link>
              )}
            </div>
          </motion.div>
        ) : !status ? (
          error ? <><ErrorToast message={error} title="Claim link" /><p className="text-sm text-dim">Nothing to claim here.</p></> : <Loader2 className="mx-auto size-6 animate-spin text-dim" />
        ) : status.state !== 'open' ? (
          <div className="space-y-2">
            <Gift className="mx-auto size-10 text-faint" />
            <p className="font-display text-xl font-semibold">{status.state === 'claimed' ? 'Already claimed' : status.state === 'expired' ? 'This link has expired' : 'The sender cancelled this link'}</p>
            <p className="text-sm text-dim">{status.state === 'claimed' ? 'Someone opened this link first and took the money.' : 'The money went back to the sender’s wallet.'}</p>
          </div>
        ) : (
          <div className="space-y-4">
            <Gift className="mx-auto size-10 text-acid-ink" />
            <p className="text-sm text-dim">{short(link.sender)} sent you</p>
            <p className="font-display text-4xl font-semibold">
              {status.amount} <span className="text-dim">{status.asset}</span>
            </p>
            {link.note && <p className="text-sm">“{link.note}”</p>}
            <p className="text-xs text-dim">The first person to claim gets it. Expires {new Date(status.expiresAt * 1000).toLocaleDateString()}.</p>
            {mine && !other ? (
              <>
                <Button variant="primary" className="h-12 w-full text-base" disabled={busy} onClick={() => go(mine)}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : null} Claim to my Klyro wallet
                </Button>
                <button onClick={() => setOther(true)} className="text-xs text-dim underline underline-offset-2">
                  Send it to another address
                </button>
              </>
            ) : hasWallet && !mine ? (
              <p className="flex items-center justify-center gap-2 text-sm text-dim">
                <Loader2 className="size-4 animate-spin" /> Setting up your wallet…
              </p>
            ) : (
              <div className="space-y-3 text-left">
                {!hasWallet && (
                  <>
                    <Button variant="primary" className="h-12 w-full text-base" onClick={makeWallet}>
                      Create a free wallet and claim
                    </Button>
                    <p className="text-center text-xs text-dim">Takes a minute with Face ID or your fingerprint. No seed phrase.</p>
                    <p className="micro pt-2 text-center">Or send it to a wallet you have</p>
                  </>
                )}
                <Field label="Stellar address or Klyro @username" placeholder="G… or @tolu" value={to} onChange={(e) => setTo(e.target.value)} />
                <Button className="w-full" disabled={busy || !to.trim()} onClick={() => go(to)}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : null} Claim
                </Button>
              </div>
            )}
            {error && (
              <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-3 text-left text-sm text-warn">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}
              </p>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
