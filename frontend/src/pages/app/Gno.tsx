/** The Gno.land wallet: making it and receiving (inside Receive), and its own page to send, buy, bridge, ask and see history. */
import { ProtectFirst } from '../../components/ProtectFirst'
import { FromChips, TheyReceive } from '../../components/SendCard'
import { AmountField, AmountPad } from '../../components/Money'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ArrowUpRight, ShieldCheck, Smartphone } from 'lucide-react'
import { GnoArrive } from '../../components/GnoArrive'
import { GnoBridge } from '../../components/GnoBridge'
import { GnoDesk } from '../../components/GnoDesk'
import { QrCode } from '../../components/QrCode'
import { Spin } from '../../components/Spin'
import { toast } from '../../components/Toast'
import { TokenLogo } from '../../components/TokenLogo'
import { Button, CopyText, Field, Panel, SkeletonLines } from '../../components/ui'
import { btcDevice, PrfUnsupported } from '../../lib/btc'
import { API_URL } from '../../lib/api'
import { gnoWalletKey } from '../../lib/backupPasskey'
import { createGnoAddress, GNO } from '../../lib/gno'
import { cancelRequest, createRequest, FEE, gnoBalance, gnoSend, readGnoFee, gnotText, isGnoAddress, MAX_DEPOSIT, payRequest, readRequest, requestLink, toUgnot, type GnoRequest } from '../../lib/gnoChain'
import { explainPasskeyError } from '../../lib/passkey'
import { gnoGas, myAddress } from '../../lib/stellar'
import { gnoActivity, useGnoWallet, type GnoActivity } from '../../lib/gnoLite'
import { useStore } from '../../lib/store'

const stored = <T,>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') as T
  } catch {
    return fallback
  }
}
const store = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage blocked: the address and list are derived or read again */
  }
}

const reason = (e: unknown) => {
  if (e instanceof PrfUnsupported) return e.message
  if (e instanceof Error && ['NotAllowedError', 'AbortError'].includes(e.name)) return explainPasskeyError(e).title
  return e instanceof Error ? e.message : 'That did not work.'
}

/** What is waiting for the person to confirm. Nothing is signed until they do, and Cancel drops it. */
export interface Pending {
  title: string
  lines: [string, string][]
  run: (key: Uint8Array) => Promise<void>
  /** Undoes what was set up for the review, such as an order. */
  cancel?: () => void
}

/** The balance, read again every 15 seconds. Unreadable right now: keeps what was last read rather than show zero. */
function useGnot(address: string) {
  const [balance, setBalance] = useState<number | null>(null)
  const load = useCallback(() => {
    if (address) gnoBalance(GNO, address).then(setBalance, () => {})
  }, [address])
  useEffect(() => {
    load()
    const t = setInterval(() => !document.hidden && load(), 15_000)
    return () => clearInterval(t)
  }, [load])
  return { balance, load }
}

/** Making the wallet, on a phone. */
function MakeGno({ made }: { made: (address: string) => void }) {
  const account = useStore((s) => s.account)!
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const device = btcDevice()
  const create = async () => {
    setBusy(true)
    setError('')
    try {
      made(await createGnoAddress(account.passkey))
      toast.success('Gno wallet ready', 'Your Gno address is below.')
    } catch (e) {
      setError(reason(e))
      setBusy(false)
    }
  }
  return (
    <Panel label="Make your Gno wallet">
      <div className="space-y-4 p-5">
        <ul className="space-y-3 text-sm">
          <li className="flex gap-3"><Smartphone className="mt-0.5 size-5 shrink-0 text-dim" /><span>Made on your phone, with your fingerprint or face. You will be asked for your fingerprint or face twice, to check it gives the same wallet each time.</span></li>
          <li className="flex gap-3"><ShieldCheck className="mt-0.5 size-5 shrink-0 text-dim" /><span>Klyro never has the key. The same fingerprint or face sign-in always gives the same wallet. Lose the fingerprint or face sign-in and you lose what is in it.</span></li>
        </ul>
        {!device.ok ? (
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:gap-5">
            <QrCode url={`${location.origin}/app/receive?net=gno`} scanLine={false} />
            <p className="text-sm text-dim">The Gno wallet is made on a phone or tablet. Scan this with your phone camera.</p>
          </div>
        ) : (
          <Button variant="primary" className="w-full" disabled={busy} onClick={create}>
            {busy ? <><Spin className="size-4" /> Waiting for your fingerprint or face…</> : <><TokenLogo symbol="GNOT" className="size-5" /> Make my Gno wallet</>}
          </Button>
        )}
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      </div>
    </Panel>
  )
}

