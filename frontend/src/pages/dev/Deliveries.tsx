/** The webhooks Klyro sent an app's server: which got through, which didn't and why, and a button to send those again. */
import { useCallback, useEffect, useState } from 'react'
import { RotateCw } from 'lucide-react'
import { toast } from '../../components/Toast'
import { Button, Segmented, Skeleton, cx } from '../../components/ui'
import { devApps, myAddress, type Delivery, type DevApp } from '../../lib/stellar'
import { LoadError } from './parts'

type Show = 'all' | 'failed'
const time = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const LABEL = { delivered: 'Delivered', waiting: 'Trying', failed: 'Failed' } as const
const TONE = { delivered: 'bg-mint', waiting: 'bg-warn', failed: 'bg-bad' } as const

/** What happened to it, in one line. */
const said = (d: Delivery) =>
  d.status === 'delivered'
    ? null
    : d.attempts === 0
      ? 'Going out now'
      : `${d.error ?? 'No answer'}, after ${d.attempts} ${d.attempts === 1 ? 'try' : 'tries'}.${d.nextAt ? ` Next ${time(d.nextAt)}` : ' Klyro stopped trying'}`

export function Deliveries({ app }: { app: DevApp }) {
  const [show, setShow] = useState<Show>('all')
  const [list, setList] = useState<{ items: Delivery[]; before: string | null } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const load = useCallback(
    async (before?: string) => {
      const r = await devApps.webhooks(myAddress()!, app.id, { failed: show === 'failed', before })
      setError('')
      setList((l) => (before && l ? { items: [...l.items, ...r.items], before: r.before } : r))
    },
    [app.id, show],
  )
  useEffect(() => {
    setList(null)
    load().catch((e: Error) => setError(e.message))
  }, [load])

  const run = async (what: string, f: () => Promise<unknown>) => {
    setBusy(what)
    try {
      await f()
    } catch (e) {
      toast.error('That did not work', (e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const resend = (id?: string) =>
    run(id ?? 'every', async () => {
      const { sent } = await devApps.resend(myAddress()!, app.id, id)
      if (sent) toast.success(sent === 1 ? 'Sending it again' : `Sending ${sent.toLocaleString()} again`, 'This takes a few seconds.')
      else toast.info('Nothing to send again')
      await load()
    })

  if (error) return <LoadError what="your webhooks" why={error} onRetry={() => load().catch((e: Error) => setError(e.message))} />
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented value={show} onChange={setShow} options={[{ value: 'all', label: 'All' }, { value: 'failed', label: 'Not delivered' }]} />
        <Button variant="quiet" className="h-9! px-3! text-sm" busy={busy === 'refresh'} disabled={!!busy} onClick={() => run('refresh', () => load())}>Refresh</Button>
        {list?.items.some((d) => d.status === 'failed') && (
          <Button className="h-9! px-3! text-sm" busy={busy === 'every'} disabled={!!busy || !app.webhookUrl} onClick={() => resend()}>Send all failed again</Button>
        )}
      </div>
      {!list ? (
        <div role="status" aria-label="Loading" className="mt-5 space-y-3"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>
      ) : !list.items.length ? (
        <p className="mt-5 text-dim">{show === 'failed' ? 'Everything has been delivered.' : app.webhookUrl ? 'Nothing sent yet.' : 'Nothing is sent until you add a webhook URL.'}</p>
      ) : (
        <ul className="mt-5 divide-y divide-line border-y border-line">
          {list.items.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono text-sm break-all">{d.event}</span>
                  <span className="flex items-center gap-1.5 text-sm text-dim"><span aria-hidden className={cx('size-2 rounded-full', TONE[d.status])} /> {LABEL[d.status]}</span>
                </p>
                <p className="mt-0.5 text-sm break-words text-dim">{time(d.createdAt)}{d.subject && <> · <span className="font-mono">{d.subject}</span></>}</p>
                {said(d) && <p className={cx('mt-0.5 text-sm break-words', d.status === 'failed' ? 'text-bad' : 'text-dim')}>{said(d)}</p>}
              </div>
              {d.status !== 'delivered' && d.attempts > 0 && (
                <Button variant="quiet" className="h-11! shrink-0 px-3! text-sm" busy={busy === d.id} disabled={!!busy || !app.webhookUrl} onClick={() => resend(d.id)} aria-label={`Send ${d.event} again`}><RotateCw className="size-4" /> <span className="max-sm:sr-only">Send again</span></Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list?.before && <Button className="mt-4" busy={busy === 'more'} disabled={!!busy} onClick={() => run('more', () => load(list.before!))}>Show more</Button>}
    </>
  )
}
