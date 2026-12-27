import { Busy } from '../../components/Spin'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ChevronLeft, LifeBuoy } from 'lucide-react'
import { Button, Empty, Field, PageHead, Panel, SkeletonPanel, ago, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { ensureSignedIn, stellar, type SupportThread, type SupportMessage } from '../../lib/stellar'

/** Write to Klyro from the wallet, and read the replies. */
export default function Support() {
  const address = useStore((s) => s.stellar?.address)
  const [sp, setSp] = useSearchParams()
  const id = sp.get('thread')
  const [items, setItems] = useState<SupportThread[] | null>(null)
  const [open, setOpen] = useState<{ thread: SupportThread; messages: SupportMessage[] } | null>(null)
  const [subject, setSubject] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!address) return
    setError(null)
    try {
      await ensureSignedIn()
      if (id) setOpen(await stellar.supportThread(address, id))
      else setItems((await stellar.support(address)).items)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [address, id])
  useEffect(() => {
    setOpen(null)
    void load()
  }, [load])

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!address || busy) return
    setBusy(true)
    try {
      await ensureSignedIn()
      const r = id ? await stellar.supportWrite(address, id, text.trim()) : await stellar.supportOpen(address, subject.trim(), text.trim())
      setText('')
      setSubject('')
      if (id) setOpen(r)
      else {
        toast.success('Message sent', 'We reply here and send you a notification.')
        setSp({ thread: r.thread.id })
      }
    } catch (err) {
      toast.error('Not sent', (err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const box = (
    <textarea
      value={text}
      onChange={(e) => setText(e.target.value)}
      rows={4}
      maxLength={2000}
      aria-label="Your message"
      placeholder={id ? 'Write a reply' : 'What happened? Include amounts and dates if money is involved.'}
      className="w-full rounded-xl border border-line bg-raise px-3 py-2.5 text-sm focus:border-fg focus:outline-none"
    />
  )

  return (
    <div className="space-y-4">
      <PageHead title="Support">Write to the Klyro team. For a payment that went wrong, you can also report it from the transaction itself.</PageHead>
      {!address ? (
        <Empty icon={<LifeBuoy className="size-5" />} title="Create your wallet first">
          Support messages are tied to your wallet.
        </Empty>
      ) : error ? (
        <Panel>
          <div className="space-y-3 p-4 text-sm">
            <p>{error}</p>
            <Button onClick={() => void load()}>Try again</Button>
          </div>
        </Panel>
      ) : id ? (
        <>
          <button onClick={() => setSp({})} className="flex items-center gap-1 text-sm text-dim hover:text-fg">
            <ChevronLeft className="size-4" /> All messages
          </button>
          {!open ? (
            <SkeletonPanel rows={3} />
          ) : (
            <Panel label={open.thread.subject}>
              <ul className="space-y-2 p-4">
                {open.messages.map((m) => (
                  <li key={m.id} className={cx('max-w-[85%] rounded-2xl border border-line px-3.5 py-2.5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]', m.fromStaff ? 'bg-raise' : 'ml-auto')}>
                    {m.body}
                    <span className="mt-1 block text-xs text-dim">
                      {m.author}, {ago(Date.parse(m.at))}
                    </span>
                  </li>
                ))}
              </ul>
              <form onSubmit={send} className="space-y-2 border-t border-line p-4">
                {box}
                <Button variant="primary" type="submit" disabled={busy || text.trim().length < 2}>
                  {busy ? <Busy>Sending…</Busy> : 'Send'}
                </Button>
              </form>
            </Panel>
          )}
        </>
      ) : (
        <>
          <Panel label="New message">
            <form onSubmit={send} className="space-y-3 p-4">
              <Field label="Subject" value={subject} maxLength={120} onChange={(e) => setSubject(e.target.value)} />
              {box}
              <Button variant="primary" type="submit" disabled={busy || subject.trim().length < 3 || text.trim().length < 2}>
                {busy ? <Busy>Sending…</Busy> : 'Send message'}
              </Button>
            </form>
          </Panel>
          {!!items?.length && (
            <Panel label="Your messages">
              <ul className="divide-y divide-line">
                {items.map((t) => (
                  <li key={t.id}>
                    <button onClick={() => setSp({ thread: t.id })} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-raise">
                      <span className="min-w-0 truncate font-medium">{t.subject}</span>
                      <span className="shrink-0 text-xs text-dim">{t.status === 'closed' ? 'Closed' : t.lastFrom === 'staff' ? 'Klyro replied' : 'Waiting for reply'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}