/** Gno as a network on Receive, like the others: the address to send to, and nothing else. */
export function GnoCard() {
  const [address, made] = useGnoWallet()
  const { balance } = useGnot(address)
  if (!address) return <MakeGno made={made} />
  return (
    <div className="space-y-4">
      <ProtectFirst network="Gno" />
      <Panel label="Receive GNOT">
        <div className="flex flex-col items-center gap-4 p-5">
          <p className="flex items-center gap-2 font-display text-3xl font-semibold tabular-nums"><TokenLogo symbol="GNOT" className="size-8" /> {balance === null ? '…' : gnotText(balance)} <span className="text-lg text-dim">GNOT</span></p>
          <QrCode url={address} scanLine={false} />
          <CopyText value={address} display={address} className="max-w-full text-center text-sm [overflow-wrap:anywhere]" />
          <p className="text-center text-sm text-dim">Only send GNOT on Gno.land to this address.</p>
        </div>
      </Panel>
      <Link to="/app/gno" className="flex items-center justify-between gap-3 rounded-2xl border border-line px-5 py-4 text-sm font-medium transition-colors hover:border-line-strong">
        <span>Send GNOT, or see your Gno history</span>
        <ArrowRight className="size-4 shrink-0" aria-hidden />
      </Link>
    </div>
  )
}

