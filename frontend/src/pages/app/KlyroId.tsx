/** Your Klyro ID: claim one, share it, choose the networks it takes, change or give it up, premium IDs for sale, and its history. */
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AnimatePresence } from 'motion/react'
import { AlertTriangle, BadgeCheck, Crown, Search, Trash2 } from 'lucide-react'
import { CancelScreen } from '../../components/CancelScreen'
import { IdCard, NameField, NetworkList, PremiumModal, useNameCheck } from '../../components/KlyroId'
import { Modal } from '../../components/Modal'
import { Spin } from '../../components/Spin'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { toast } from '../../components/Toast'
import { useMyUsername } from '../../components/Username'
import { Button, PageHead, Panel, Segmented, SkeletonLines, SkeletonPanel, Toggle } from '../../components/ui'
import { fullId, ids, type MyId, type PremiumName } from '../../lib/ids'
import { useStore } from '../../lib/store'

type Tab = 'mine' | 'premium' | 'history'

export default function KlyroIdPage() {
  return (
    <>
      <PageHead title="Klyro ID">One name people can pay you by, on every network your wallet runs on. On Klyro they type it; from any other wallet they open your link.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const address = useStore((s) => s.stellar!.address)
  const [params, setParams] = useSearchParams()
  const tab: Tab = (['premium', 'history'] as const).find((t) => t === params.get('tab')) ?? 'mine'
  const got = usePrivate((a) => ids.mine(a))
  const [, reloadName] = useMyUsername()
  // What the last change returned, until the next load.
  const [fresh, setFresh] = useState<MyId | null>(null)
  const me = fresh ?? got.data
  const [buying, setBuying] = useState<{ pick: PremiumName; renew?: boolean; networks?: string[] } | null>(null)
  const update = (v: MyId) => (setFresh(v), void reloadName())
  const reload = () => ids.mine(address).then(update, () => {})

  if (got.needsSignIn) return <Panel><SignInPrompt onSignIn={got.signIn} what="your Klyro ID" /></Panel>
  if (!me && got.error) return <Panel><p className="p-5 text-sm text-dim">{got.error}</p></Panel>
  if (!me) return <SkeletonPanel rows={6} />
  return (
    <div className="space-y-5">
      <Segmented<Tab>
        value={tab}
        onChange={(t) => setParams(t === 'mine' ? {} : { tab: t }, { replace: true })}
        options={[
          { value: 'mine', label: 'Your ID' },
          { value: 'premium', label: 'Premium IDs' },
          { value: 'history', label: 'Changes' },
        ]}
      />
      {me.openOrder && <OpenOrder address={address} order={me.openOrder} onDone={reload} />}
      {tab === 'premium' ? (
        <Premium address={address} onPick={(pick) => setBuying({ pick })} />
      ) : tab === 'history' ? (
        <History />
      ) : me.id ? (
        <Mine address={address} me={me} onChange={update} onRenew={(pick) => setBuying({ pick, renew: true })} onPremium={(pick) => setBuying({ pick })} />
      ) : (
        <Setup address={address} me={me} onDone={update} onPremium={(pick, networks) => setBuying({ pick, networks })} />
      )}
      <AnimatePresence>
        {buying && <PremiumModal address={address} pick={buying.pick} renew={buying.renew} networks={buying.networks} mine={me.id} onClose={() => (setBuying(null), void reload())} onDone={() => (setBuying(null), setParams({}, { replace: true }), void reload())} />}
      </AnimatePresence>
    </div>
  )
}

/** First time: pick a name, choose the networks, claim. */
function Setup({ address, me, onDone, onPremium }: { address: string; me: MyId; onDone: (v: MyId) => void; onPremium: (p: PremiumName, networks: string[]) => void }) {
  const [draft, setDraft] = useState('')
  const [on, setOn] = useState(() => new Set(me.networks.map((n) => n.id)))
  const [busy, setBusy] = useState(false)
  const check = useNameCheck(address, draft)
  const q = check.quote
  const networks = me.networks.map((n) => ({ ...n, on: n.locked || on.has(n.id) }))
  const chosen = networks.filter((n) => n.on).map((n) => n.id)
  async function claim() {
    if (!q?.available) return
    if (q.tier === 'premium') return onPremium({ name: q.name, id: fullId(q.name), yearlyUsdc: q.priceUsdc }, chosen)
    setBusy(true)
    try {
      onDone(await ids.claim(address, q.name, chosen, false))
      toast.success(`You are ${fullId(q.name)}`, 'Share it, and people can pay you by name.')
    } catch (e) {
      toast.error('Not claimed', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="grid items-start gap-5 xl:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault()
        void claim()
      }}
    >
      <Panel label="Pick your ID">
        <div className="space-y-4 p-5">
          <NameField draft={draft} onDraft={setDraft} {...check} autoFocus />
          <Button type="submit" variant="primary" className="h-12 w-full text-base" disabled={busy || !q?.available}>
            {busy && <Spin className="size-4" />} {q?.available && q.tier === 'premium' ? 'See price and buy' : 'Claim it, free'}
          </Button>
          <p className="text-xs text-dim">One free ID for each wallet, yours for good. Three and four letter names and some words are premium.</p>
        </div>
      </Panel>
      <Panel label="Where can people pay you?">
        <NetworkList networks={networks} onToggle={(id, v) => setOn((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n })} />
        <Privacy />
      </Panel>
    </form>
  )
}

/** Whether the payment link gives out the addresses on the other networks. Off, it still takes Stellar and converted coins. */
const LinkSwitch = ({ open, busy, onToggle }: { open: boolean; busy: boolean; onToggle: (v: boolean) => void }) => (
  <div className="flex items-center gap-4 border-b border-line px-5 py-4">
    <div className="min-w-0 flex-1">
      <p className="font-medium">Show these addresses on my payment link</p>
      <p className="text-sm text-dim">{open ? 'Anyone with your link can pay you on the networks switched on below.' : 'Off: your link takes Stellar, and turns other coins into USDC. On: Slush, MetaMask and other wallets can pay you directly, and anyone can see the addresses.'}</p>
    </div>
    {busy ? <Spin className="size-5 text-dim" /> : <Toggle on={open} label="Show these addresses on my payment link" onChange={onToggle} />}
  </div>
)

const Privacy = ({ open = false }: { open?: boolean }) => (
  <p className="border-t border-line px-5 py-4 text-xs text-dim">
    Anyone can see your ID and your Stellar address. On the other networks you switch on, {open ? 'anyone who has your ID or link' : 'any signed-in Klyro user who has your ID'} can see your address, and anyone with an address can look up what it holds and has done.
  </p>
)

function Mine({ address, me, onChange, onRenew, onPremium }: { address: string; me: MyId; onChange: (v: MyId) => void; onRenew: (p: PremiumName) => void; onPremium: (p: PremiumName) => void }) {
  const id = me.id!
  const [busy, setBusy] = useState<string | null>(null)
  const [panel, setPanel] = useState<'change' | 'giveup' | null>(null)
  const left = id.expiresAt ? Math.ceil((Date.parse(id.expiresAt) - Date.now()) / 86_400_000) : null
  const taking = me.networks.filter((n) => n.on && !n.paused && n.state === 'ready')
  const off = me.networks.filter((n) => !n.on && n.state === 'ready')

  async function setNetworks(next: string[], key: string) {
    setBusy(key)
    try {
      onChange(await ids.setNetworks(address, next))
    } catch (e) {
      toast.error('Not changed', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  const current = me.networks.filter((n) => n.on).map((n) => n.id)
  async function setLink(open: boolean) {
    setBusy('link')
    try {
      onChange(await ids.setLink(address, open))
    } catch (e) {
      toast.error('Not changed', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (id.status === 'suspended')
    return (
      <Panel label={id.id}>
        <div className="space-y-3 p-5 text-sm">
          <p className="flex gap-2 text-warn">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /> This ID is suspended, so nobody can pay you by it. Your wallet, money and addresses are not affected.
          </p>
          <Link to="/app/support" className="font-medium underline underline-offset-2">Write to support</Link>
        </div>
      </Panel>
    )
  return (
    <div className="space-y-5">
      <IdCard name={id.name} seed={address} networks={taking} premium={id.tier === 'premium'} business={me.business} />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Panel
          label="Networks"
          aside={
            off.length > 1 && (
              <button className="text-xs font-medium underline underline-offset-2 disabled:opacity-50" disabled={!!busy} onClick={() => setNetworks([...current, ...off.map((n) => n.id)], 'all')}>
                Switch all on
              </button>
            )
          }
        >
          <LinkSwitch open={id.linkOpen} busy={busy === 'link'} onToggle={setLink} />
          <NetworkList networks={me.networks} busy={busy} onToggle={(n, v) => setNetworks(v ? [...current, n] : current.filter((x) => x !== n), n)} />
          <Privacy open={id.linkOpen} />
        </Panel>
        <Panel label="Manage">
          <div className="space-y-5 p-5 text-sm">
            {id.tier === 'premium' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  <span className="block font-medium">Premium, ${+id.renewalUsdc!} a year</span>
                  <span className={left !== null && left <= 7 ? 'text-warn' : 'text-dim'}>{left === null ? '' : left < 0 ? `Ran out. Renew within ${Math.max(0, me.graceDays + left)} days to keep it.` : `Paid until ${new Date(id.expiresAt!).toLocaleDateString()}`}</span>
                </span>
                <Button onClick={() => onRenew({ name: id.name, id: id.id, yearlyUsdc: id.renewalUsdc! })}>Renew</Button>
              </div>
            )}
            {me.forwarding.map((f) => (
              <p key={f.id} className="text-dim">
                {f.id} still pays you until {new Date(f.until).toLocaleDateString()}. Nobody else can take it before then.
              </p>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>
                <span className="block font-medium">Business badge</span>
                <span className="text-dim">{me.business ? 'Klyro has verified your business. Payers see its name and badge.' : 'Selling something? Klyro checks your business, then payers see its name and a badge.'}</span>
              </span>
              {me.business ? <BadgeCheck className="size-5 text-mint" aria-label="Verified" /> : <Link to="/app/connect" className="font-medium underline underline-offset-2">Apply</Link>}
            </div>
            <div className="flex flex-wrap gap-2 border-t border-line pt-4">
              <Button disabled={!!busy} onClick={() => setPanel('change')}>Change ID</Button>
              <Button variant="danger" disabled={!!busy} onClick={() => setPanel('giveup')}>
                <Trash2 className="size-4" /> Give it up
              </Button>
            </div>
            <p className="text-xs text-dim">Your wallet, balances and payment history stay the same whatever you do here.</p>
          </div>
        </Panel>
      </div>
      <AnimatePresence>
        {panel === 'change' && <ChangeModal key="change" address={address} me={me} onClose={() => setPanel(null)} onDone={(v) => (setPanel(null), onChange(v))} onPremium={(p) => (setPanel(null), onPremium(p))} />}
        {panel === 'giveup' && <GiveUpModal key="giveup" address={address} me={me} onClose={() => setPanel(null)} onDone={(v) => (setPanel(null), onChange(v))} />}
      </AnimatePresence>
    </div>
  )
}

function ChangeModal({ address, me, onClose, onDone, onPremium }: { address: string; me: MyId; onClose: () => void; onDone: (v: MyId) => void; onPremium: (p: PremiumName) => void }) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const check = useNameCheck(address, draft)
  const q = check.quote
  const id = me.id!
  const same = draft === id.name
  async function go() {
    if (!q?.available || same) return
    if (q.tier === 'premium') return onPremium({ name: q.name, id: fullId(q.name), yearlyUsdc: q.priceUsdc })
    setBusy(true)
    try {
      onDone(await ids.claim(address, q.name, undefined, true))
      toast.success(`You are now ${fullId(q.name)}`, `${id.id} still pays you for ${me.holdDays} days.`)
    } catch (e) {
      toast.error('Not changed', (e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal title="Change your ID" sub={`Now ${id.id}`} onClose={onClose}>
      <form
        className="space-y-4 px-6 pt-2 pb-5"
        onSubmit={(e) => {
          e.preventDefault()
          void go()
        }}
      >
        <NameField draft={draft} onDraft={setDraft} {...check} autoFocus />
        <ul className="list-disc space-y-1 pl-4 text-xs text-dim">
          <li>{id.id} keeps paying you for {me.holdDays} days, and nobody else can take it in that time. After that it can go to someone else.</li>
          {id.tier === 'premium' && <li className="text-warn">You lose the paid time left on {id.id}. There is no refund.</li>}
          <li>{me.changesLeft ? 'You can pick a free ID twice in any 30 days.' : 'You have picked an ID twice in the last 30 days, so only a premium one can be had now.'}</li>
        </ul>
        <div className="flex gap-2">
          <Button type="button" className="h-12 flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" className="h-12 flex-1" disabled={busy || same || !q?.available || (q.tier !== 'premium' && !me.changesLeft)}>
            {busy && <Spin className="size-4" />} {q?.tier === 'premium' ? 'See price' : 'Change'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function GiveUpModal({ address, me, onClose, onDone }: { address: string; me: MyId; onClose: () => void; onDone: (v: MyId) => void }) {
  const [busy, setBusy] = useState(false)
  async function go() {
    setBusy(true)
    try {
      onDone(await ids.giveUp(address))
      toast.success('ID given up', 'People can no longer pay you by it.')
    } catch (e) {
      toast.error('Not given up', (e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal title={`Give up ${me.id!.id}?`} onClose={onClose}>
      <div className="space-y-4 px-6 pt-2 pb-5 text-sm">
        <p className="text-dim">
          Payments to it stop working at once, and so do your earlier IDs. Only you can take it back in the next {me.holdDays} days; after that anyone can. {me.id!.tier === 'premium' && 'There is no refund for the time left. '}Your wallet and money are not touched.
        </p>
        <div className="flex gap-2">
          <Button className="h-12 flex-1" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="danger" className="h-12 flex-1" disabled={busy} onClick={go}>
            {busy && <Spin className="size-4" />} Give it up
          </Button>
        </div>
      </div>
    </Modal>
  )
}

/** A premium order that was opened and not paid. Closing it frees the name for others. */
function OpenOrder({ address, order, onDone }: { address: string; order: NonNullable<MyId['openOrder']>; onDone: () => void }) {
  const [asking, setAsking] = useState(false)
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-3 text-sm">
      <span className="min-w-0 flex-1">
        Unpaid order: {order.name}, {+order.priceUsdc} USDC. It closes by itself at {new Date(order.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
      </span>
      <Button onClick={() => setAsking(true)}>Cancel order</Button>
      <CancelScreen
        item={asking ? { title: 'Cancel this order?', what: order.name, note: 'Nothing has been paid. The ID goes back on sale at once.', run: () => ids.cancelOrder(address, order.id).then(() => undefined) } : null}
        onClose={() => (setAsking(false), onDone())}
      />
    </div>
  )
}

/** Premium IDs still for sale. */
function Premium({ address, onPick }: { address: string; onPick: (p: PremiumName) => void }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<Awaited<ReturnType<typeof ids.premium>> | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const t = setTimeout(() => ids.premium(address, q.trim()).then((r) => live && (setList(r), setError('')), (e: Error) => live && setError(e.message)), q ? 300 : 0)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [address, q])
  return (
    <Panel label="Premium IDs" aside={<Crown className="size-4 text-dim" />}>
      <div className="space-y-4 p-5">
        <label className="flex h-12 items-center gap-2 rounded-2xl border border-line-strong bg-ink px-4 focus-within:border-acid-ink">
          <Search className="size-4 shrink-0 text-dim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={26} autoCapitalize="none" spellCheck={false} placeholder="Search, or type a short name" aria-label="Search premium IDs" className="w-full min-w-0 bg-transparent text-sm focus:outline-none" />
        </label>
        {error ? (
          <p className="text-sm text-warn">{error}</p>
        ) : !list ? (
          <SkeletonLines lines={5} />
        ) : list.items.length ? (
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {list.items.map((x) => (
              <li key={x.name}>
                <button onClick={() => onPick(x)} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-line px-4 py-3 text-left transition-colors hover:border-line-strong">
                  <span className="min-w-0 truncate font-display font-semibold">
                    {x.name}
                    <span className="text-dim">@klyro</span>
                  </span>
                  <span className="shrink-0 text-sm text-dim tabular-nums">${+x.yearlyUsdc}/year</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-dim">No premium ID like that is for sale. Longer names are free: claim one under Your ID.</p>
        )}
        {list && (
          <p className="text-xs text-dim">
            A year costs ${+list.prices.three} for three characters, ${+list.prices.four} for four, ${+list.prices.word} for a listed word. You pay for the name only: a premium ID has the same limits, fees and protection as a free one.
          </p>
        )}
      </div>
    </Panel>
  )
}

const ACTION: Record<string, string> = {
  link: 'Payment link changed for', claimed: 'Claimed', changed: 'Changed to', bought: 'Bought', renewed: 'Renewed', released: 'Gave up', networks: 'Changed networks on', suspended: 'Suspended by Klyro:', restored: 'Restored by Klyro:' }
function History() {
  const h = usePrivate((a) => ids.history(a))
  return (
    <Panel label="Changes to your ID">
      {h.needsSignIn ? (
        <SignInPrompt onSignIn={h.signIn} what="your changes" />
      ) : h.error ? (
        <p className="p-5 text-sm text-dim">{h.error}</p>
      ) : !h.data ? (
        <SkeletonLines lines={4} className="p-5" />
      ) : h.data.items.length ? (
        <ul className="divide-y divide-line">
          {h.data.items.map((x) => (
            <li key={x.id} className="flex items-baseline justify-between gap-4 px-5 py-3 text-sm">
              <span>
                {ACTION[x.action] ?? x.action} <span className="font-medium">{x.name}</span>
              </span>
              <time dateTime={x.at} className="shrink-0 text-xs text-dim">
                {new Date(x.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
              </time>
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-5 text-sm text-dim">Nothing has changed yet.</p>
      )}
    </Panel>
  )
}
