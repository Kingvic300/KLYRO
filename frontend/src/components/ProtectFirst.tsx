/**
 * A pop-up the moment somebody opens or copies a Bitcoin, Solana or Gno.land address that nothing would bring back: these keys
 * come from this phone's passkey, so without a recovery code or a backup passkey the money is lost with it.
 */
import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { Link } from 'react-router-dom'
import { passkeyVaults } from '../lib/backupPasskey'
import { recoveryCode } from '../lib/recoveryCode'
import { myAddress } from '../lib/stellar'
import { Modal } from './Modal'
import { NetworkLogo } from './TokenLogo'
import { Button } from './ui'

const LATER = (wallet: string) => `klyro.protectFirst.${wallet}`
const DAY = 86_400_000
const putOff = (wallet: string) => {
  try {
    return Date.now() - Number(localStorage.getItem(LATER(wallet)) ?? 0) < DAY
  } catch {
    return false
  }
}

/** Solana's key comes from the Bitcoin one, so whatever covers Bitcoin covers it. */
export function ProtectFirst({ network }: { network: 'Bitcoin' | 'Solana' | 'Gno' }) {
  const wallet = myAddress()
  const [open, setOpen] = useState(false)
  const key = network === 'Gno' ? 'gno' : 'btc'
  useEffect(() => {
    if (!wallet || putOff(wallet)) return
    let live = true
    // What could not be read warns of nothing: no alarm without knowing.
    Promise.all([recoveryCode.get(wallet), passkeyVaults(wallet)]).then(
      ([{ code }, backups]) => live && !code?.[key] && !backups.some((b) => b[key]) && setOpen(true),
      () => {},
    )
    return () => {
      live = false
    }
  }, [wallet, key])
  const later = () => {
    try {
      localStorage.setItem(LATER(wallet!), String(Date.now()))
    } catch {
      /* storage blocked: asked again next time */
    }
    setOpen(false)
  }
  const name = network === 'Gno' ? 'Gno.land' : network
  return (
    <AnimatePresence>
      {open && (
        <Modal title={`Protect your ${name} money first`} icon={<NetworkLogo network={network} className="size-6" />} onClose={later}>
          <div className="space-y-5 px-6 pt-2 pb-5">
            <p className="text-sm text-dim">If you lose this fingerprint or face sign-in, any money at your {name} address is gone. Nobody can bring it back, not even Klyro.</p>
            <p className="text-sm text-dim">A recovery code fixes that. Make it on the phone that made this wallet. It takes a few minutes.</p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Link to="/app/security/recovery" className="inline-flex h-12 shrink-0 items-center justify-center rounded-full bg-acid px-5 text-sm font-semibold text-on-acid sm:flex-1">Make a recovery code</Link>
              <Button onClick={later} className="h-12 shrink-0 sm:flex-1">Not now</Button>
            </div>
          </div>
        </Modal>
      )}
    </AnimatePresence>
  )
}