/** Everything the Gno wallet does besides receiving. */
export function GnoWalletView() {
  const account = useStore((s) => s.account)!
  const [address, made] = useGnoWallet()
  const { balance, load: readBalance } = useGnot(address)
  const [mine, setMine] = useState<GnoRequest[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const device = btcDevice()
  const idsKey = `klyro.gno.requests.${address}.${GNO.realm}`

  const load = useCallback(() => {
    readBalance()
    if (address && GNO.realm) Promise.all(stored<number[]>(idsKey, []).map((id) => readRequest(GNO, id))).then((r) => setMine(r.filter((x) => x !== null).reverse()), () => {})
  }, [address, idsKey, readBalance])
  useEffect(load, [load])

  const confirm = async () => {
    if (!pending) return
    setBusy(true)
    setError('')
    let key: Uint8Array | null = null
    try {
      key = await gnoWalletKey(account.passkey, address)
      await pending.run(key)
      setPending(null)
      load()
    } catch (e) {
      setError(reason(e))
    } finally {
      key?.fill(0)
      setBusy(false)
    }
  }

  if (!address) {
    return (
      <div className="space-y-4">
        <MakeGno made={made} />
        {/* A Solana wallet is often on a computer, where the Gno wallet cannot be made. */}
        <GnoArrive gnoAddress="" />
      </div>
    )
  }

  if (pending) {
    return (
      <Panel label="Review">
        <div className="space-y-4 p-5">
          <p className="flex items-center gap-2 font-medium"><TokenLogo symbol="GNOT" className="size-6" /> {pending.title}</p>
          <dl className="space-y-3 text-sm">
            {pending.lines.map(([k, v]) => (
              <div key={k}><dt className="micro">{k}</dt><dd className="break-all">{v}</dd></div>
            ))}
          </dl>
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          <Button variant="primary" className="w-full" disabled={busy} onClick={confirm}>
            {busy ? <><Spin className="size-4" /> Working…</> : 'Confirm'}
          </Button>
          <Button className="w-full" disabled={busy} onClick={() => { pending.cancel?.(); setPending(null); setError('') }}>Cancel</Button>
        </div>
      </Panel>
    )
  }

  const review = (p: Pending) => {
    setError('')
    setPending(p)
  }

  return (
    <div className="space-y-4">
      <Panel label="Your GNOT">
        <div className="flex flex-wrap items-center justify-between gap-4 p-5">
          <p className="flex items-center gap-2 font-display text-3xl font-semibold tabular-nums"><TokenLogo symbol="GNOT" className="size-8" /> {balance === null ? '…' : gnotText(balance)} <span className="text-lg text-dim">GNOT</span></p>
          <Link to="/app/receive?net=gno" className="inline-flex h-11 items-center rounded-full border border-line px-5 text-sm font-medium hover:border-line-strong">Receive</Link>
        </div>
        {!device.ok && <p className="px-5 pb-5 text-sm text-dim">To send GNOT, open Klyro on your phone: the key is made there from your fingerprint or face.</p>}
      </Panel>
      <GasTopUp address={address} balance={balance} done={load} />
      {device.ok && <SendGnot balance={balance} from={address} review={review} />}
      <GnoDesk address={address} balance={balance} canSign={device.ok} review={review} changed={load} />
      <GnoBridge balance={balance} canSign={device.ok} review={review} />
      <GnoArrive gnoAddress={address} arrived={load} />
      {device.ok && GNO.realm && (
        <Requests mine={mine} review={review} created={(id) => store(idsKey, [...stored<number[]>(idsKey, []), id].slice(-20))} />
      )}
      <History address={address} balance={balance} />
    </div>
  )
}

/** The one free top-up: offered while the wallet is too low to pay a fee, has not had it, and the gas station is on. */
function GasTopUp({ address, balance, done }: { address: string; balance: number | null; done: () => void }) {
  const [config, setConfig] = useState<{ enabled: boolean; below: number; amount: number } | null>(null)
  const [available, setAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const wallet = myAddress()
  useEffect(() => {
    gnoGas.config().then(setConfig, () => {})
    if (wallet) gnoGas.status(wallet).then((s) => setAvailable(s.available), () => {})
  }, [wallet])
  if (!config?.enabled || !available || !wallet || balance === null || balance >= config.below) return null
  const get = async () => {
    setBusy(true)
    setError('')
    try {
      await gnoGas.get(wallet, address)
      toast.success('Gas added', `${gnotText(config.amount)} GNOT for fees is in your Gno wallet.`)
      setAvailable(false)
      done()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label="Gas">
      <div className="space-y-3 p-5">
        <p className="flex items-center gap-2 text-sm"><TokenLogo symbol="GNOT" className="size-5" /> Gno charges a small fee for every action. Klyro gives you your first fees, once.</p>
        <Button className="w-full" disabled={busy} onClick={get}>{busy ? <><Spin className="size-4" /> Sending…</> : `Get ${gnotText(config.amount)} GNOT for fees`}</Button>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      </div>
    </Panel>
  )
}

function History({ address, balance }: { address: string; balance: number | null }) {
  const [items, setItems] = useState<GnoActivity[] | null>(null)
  const [failed, setFailed] = useState(false)
  // Read again whenever the balance moves.
  useEffect(() => {
    gnoActivity(address).then((r) => (setItems(r), setFailed(false)), () => setFailed(true))
  }, [address, balance])
  return (
    <Panel label="Gno history">
      {!items?.length ? (
        !items && !failed ? (
          <SkeletonLines lines={3} className="p-5" />
        ) : (
          <p className="p-5 text-sm text-dim">{failed ? 'History could not be read just now. It tries again when your balance changes.' : 'Nothing yet. Money you send or receive on Gno.land shows here.'}</p>
        )
      ) : (
        <ul className="divide-y divide-line">
          {items.map((i) => (
            <li key={i.hash} className="flex items-center gap-3 px-5 py-3 text-sm">
              <TokenLogo symbol="GNOT" className="size-7" />
              <span className="min-w-0 flex-1 truncate">{i.text}{!i.ok && <span className="text-bad"> (failed)</span>}</span>
              {i.ugnot > 0 && <span className={`tabular-nums ${i.incoming ? 'text-mint' : ''}`}>{i.incoming ? '+' : '−'}{gnotText(i.ugnot)} GNOT</span>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function SendGnot({ balance, from, review }: { balance: number | null; from: string; review: (p: Pending) => void }) {
  // The Send page passes a pasted Gno address here.
  const [to, setTo] = useState(() => new URLSearchParams(location.search).get('to') ?? '')
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    const dest = to.trim()
    const ugnot = toUgnot(amount)
    if (!isGnoAddress(dest)) return setError('That is not a valid Gno address.')
    if (dest === from) return setError('That is your own address.')
    if (!ugnot) return setError('Enter an amount, with at most 6 decimals.')
    setError('')
    setBusy(true)
    const klyro = API_URL ? await readGnoFee(API_URL.replace(/\/$/, '')) : null
    setBusy(false)
    const fees = FEE.send + (klyro?.ugnot ?? 0)
    if (balance !== null && ugnot + fees > balance) return setError(balance > fees ? `The amount plus the fees is more than you have. Send at most ${gnotText(balance - fees)} GNOT.` : 'You have too little GNOT to pay the fees.')
    review({
      title: `Send ${gnotText(ugnot)} GNOT`,
      lines: [['To', dest], ['Network fee', `${gnotText(FEE.send)} GNOT`], ...(klyro ? [['Klyro fee', `${gnotText(klyro.ugnot)} GNOT`] as [string, string]] : []), ['Note', 'Sends cannot be undone. Check the address.']],
      run: async (key) => {
        await gnoSend(GNO, key, dest, ugnot, klyro)
        setTo('')
        setAmount('')
        toast.success('GNOT sent', `${gnotText(ugnot)} GNOT is on its way.`)
      },
    })
  }
  return (
    <Panel label="Send GNOT">
      <div className="space-y-4 p-5">
        <FromChips value="gnot" coins={[{ key: 'gnot', symbol: 'GNOT', network: 'Gno', balance: balance === null ? null : gnotText(balance) }]} />
        <AmountPad asset="GNOT" value={amount} onChange={setAmount} have={balance === null ? null : gnotText(balance)} most="0" />
        <TheyReceive value="GNOT" options={['GNOT']} />
        <Field label="To address" placeholder="g1…" value={to} onChange={(e) => setTo(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <Button className="w-full" onClick={submit} disabled={!to || !amount || busy}><ArrowUpRight className="size-4" /> Review</Button>
      </div>
    </Panel>
  )
}

function Requests({ mine, review, created }: { mine: GnoRequest[]; review: (p: Pending) => void; created: (id: number) => void }) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [number, setNumber] = useState('')
  const [error, setError] = useState('')
  const limit = `${gnotText(FEE.call)} GNOT, plus a storage deposit of at most ${gnotText(MAX_DEPOSIT)} GNOT`

  const ask = () => {
    const ugnot = toUgnot(amount)
    if (!ugnot) return setError('Enter an amount, with at most 6 decimals.')
    if (new TextEncoder().encode(note).length > 140) return setError('The note is too long.')
    setError('')
    review({
      title: `Ask for ${gnotText(ugnot)} GNOT`,
      lines: [['Note', note || 'None'], ['Network fee', limit], ['Public', 'The request and its note are visible to everyone.']],
      run: async (key) => {
        created(await createRequest(GNO, key, ugnot, note))
        setAmount('')
        setNote('')
        toast.success('Request created', 'Share its link below.')
      },
    })
  }

  const pay = async () => {
    const id = Number(number.trim().replace(/^.*:/, ''))
    if (!Number.isInteger(id) || id < 1) return setError('Enter the request number or its link.')
    try {
      const r = await readRequest(GNO, id)
      if (!r) return setError('There is no request with that number.')
      if (r.status !== 'open') return setError(`That request is already ${r.status}.`)
      setError('')
      review({
        title: `Pay ${gnotText(r.ugnot)} GNOT`,
        lines: [['To', r.creator], ['Note', r.note || 'None'], ['Network fee', limit]],
        run: async (key) => {
          await payRequest(GNO, key, id, r.ugnot)
          setNumber('')
          toast.success('Paid', `${gnotText(r.ugnot)} GNOT went to the requester.`)
        },
      })
    } catch {
      setError('Could not read that request just now.')
    }
  }

  return (
    <Panel label="Payment requests">
      <div className="space-y-4 p-5">
        <AmountField label="Ask for" asset="GNOT" placeholder="2.5" value={amount} onChange={setAmount} />
        <Field label="Note" placeholder="Lunch" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button className="w-full" onClick={ask} disabled={!amount}>Create request</Button>
        <Field label="Pay a request" placeholder="Number or link" value={number} onChange={(e) => setNumber(e.target.value)} />
        <Button className="w-full" onClick={pay} disabled={!number}>Review payment</Button>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        {mine.length > 0 && (
          <ul className="divide-y divide-line">
            {mine.map((r) => (
              <li key={r.id} className="space-y-1 py-3 text-sm">
                <p className="flex items-center gap-2 font-medium"><TokenLogo symbol="GNOT" className="size-5" /> #{r.id} · {gnotText(r.ugnot)} GNOT <span className="text-dim capitalize">{r.status}</span></p>
                {r.note && <p className="break-words text-dim">{r.note}</p>}
                {r.status === 'open' && (
                  <div className="flex flex-wrap items-center gap-3">
                    <CopyText value={requestLink(GNO, r.id)} display="Copy link" />
                    <button type="button" className="underline underline-offset-4" onClick={() => review({ title: `Cancel request #${r.id}`, lines: [['Network fee', limit]], run: async (key) => { await cancelRequest(GNO, key, r.id); toast.success('Request cancelled', 'It can no longer be paid.') } })}>
                      Cancel request
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}
