/** The way in to the developer console: one dark panel that says where you are, and beside it the one thing to do next. */
import { type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'motion/react'
import { Check } from 'lucide-react'
import { Logo } from '../../components/Logo'
import { PageArt } from '../../components/PageArt'
import { ThemeToggle, cx, ease } from '../../components/ui'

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
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-16 shrink-0 items-center gap-3 px-5 sm:px-8 2xl:px-12">
        <Logo />
        <Link to="/developers" className="hidden rounded-lg px-2 py-1 text-[15px] text-dim hover:text-fg sm:block">Developers</Link>
        <nav aria-label="Developer" className="ml-auto flex items-center">
          <Link to="/docs" className={nav}>Docs</Link>
          <Link to="/docs/api" className={cx(nav, 'max-sm:hidden')}>API reference</Link>
          <ThemeToggle />
        </nav>
      </header>
      <main data-no-motion className="grid flex-1 gap-3 max-lg:content-start px-3 pb-3 sm:px-5 sm:pb-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <aside className="theme-dark flex flex-col overflow-hidden rounded-hero bg-panel p-6 text-fg sm:p-10 lg:sticky lg:top-5 lg:h-[calc(100dvh-5.25rem)] lg:min-h-[620px] 2xl:p-14">
          <h1 className="font-display text-[clamp(2.25rem,4.4vw,5rem)] leading-[1.02] font-semibold tracking-tight text-balance">{title}</h1>
          <p className="mt-4 max-w-[44ch] text-lg text-dim">{text}</p>
          <div className="hidden min-h-0 flex-1 place-items-center py-8 lg:grid">
            <PageArt art="code" className="h-full max-h-[340px] w-full" />
          </div>
          {step !== undefined && (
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
          )}
        </aside>
        <motion.section key={title} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }} className="flex items-center justify-center px-2 py-10 sm:px-8 2xl:px-16">
          <div className="w-full max-w-2xl">{children}</div>
        </motion.section>
      </main>
    </div>
  )
}
