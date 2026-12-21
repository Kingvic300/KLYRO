/** Sending money as a link anyone can claim, and the links already made. */
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Gift, Link2, X } from 'lucide-react'
import { ShareButtons } from '../../components/ShareButtons'
import { reviewStellar } from '../../components/StellarReview'
import { useStellarState } from '../../components/StellarGate'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { Button, Field, Panel, cx } from '../../components/ui'
import { claimStatus, claimUrl, type ClaimStatus } from '../../lib/claim'
import { newStellarSessionKey, type Asset } from '../../lib/stellar'
import { setState, useStore, type ClaimLink } from '../../lib/store'
import { fmtNgn, useWorth } from '../../lib/worth'
import { AssetPicker } from '../../components/AssetPicker'

const DAYS = [1, 7, 30] as const
/** The contract allows 30 days; keep an hour of margin for clock drift. */
const endIn = (days: number) => Math.floor(Date.now() / 1000) + Math.min(days * 86_400, 30 * 86_400 - 3600)

/** Share text for WhatsApp and the share sheet. */
export const shareText = (what: string, url: string, note?: string | null) => `${note ? `${note}\n` : ''}${what} for you on Klyro. The first person to open this link gets it: ${url}`

/** Pay → Link: put money in a link; the first person to open it gets it. */
export function LinkMode() {
  const { address, state, reload } = useStellarState()
  const links = useStore((s) => s.claimLinks)
  const [asset, setAsset] = useState<Asset>('USDC')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [days, setDays] = useState<(typeof DAYS)[number]>(7)
  const [made, setMade] = useState<ClaimLink | null>(null)
  const worth = useWorth({ [asset]: Number(amount) || 0 })
  const balance = state?.balances[asset]

  async function create() {
    const k = newStellarSessionKey()
    const link: ClaimLink = { key: k.publicKey, secret: k.secret, asset, amount, note: note.trim() || undefined, createdAt: Date.now(), expiresAt: endIn(days) }
    const r = await reviewStellar({ type: 'create_session', sessionKey: link.key, asset, limit: amount, expiresAt: link.expiresAt, recipient: null, label: 'Claim link' })
    if (!r) return
    setState((s) => ({ ...s, claimLinks: [link, ...s.claimLinks].slice(0, 50) }))
    setMade(link)
    setAmount('')
    setNote('')
    reload()
  }

  return (
    <div className="space-y-4">
      <Panel label="Send a link" aside={<Gift className="size-3.5 text-dim" />}>
        <AnimatePresence mode="wait">
          {made && address ? (
            <motion.div key="made" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="space-y-4 p-5">
              <p className="font-display text-2xl font-semibold">
                {made.amount} {made.asset} link ready
              </p>
              <p className="text-sm text-dim">Anyone with this link can take the money, so share it only with the person it is for. Until it is claimed, the money stays in your wallet and you can cancel the link.</p>
              <p className="break-all rounded-xl bg-raise px-3.5 py-3 font-mono text-xs text-dim">{claimUrl(address, made)}</p>
              <ShareButtons url={claimUrl(address, made)} text={shareText(`${made.amount} ${made.asset}`, claimUrl(address, made), made.note)} />
              <Button variant="quiet" onClick={() => setMade(null)}>
                Make another link
              </Button>
            </motion.div>
          ) : (
            <motion.div key="form" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-4 p-5">
              <p className="text-sm text-dim">Put money in a link and send it on WhatsApp or anywhere. The first person to open it gets the money, even without a Klyro wallet. The money stays in your wallet until then.</p>
              <div className="flex items-end gap-3">
                <input data-amount
                  inputMode="decimal"
                  aria-label={`Amount in ${asset}`}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="0.00"
                  className="w-full min-w-0 bg-transparent font-display text-5xl font-semibold tracking-tight placeholder:text-faint focus:outline-none"
                />
                <AssetPicker value={asset} onChange={setAsset} className="mb-2 px-3 py-1" />
              </div>
              <p className="text-xs text-dim">
                {worth.ngn !== null && Number(amount) > 0 ? `≈ ${fmtNgn(worth.ngn)}, ` : ''}Balance {balance ?? '…'} {asset}
              </p>
              <Field label="Message (optional)" placeholder="Happy birthday!" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
              <div>
                <p className="micro mb-1.5">Expires after</p>
                <div className="flex gap-1 rounded-full bg-raise p-1">
                  {DAYS.map((d) => (
                    <button key={d} onClick={() => setDays(d)} className={cx('flex-1 rounded-full px-3 py-1.5 text-sm', days === d ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
                      {d === 1 ? '1 day' : `${d} days`}
                    </button>
                  ))}
                </div>
              </div>
              <Button variant="primary" className="h-12 w-full text-base" disabled={!(Number(amount) > 0) || (balance !== undefined && Number(amount) > Number(balance))} onClick={create}>
                <Link2 className="size-4" /> Create link
              </Button>
              {balance !== undefined && Number(amount) > Number(balance) && <p className="text-xs text-warn">That is more than your balance.</p>}
            </motion.div>
          )}
        </AnimatePresence>
      </Panel>
      {address && links.length > 0 && <MyLinks address={address} links={links} />}
    </div>
  )
}

function MyLinks({ address, links }: { address: string; links: ClaimLink[] }) {
  const [status, setStatus] = useState<Record<string, ClaimStatus | 'error'>>({})
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    for (const l of links.slice(0, 20)) claimStatus(address, l.key).then((s) => live && setStatus((m) => ({ ...m, [l.key]: s })), () => live && setStatus((m) => ({ ...m, [l.key]: 'error' })))
    return () => {
      live = false
    }
  }, [address, links])

  const [cancelling, setCancelling] = useState<Cancelling | null>(null)

  const label = (s: ClaimStatus | 'error' | undefined, l: ClaimLink) =>
    l.cancelled || s === undefined ? (l.cancelled ? 'Cancelled' : 'Checking…') : s === 'error' ? 'Status unknown' : s.state === 'open' ? `Waiting, expires ${new Date(s.expiresAt * 1000).toLocaleDateString()}` : s.state === 'claimed' ? 'Claimed' : s.state === 'expired' ? 'Expired' : 'Cancelled'

  return (
    <Panel label="Your links">
      <ul className="divide-y divide-line">
        {links.slice(0, 20).map((l) => {
          const s = status[l.key]
          const waiting = !l.cancelled && typeof s === 'object' && s.state === 'open'
          const url = claimUrl(address, l)
          return (
            <li key={l.key} className="px-5 py-3">
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {l.amount} {l.asset}
                    {l.note ? <span className="font-normal text-dim">, {l.note}</span> : null}
                  </span>
                  <span className={cx('block text-xs', typeof s === 'object' && s.state === 'claimed' ? 'text-mint' : 'text-dim')}>{label(s, l)}</span>
                </span>
                {waiting && (
                  <>
                    <button onClick={() => setOpen(open === l.key ? null : l.key)} className="rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:border-line-strong">
                      Share
                    </button>
                    <button
                      onClick={() =>
                        setCancelling({
                          title: 'Cancel this link?',
                          what: `${l.amount} ${l.asset}`,
                          note: 'Nobody can claim it after this. You approve it with your fingerprint or face.',
                          run: async () => {
                            if (!(await reviewStellar({ type: 'revoke_session', sessionKey: l.key }))) return false
                            setState((st) => ({ ...st, claimLinks: st.claimLinks.map((x) => (x.key === l.key ? { ...x, cancelled: true } : x)) }))
                          },
                        })
                      }
                      className="grid size-8 place-items-center rounded-full text-faint hover:bg-raise hover:text-bad"
                      aria-label="Cancel link"
                      title="Cancel link"
                    >
                      <X className="size-4" />
                    </button>
                  </>
                )}
              </div>
              {waiting && open === l.key && (
                <div className="mt-3">
                  <ShareButtons url={url} text={shareText(`${l.amount} ${l.asset}`, url, l.note)} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </Panel>
  )
}
