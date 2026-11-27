import { useState } from 'react'
import { motion } from 'motion/react'
import { ArrowUpRight, KeyRound } from 'lucide-react'
import { approve } from '../../components/Approval'
import { PageHead, cx } from '../../components/ui'
import { sessionPlan } from '../../lib/plan'
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, newSessionKey } from '../../lib/solana'

/** Each app's own site icon, fetched by domain. Falls back to a letter tile. */
const icon = (url: string) => `https://www.google.com/s2/favicons?domain=${new URL(url).hostname}&sz=128`

function AppLogo({ name, url, i }: { name: string; url: string; i: number }) {
  const [failed, setFailed] = useState(false)
  return failed ? (
    <span className={cx('grid size-14 place-items-center rounded-2xl font-display text-xl font-bold', i % 2 ? 'bg-fg text-ink' : 'bg-acid text-on-acid')}>{name[0]}</span>
  ) : (
    <span className="grid size-14 place-items-center overflow-hidden rounded-2xl border border-line bg-white p-2 shadow-[var(--k-shadow)]">
      <img src={icon(url)} alt="" width={40} height={40} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} className="size-10 rounded-lg object-contain" />
    </span>
  )
}

const apps = [
  { name: 'Jupiter', what: 'Swap aggregator', url: 'https://jup.ag', programs: [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] },
  { name: 'Tensor', what: 'NFT marketplace', url: 'https://tensor.trade', programs: [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] },
  { name: 'Magic Eden', what: 'NFT marketplace', url: 'https://magiceden.io', programs: [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] },
  { name: 'Marinade', what: 'Liquid staking', url: 'https://marinade.finance', programs: [SYSTEM_PROGRAM_ID] },
  { name: 'Kamino', what: 'Lending', url: 'https://kamino.finance', programs: [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] },
  { name: 'Drift', what: 'Perpetuals', url: 'https://drift.trade', programs: [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] },
  { name: 'Orca', what: 'Liquidity pools', url: 'https://orca.so', programs: [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] },
  { name: 'Phoenix', what: 'Order book', url: 'https://phoenix.trade', programs: [SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID] },
]

export default function Dapps() {
  return (
    <>
      <PageHead title="dApps">Open an app, or give it a session key so it can act within limits you set, without a prompt for every click.</PageHead>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {apps.map((a, i) => (
          <motion.div
            key={a.name}
            initial={{ opacity: 0, y: 24, rotateX: -12 }}
            animate={{ opacity: 1, y: 0, rotateX: 0 }}
            transition={{ delay: i * 0.05, type: 'spring', stiffness: 160, damping: 18 }}
            whileHover={{ y: -6 }}
            className="card flex flex-col p-5 [perspective:800px]"
          >
            <AppLogo name={a.name} url={a.url} i={i} />
            <p className="mt-5 font-display text-lg font-semibold">{a.name}</p>
            <p className="text-sm text-dim">{a.what}</p>
            <div className="mt-6 flex gap-2">
              <button
                onClick={() => approve(sessionPlan(a.name, newSessionKey(), 25, 24, a.programs))}
                className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full bg-raise text-sm font-medium transition-colors hover:bg-acid hover:text-on-acid"
              >
                <KeyRound className="size-3.5" /> Session key
              </button>
              <a href={a.url} target="_blank" rel="noreferrer" className="grid size-9 place-items-center rounded-full border border-line text-dim hover:text-fg" aria-label={`Open ${a.name}`}>
                <ArrowUpRight className="size-4" />
              </a>
            </div>
          </motion.div>
        ))}
      </div>
    </>
  )
}
