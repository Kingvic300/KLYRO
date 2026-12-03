import type { ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Avatar } from './Pro'
import { useStore } from '../lib/store'

/**
 * Nothing to show yet: your own Klyro face (the one in the header), what it means, and the one
 * thing to do next. A person's page passes their seed to show their face instead.
 */
export function KlyroEmpty({ title, children, action, badge, seed }: { title: string; children?: ReactNode; action?: ReactNode; badge?: ReactNode; seed?: string }) {
  const still = useReducedMotion()
  const mine = useStore((s) => s.stellar?.address ?? s.account?.passkey.label ?? null)
  const face = seed ?? mine ?? 'klyro'
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <motion.div className="relative mb-4" animate={still ? undefined : { y: [0, -4, 0] }} transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}>
        <span aria-hidden className="absolute -inset-2 rounded-full bg-acid/20 blur-md" />
        <Avatar seed={face} name={title} size={64} className="relative shadow-[var(--k-shadow)]" />
        {badge && <span className="absolute -right-1.5 -bottom-1 grid size-7 place-items-center rounded-full border-2 border-[var(--k-panel)] bg-panel text-dim [&_svg]:size-3.5">{badge}</span>}
      </motion.div>
      <p className="font-medium">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-dim">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
