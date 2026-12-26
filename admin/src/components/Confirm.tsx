/** The console's own "are you sure" dialog: `await confirm({...})` before money moves or lost access. */
import { useEffect, useRef, useState } from 'react'
import { Send, ShieldAlert } from 'lucide-react'
import { Button, cx } from './ui'

type Ask = { title: string; body: string; action: string; danger?: boolean; done: (ok: boolean) => void }
let push: (a: Ask) => void = () => {}

/** `if (await confirm({...}))`: the app's own "are you sure", for money moves and lost access. */
export const confirm = (a: Omit<Ask, 'done'>) => new Promise<boolean>((done) => push({ ...a, done }))

export function Confirmer() {
  const [a, setA] = useState<Ask | null>(null)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    push = setA
  }, [])
  useEffect(() => {
    if (a) ref.current?.showModal()
  }, [a])
  if (!a) return null
  const close = (ok: boolean) => (a.done(ok), setA(null))
  const Icon = a.danger ? ShieldAlert : Send
  return (
    <dialog ref={ref} onCancel={() => close(false)} aria-labelledby="confirm-title" aria-describedby="confirm-body" className="mx-auto mt-auto mb-0 w-full max-w-full rounded-t-[28px] bg-panel p-6 text-fg shadow-[var(--k-shadow-3)] sm:m-auto sm:w-[min(27rem,calc(100vw-2rem))] sm:rounded-[28px] sm:p-7">
      <span className={cx('grid size-13 place-items-center rounded-2xl', a.danger ? 'bg-bad/12 text-bad' : 'bg-acid/15 text-acid-ink')}>
        <Icon className="size-6" />
      </span>
      <h2 id="confirm-title" className="mt-5 font-display text-2xl leading-tight font-semibold tracking-[-0.03em] text-balance [overflow-wrap:anywhere]">
        {a.title}
      </h2>
      <p id="confirm-body" className="mt-2.5 text-[15px] leading-relaxed text-dim [overflow-wrap:anywhere]">
        {a.body}
      </p>
      <div className="mt-7 grid grid-cols-2 gap-2.5">
        <Button autoFocus className="!h-12 text-[15px]" onClick={() => close(false)}>
          Cancel
        </Button>
        <Button variant={a.danger ? 'stop' : 'primary'} className="!h-12 min-w-0 text-[15px]" onClick={() => close(true)}>
          <span className="truncate">{a.action}</span>
        </Button>
      </div>
    </dialog>
  )
}
