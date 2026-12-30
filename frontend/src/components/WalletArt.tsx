/** The lock screen's drawing: a wallet holding the coins Klyro keeps, in two rows. They rise as the PIN is typed, drop back on a wrong PIN, and all of them rise when it opens. */
import { motion, useReducedMotion } from 'motion/react'
import { cx } from './ui'

/** The row behind shows over the gaps of the row in front. `top`: how high each coin goes, the middle ones highest. */
const ROWS = [
  { x: 144, rest: 94, top: [54, 38, 32, 38, 54], coins: ['usdc', 'eth', 'sol', 'inj', 'usdt'] },
  { x: 120, rest: 152, top: [130, 116, 108, 108, 116, 130], coins: ['xlm', 'base', 'btc', 'sui', 'mon', 'gnot'] },
]

/** `progress`: how much of the PIN is typed, 0 to 1. */
export function WalletArt({ progress = 0, open = false, className }: { progress?: number; open?: boolean; className?: string }) {
  const calm = useReducedMotion()
  return (
    <svg viewBox="0 0 480 390" className={cx('overflow-visible', className)} aria-hidden>
      <rect x="66" y="132" width="348" height="140" rx="40" fill="var(--k-line-strong)" />
      {ROWS.map((row) =>
        row.coins.map((c, i) => {
          const x = row.x + i * 48
          const up = open || i < Math.round(progress * row.coins.length)
          return (
            <motion.g
              key={c}
              initial={calm ? false : { y: -40, opacity: 0 }}
              animate={{ y: up ? row.top[i] : row.rest, opacity: 1 }}
              transition={calm ? { duration: 0 } : { type: 'spring', stiffness: 260, damping: 19, delay: open ? i * 0.03 : 0, opacity: { duration: 0.2 } }}
            >
              <circle cx={x} cy="0" r="47" fill="var(--k-panel)" />
              <circle cx={x} cy="0" r="42" fill="#fff" />
              <image href={`/tokens/${c}.webp`} x={x - 42} y="-42" width="84" height="84" style={{ clipPath: 'circle(50%)' }} />
            </motion.g>
          )
        }),
      )}
      <rect x="50" y="172" width="380" height="204" rx="48" fill="var(--k-fg)" />
      {/* The clasp: slides off when the wallet opens. */}
      <motion.g initial={false} animate={{ x: open ? 34 : 0 }} transition={calm ? { duration: 0 } : { type: 'spring', stiffness: 300, damping: 18 }}>
        <rect x="322" y="236" width="132" height="76" rx="38" fill="var(--k-accent)" stroke="var(--k-panel)" strokeWidth="10" />
        <circle cx="362" cy="274" r="12" fill="var(--k-on-accent)" />
      </motion.g>
    </svg>
  )
}
