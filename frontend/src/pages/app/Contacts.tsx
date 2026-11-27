import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { BookUser, Search, Send, Trash2, UserPlus } from 'lucide-react'
import { Button, CopyText, Empty, Field, PageHead, Panel } from '../../components/ui'
import { toast } from '../../components/Toast'
import { isBase58Address, short } from '../../lib/bytes'
import { setState, uid, useStore } from '../../lib/store'

export default function Contacts() {
  const contacts = useStore((s) => s.contacts)
  const [name, setName] = useState('')
  const [addr, setAddr] = useState('')
  const [q, setQ] = useState('')
  const nav = useNavigate()
  const ok = isBase58Address(addr) && name.trim().length > 0
  const list = contacts.filter((c) => (c.name + c.address).toLowerCase().includes(q.toLowerCase()))

  function add() {
    if (contacts.some((c) => c.address === addr.trim())) return toast.info('Already saved', 'That address is in your contacts.')
    setState((s) => ({ ...s, contacts: [{ id: uid(), name: name.trim(), address: addr.trim(), addedAt: Date.now() }, ...s.contacts] }))
    toast.success(`${name.trim()} added`)
    setName('')
    setAddr('')
  }

  return (
    <>
      <PageHead title="Contacts">People you pay often. Klyro checks transfers to saved contacts against your policy like any other.</PageHead>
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
              {!contacts.length && 'Save an address to send to it in one tap.'}
            </Empty>
          ) : (
            <ul className="divide-y divide-line">
              <AnimatePresence initial={false}>
                {list.map((c) => (
                  <motion.li key={c.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                    <div className="flex items-center gap-3 px-5 py-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-acid font-display font-bold text-on-acid">{c.name[0]?.toUpperCase()}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{c.name}</span>
                        <CopyText value={c.address} display={short(c.address, 6)} className="text-xs text-dim" />
                      </span>
                      <button onClick={() => nav(`/app/send?to=${c.address}`)} className="grid size-9 place-items-center rounded-full bg-raise text-dim transition-colors hover:bg-acid hover:text-on-acid" aria-label={`Send to ${c.name}`}>
                        <Send className="size-4" />
                      </button>
                      <button
                        onClick={() => setState((s) => ({ ...s, contacts: s.contacts.filter((x) => x.id !== c.id) }))}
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
            <Field label="Solana address" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Base58 address" spellCheck={false} hint={addr && !isBase58Address(addr) ? 'Not a valid Solana address.' : undefined} />
            <Button variant="primary" type="submit" disabled={!ok} className="w-full">
              <UserPlus className="size-4" /> Save contact
            </Button>
          </form>
        </Panel>
      </div>
    </>
  )
}
