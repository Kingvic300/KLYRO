/** The page you pass through on the way in: a dark panel with a title and one big drawing, and beside it the thing to do. Used by the developer console and the wallet's lock screen. */
import { type ReactNode } from 'react'
import { motion } from 'motion/react'
import { Logo } from './Logo'
import { ThemeToggle, cx, ease } from './ui'

/** `wide`: on a phone, leave out the header and the panel, so the thing to do has the whole screen. */
export function EntryFrame({ title, text, art, label, links, wide, below, children }: { title: string; text: ReactNode; art: ReactNode; /** Beside the logo. */ label?: ReactNode; links?: ReactNode; wide?: boolean; below?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className={cx('flex h-16 shrink-0 items-center gap-3 px-5 sm:px-8 2xl:px-12', wide && 'max-lg:hidden')}>
        <Logo />
        {label}
        <nav aria-label="Links" className="ml-auto flex items-center">
          {links}
          <ThemeToggle />
        </nav>
      </header>
      <main data-no-motion className={cx('grid flex-1 gap-3 px-3 pb-3 sm:px-5 sm:pb-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]', !wide && 'max-lg:content-start')}>
        <aside className={cx('theme-dark flex flex-col overflow-hidden rounded-hero bg-panel p-6 text-fg sm:p-10 lg:sticky lg:top-5 lg:h-[calc(100dvh-5.25rem)] lg:min-h-[620px] 2xl:p-14', wide && 'max-lg:hidden')}>
          <h1 className="font-display text-[clamp(2.25rem,4.4vw,5rem)] leading-[1.02] font-semibold tracking-tight text-balance">{title}</h1>
          <p className="mt-4 max-w-[44ch] text-lg text-dim">{text}</p>
          <div className="hidden min-h-0 flex-1 grid-rows-[minmax(0,1fr)] place-items-center py-8 lg:grid">{art}</div>
          {below}
        </aside>
        <motion.section key={title} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }} className={cx('flex items-center justify-center px-2 sm:px-8 2xl:px-16', wide ? 'py-6 lg:py-10 [@media(max-height:820px)]:py-3!' : 'py-10')}>
          <div className="w-full max-w-2xl">{children}</div>
        </motion.section>
      </main>
    </div>
  )
}
