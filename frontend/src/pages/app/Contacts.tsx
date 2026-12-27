import { NetworkLogo } from '../../components/TokenLogo'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { BookUser, Search, Send, Star, Trash2, UserPlus } from 'lucide-react'
import { Button, CopyText, Empty, Field, PageHead, Panel, Segmented, cx } from '../../components/ui'
import { setExtra, usePeopleExtras } from '../../lib/peopleExtras'
import { toast } from '../../components/Toast'
import { isBase58Address, short } from '../../lib/bytes'
import { setState, useStore } from '../../lib/store'
import { client, contacts as serverContacts, type ServerContact } from '../../lib/backend'
import { CHAINS, detectChains, isStellarAddress, type ChainId } from '../../lib/stellar'
import { Avatar } from '../../components/Pro'
import { Select } from '../../components/Select'

/** Chains an address is valid on (checksums where the chain has them). */
function chainsFor(a: string): ChainId[] {
  const s = a.trim()
  return detectChains(s).filter((c) => (c === 'solana' ? isBase58Address(s) : c === 'stellar' ? isStellarAddress(s) : true))
}
/** Where a contact's Send button goes, or null when Klyro can't send on that chain from this page. */
function sendPath(chain: ChainId, address: string) {
  if (chain === 'solana') return `/app/send?to=${address}`
  if (chain === 'stellar') return `/app/pay?to=${address}`
  if (chain === 'sui') return '/app/networks'
  return null
}

const versions = new Map<string, number>()
/** Server contacts are the source of truth when signed in; they sync across devices. */
function adopt(list: ServerContact[]) {
  for (const c of list) versions.set(c.id, c.version)
  setState((s) => ({ ...s, contacts: list.filter((c) => !c.deleted).map((c) => ({ id: c.id, name: c.name, chain: c.chain ?? 'solana', address: c.address, addedAt: Date.parse(c.createdAt) })) }))
}

