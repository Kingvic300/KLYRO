import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { FlaskConical, Globe, Server } from 'lucide-react'
import { useFeatures, useMock } from '../lib/api'
import { cx, rise } from './ui'

export function Notice({ icon, tone = 'info', children }: { icon?: ReactNode; tone?: 'info' | 'warn'; children: ReactNode }) {
  return (
    <motion.div variants={rise} className={cx('mb-5 flex gap-3 rounded-2xl p-4 text-sm leading-relaxed', tone === 'warn' ? 'bg-warn/10 text-warn' : 'bg-raise text-dim')}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span>{children}</span>
    </motion.div>
  )
}

export function MainnetNotice({ what }: { what: string }) {
  return (
    <Notice icon={<Globe className="size-4" />}>
      {what} come from Solana mainnet, because devnet has no liquidity or name registry. You can look things up here, but nothing is executed from a devnet wallet.
    </Notice>
  )
}

export function ServerNotice() {
  const f = useFeatures()
  const mock = useMock()
  if (f && mock?.naira)
    return (
      <Notice tone="warn" icon={<FlaskConical className="size-4" />}>
        <strong className="font-semibold">Test mode.</strong> The Klyro server is simulating naira payments: rates, bank details, identity checks and orders are pretend values, and no
        real money moves. Don’t transfer naira or send USDC to anything shown here.
      </Notice>
    )
  if (!f || f.naira) return null
  return (
    <Notice tone="warn" icon={<Server className="size-4" />}>
      Naira payments run through Paycrest on a Klyro server, which holds the Paycrest key. Paycrest has no sandbox, so every order moves real money. Naira payments are not switched on for this server, so quotes and orders are off.
    </Notice>
  )
}
