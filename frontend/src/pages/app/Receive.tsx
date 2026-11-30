import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import QRCode from 'qrcode'
import { Share2 } from 'lucide-react'
import { Button, CopyText, PageHead, Panel, ease } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { explorer } from '../../lib/solana'

export default function Receive() {
  const account = useStore((s) => s.account)!
  const [svg, setSvg] = useState('')

  useEffect(() => {
    QRCode.toString(`solana:${account.vault}`, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#111114', light: '#0000' } }).then(setSvg)
  }, [account.vault])

  async function share() {
    try {
      if (navigator.share) await navigator.share({ title: 'My Klyro address', text: account.vault })
      else {
        await navigator.clipboard.writeText(account.vault)
        toast.success('Address copied')
      }
    } catch {
      /* share sheet closed */
    }
  }

  return (
    <>
      <PageHead title="Receive">Send SOL or any SPL token on devnet to this address. It belongs to your smart account vault.</PageHead>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_1fr]">
        <Panel>
          <div className="flex flex-col items-center p-8">
            <motion.div
              initial={{ scale: 0.8, rotate: -6, opacity: 0 }}
              animate={{ scale: 1, rotate: 0, opacity: 1 }}
              transition={{ type: 'spring', stiffness: 180, damping: 16, delay: 0.15 }}
              className="relative rounded-3xl bg-white p-5 shadow-[var(--k-shadow)]"
            >
              <div className="size-60 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: svg }} />
              <motion.span
                initial={{ top: '8%' }}
                animate={{ top: ['8%', '88%', '8%'] }}
                transition={{ duration: 2.4, ease: 'easeInOut', repeat: Infinity }}
                className="absolute inset-x-5 h-0.5 rounded-full bg-acid shadow-[0_0_16px_4px] shadow-acid/60"
              />
            </motion.div>
            <CopyText value={account.vault} className="mt-6 max-w-full justify-center" />
            <div className="mt-5 flex gap-2">
              <Button variant="primary" onClick={share}>
                <Share2 className="size-4" /> Share
              </Button>
              <a href={explorer('address', account.vault)} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center rounded-full px-4 text-sm text-dim hover:text-fg">
                View on explorer
              </a>
            </div>
          </div>
        </Panel>
        <Panel label="Before you send">
          <ul className="space-y-4 p-5 text-[15px] leading-relaxed">
            {[
              ['Devnet only', 'This wallet runs on Solana devnet. Mainnet funds sent here are not visible in Klyro.'],
              ['Any SPL token works', 'Token accounts are created for the vault the first time a token arrives.'],
              ['Need test SOL?', 'Use the airdrop on Overview, or faucet.solana.com.'],
            ].map(([t, d], i) => (
              <motion.li key={t} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 + i * 0.08, duration: 0.5, ease }}>
                <p className="font-semibold">{t}</p>
                <p className="text-dim">{d}</p>
              </motion.li>
            ))}
          </ul>
        </Panel>
      </div>
    </>
  )
}