export default function Contacts() {
  const contacts = useStore((s) => s.contacts)
  const [name, setName] = useState('')
  const [addr, setAddr] = useState('')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<ChainId | null>(null)
  const nav = useNavigate()
  const options = chainsFor(addr)
  const chain = picked && options.includes(picked) ? picked : (options[0] ?? null)
  const ok = !!chain && name.trim().length > 0
  const extras = usePeopleExtras()
  const list = contacts.filter((c) => (c.name + c.address + CHAINS[c.chain ?? 'solana'].name).toLowerCase().includes(q.toLowerCase()))

  // Runs once on open: upload any device-only contacts, then adopt the server's list.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!client?.session) return
    // Upload contacts saved before this device had a server session, then take the server's list.
    const local = contacts.filter((c) => !/^[0-9a-f-]{36}$/.test(c.id))
    Promise.all(local.map((c) => serverContacts.put(crypto.randomUUID(), { name: c.name, chain: c.chain ?? 'solana', address: c.address }).catch(() => null)))
      .then(() => serverContacts.list())
      .then((r) => adopt(r.contacts))
      .catch(() => {})
  }, [])

  async function add() {
    if (!chain) return
    if (contacts.some((c) => c.address === addr.trim() && (c.chain ?? 'solana') === chain)) return toast.info('Already saved', 'That address is in your contacts.')
    const id = crypto.randomUUID()
    if (client?.session) {
      try {
        const r = await serverContacts.put(id, { name: name.trim(), chain, address: addr.trim() })
        versions.set(id, r.contact.version)
      } catch (e) {
        return toast.error('Not saved', (e as Error).message)
      }
    }
    setState((s) => ({ ...s, contacts: [{ id, name: name.trim(), chain, address: addr.trim(), addedAt: Date.now() }, ...s.contacts] }))
    toast.success(`${name.trim()} added`, client?.session ? 'Synced to your other devices.' : undefined)
    setName('')
    setAddr('')
    setPicked(null)
  }

  return (
    <>
      <PageHead title="Contacts">People you pay often, on any chain Klyro supports. Klyro checks transfers to saved contacts against your rules like any other.</PageHead>
      <div className="grid gap-5 lg:grid-cols-[1fr_minmax(0,380px)]">
        <Panel>
          <div className="border-b border-line p-3">
            <label className="flex items-center gap-2 rounded-xl bg-raise px-3">
              <Search className="size-4 text-faint" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search contacts" className="h-10 w-full bg-transparent text-sm focus:outline-none" />
            </label>
          </div>
          {list.length === 0 ? (
            <Empty icon={<BookUser className="size-5" />} title={contacts.length ? 'No matches' : 'No contacts yet'}>
              {!contacts.length && 'Save people you pay often. They show up first in Pay, with their face.'}
            </Empty>
          ) : (
            <ul className="divide-y divide-line">
              <AnimatePresence initial={false}>
                {list.map((c) => (
                  <motion.li key={c.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                    <div className="flex items-center gap-3 px-5 py-3">
                      <Avatar seed={c.address} name={c.name} />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {(c.chain ?? 'solana') === 'stellar' ? (
                            <Link to={`/app/people/${c.address}`} className="min-w-0 font-medium [overflow-wrap:anywhere] hover:underline hover:underline-offset-4">
                              {c.name}
                            </Link>
                          ) : (
                            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{c.name}</span>
                          )}
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line px-2 py-0.5 text-xs text-dim"><NetworkLogo network={CHAINS[c.chain ?? 'solana'].name} className="size-3.5" />{CHAINS[c.chain ?? 'solana'].name}</span>
                        </span>
                        <CopyText value={c.address} display={short(c.address, 6)} className="text-xs text-dim" />
                        <label className="mt-1 flex items-center gap-1.5 text-xs text-dim">
                          Birthday
                          <input
                            type="date"
                            aria-label={`${c.name}'s birthday`}
                            value={extras[c.address]?.birthday ? `2000-${extras[c.address]!.birthday}` : ''}
                            onChange={(e) => setExtra(c.address, { birthday: e.target.value ? e.target.value.slice(5) : undefined })}
                            className="h-7 rounded-md border border-line bg-ink px-1.5 text-xs"
                          />
                        </label>
                      </span>
                      <button onClick={() => setExtra(c.address, { pinned: !extras[c.address]?.pinned })} className={cx('grid size-9 place-items-center rounded-full hover:bg-raise', extras[c.address]?.pinned ? 'text-warn' : 'text-dim')} aria-label={extras[c.address]?.pinned ? `Unpin ${c.name}` : `Pin ${c.name} to the top of Send`} aria-pressed={!!extras[c.address]?.pinned}>
                        <Star className={cx('size-4', extras[c.address]?.pinned && 'fill-current')} />
                      </button>
                      {sendPath(c.chain ?? 'solana', c.address) && (
                        <button onClick={() => nav(sendPath(c.chain ?? 'solana', c.address)!)} className="grid size-9 place-items-center rounded-full bg-raise text-dim transition-colors hover:bg-acid hover:text-on-acid" aria-label={`Send to ${c.name}`}>
                          <Send className="size-4" />
                        </button>
                      )}
                      <button
                        onClick={async () => {
                          if (client?.session && /^[0-9a-f-]{36}$/.test(c.id)) {
                            try {
                              await serverContacts.remove(c.id, versions.get(c.id))
                            } catch (e) {
                              return toast.error('Not deleted', (e as Error).message)
                            }
                          }
                          setState((s) => ({ ...s, contacts: s.contacts.filter((x) => x.id !== c.id) }))
                        }}
                        className="grid size-9 place-items-center rounded-full text-faint hover:text-bad"
                        aria-label={`Remove ${c.name}`}
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
        </Panel>
        <Panel label="Add contact">
          <form
            className="space-y-4 p-5"
            onSubmit={(e) => {
              e.preventDefault()
              if (ok) add()
            }}
          >
            <Field label="Name" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="Tola" />
            <Field
              label="Address"
              value={addr}
              onChange={(e) => setAddr(e.target.value)}
              placeholder="Paste a wallet address"
              spellCheck={false}
              hint={addr.trim() && !options.length ? 'Not a valid address on any chain Klyro supports.' : options.length === 1 ? `${CHAINS[options[0]].name} address` : undefined}
            />
            {options.length > 1 && (
              <div>
                <p className="micro mb-1.5">This address works on more than one chain. Which one?</p>
                {options.length > 3 ? (
                  <Select label="Network" value={chain!} options={options.map((c) => ({ value: c, label: CHAINS[c].name, icon: <NetworkLogo network={CHAINS[c].name} className="size-7" /> }))} onChange={setPicked} />
                ) : (
                  <Segmented value={chain!} options={options.map((c) => ({ value: c, label: CHAINS[c].name, icon: <NetworkLogo network={CHAINS[c].name} className="size-7" /> }))} onChange={setPicked} />
                )}
              </div>
            )}
            <Button variant="primary" type="submit" disabled={!ok} className="w-full">
              <UserPlus className="size-4" /> Save contact
            </Button>
          </form>
        </Panel>
      </div>
    </>
  )
}
