import { useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import { Check, ChevronRight, ListChecks, X } from 'lucide-react'
import { useStellarState } from './StellarGate'
import { Panel, cx } from './ui'
import { useStore } from '../lib/store'

const HIDDEN = 'klyro.setup.hidden'

export interface SetupStep {
  done: boolean
  title: string
  why: string
  to: string
  /** Recommended, not required: never the "next" step, and setup counts as finished without it. */
  optional?: boolean
}

/** The setup steps and which are done (null until the wallet's state has loaded). */
export function useSetupSteps(): SetupStep[] | null {
  const account = useStore((s) => s.account)
  const { state } = useStellarState()
  if (!state) return null
  const signers = [account?.passkey, ...(account?.signers ?? [])]
  const steps: SetupStep[] = [
    {
      done: signers.some((p) => p && p.kind !== 'browser'),
      title: 'Add a hardware passkey',
      why: 'Face ID, a fingerprint or a security key. Lifts the 100 USDC browser-key cap.',
      to: '/app/settings',
    },
    {
      done: (state.recoveryConfig?.guardians.length ?? 0) >= 2,
      title: 'Add guardians',
      why: 'Optional. People or devices that can help you back in if you lose this one.',
      to: '/app/security',
      optional: true,
    },
    {
      done: Object.values(state.balances ?? {}).some((v) => Number(v) > 0),
      title: 'Make your first deposit',
      why: 'Buy USDC with naira, or deposit USDC or XLM from a wallet, to start paying.',
      to: '/app/buy',
    },
  ]
  return steps
}

/** What is left to set up, why each step matters, and how far along you are. Gone once every step is done. */
export function SetupChecklist() {
  const steps = useSetupSteps()
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN) === '1')
  if (!steps || hidden) return null
  const required = steps.filter((s) => !s.optional)
  const count = required.filter((s) => s.done).length
  if (count === required.length) return null
  const next = required.find((s) => !s.done)!

  return (
    <Panel
      className="lg:col-span-3"
      label="Finish setting up"
      aside={
        <button onClick={() => (localStorage.setItem(HIDDEN, '1'), setHidden(true))} className="grid size-6 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Hide setup checklist">
          <X className="size-3.5" />
        </button>
      }
    >
      <div className="p-5">
        <div className="flex items-center gap-3">
          <ListChecks className="size-5 shrink-0 text-acid-ink" />
          <p className="text-sm">
            <span className="font-semibold">
              {count} of {steps.length} done.
            </span>{' '}
            <span className="text-dim">Next: {next.title.charAt(0).toLowerCase() + next.title.slice(1)}.</span>
          </p>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-raise" role="progressbar" aria-valuemin={0} aria-valuemax={required.length} aria-valuenow={count} aria-label="Setup progress">
          <motion.div className="h-full rounded-full bg-acid" initial={{ width: 0 }} animate={{ width: `${(count / required.length) * 100}%` }} transition={{ duration: 0.6 }} />
        </div>
        <ul className="mt-4 grid gap-2 sm:grid-cols-2">
          {steps.map((s) => (
            <li key={s.title}>
              <Link
                to={s.to}
                className={cx('flex h-full items-start gap-3 rounded-xl border p-3 transition-colors', s.done ? 'border-line opacity-60' : 'border-line hover:border-acid', s === next && 'border-acid/60 bg-acid/5')}
              >
                <span className={cx('mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border', s.done ? 'border-mint bg-mint text-ink' : 'border-line-strong')}>{s.done && <Check className="size-3" strokeWidth={3} />}</span>
                <span className="min-w-0 flex-1">
                  <span className={cx('block text-sm font-medium', s.done && 'line-through')}>
                    {s.title}
                    {s.optional && !s.done && <span className="ml-2 rounded-full bg-raise px-2 py-0.5 text-xs font-medium text-dim">Recommended</span>}
                  </span>
                  <span className="block text-xs text-dim">{s.why}</span>
                </span>
                {!s.done && <ChevronRight className="mt-0.5 size-4 shrink-0 text-faint" />}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}
