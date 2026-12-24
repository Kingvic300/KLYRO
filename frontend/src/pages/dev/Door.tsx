/** The way in to the developer console: one dark panel that says where you are, and beside it the one thing to do next. */
import { type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import { Check } from 'lucide-react'
import { EntryFrame } from '../../components/EntryFrame'
import { PageArt } from '../../components/PageArt'
import { cx, ease } from '../../components/ui'

const STEPS = [
  ['Request access', 'Say what you are building.'],
  ['Sign in with Klyro', 'Your fingerprint or face. No password.'],
  ['Enter your invite code', 'It comes by email once you are approved.'],
  ['Make an app', 'Copy its API key and call the API.'],
] as const

/** Set once a request is sent from this browser. Only then is "Request access" known to be done. */
export const ASKED = 'klyro.devAsked'

/** `step`: how far along the person is. Left out for someone who has been in before. */
export function Door({ title, text, step, children }: { title: string; text: ReactNode; step?: number; children: ReactNode }) {
  const asked = localStorage.getItem(ASKED) === '1'
  const nav = 'rounded-full px-3 py-2 text-[15px] text-dim transition-colors hover:text-fg'
  return (
    <EntryFrame
      title={title}
      text={text}
      art={<PageArt art="code" className="h-full max-h-[340px] w-full" />}
      label={<Link to="/developers" className="hidden rounded-lg px-2 py-1 text-[15px] text-dim hover:text-fg sm:block">Developers</Link>}
      links={<><Link to="/docs" className={nav}>Docs</Link><Link to="/docs/api" className={cx(nav, 'max-sm:hidden')}>API reference</Link></>}
      below={
        step !== undefined && (
            <ol className="mt-6 grid grid-cols-4 gap-2 sm:gap-4 lg:mt-0">
              {STEPS.map(([name, about], i) => {
                const done = i < step && (i > 0 || asked)
                const here = i === step
                return (
                  <li key={name} aria-current={here ? 'step' : undefined} className={cx('min-w-0', !here && 'max-sm:sr-only', here && 'max-sm:col-span-4')}>
                    <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-line-strong max-sm:hidden">
                      <motion.span className="block h-full origin-left bg-acid" initial={{ scaleX: 0 }} animate={{ scaleX: i <= step ? 1 : 0 }} transition={{ duration: 0.6, ease, delay: 0.15 * i }} />
                    </span>
                    <span className={cx('mt-3 flex items-center gap-1.5 font-medium max-sm:mt-0', here || done ? 'text-fg' : 'text-dim')}>
                      {done && <Check aria-label="Done:" className="size-4 shrink-0 text-acid" strokeWidth={3} />}
                      <span className="sm:hidden">Step {i + 1} of {STEPS.length}:</span> {name}
                    </span>
                    <span className="mt-0.5 block text-sm text-dim max-lg:hidden">{about}</span>
                  </li>
                )
              })}
            </ol>
        )
      }
    >
      {children}
    </EntryFrame>
  )
}
