/** The console's own "are you sure" dialog: `await confirm({...})` before money moves or lost access. */
import { useEffect, useRef, useState } from 'react'
import { Button } from './ui'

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
  return (
    <dialog ref={ref} onCancel={() => close(false)} aria-labelledby="confirm-title" className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-line bg-panel p-5 text-fg shadow-[var(--k-shadow-3)] backdrop:bg-black/50">
      <h2 id="confirm-title" className="font-display text-base font-semibold">
        {a.title}
      </h2>
      <p className="mt-2 text-[13px] text-dim [overflow-wrap:anywhere]">{a.body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button autoFocus onClick={() => close(false)}>
          Cancel
        </Button>
        <Button variant={a.danger ? 'danger' : 'primary'} onClick={() => close(true)}>
          {a.action}
        </Button>
      </div>
    </dialog>
  )
}
