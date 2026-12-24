/** The wallet's lock screen as a page: on a computer the drawing sits beside the unlock controls; on a phone the controls have the screen to themselves. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { EntryFrame } from '../../components/EntryFrame'
import { WalletArt } from '../../components/WalletArt'
import LockScreen from './LockScreen'

export default function Unlock() {
  const [now, setNow] = useState({ progress: 0, open: false })
  return (
    <EntryFrame
      wide
      title="Unlock your money"
      text="Everything you hold on Klyro, on every network, is behind this lock."
      art={<WalletArt {...now} className="h-full max-h-[460px] w-full max-w-[600px]" />}
      links={<Link to="/security" className="rounded-full px-3 py-2 text-[15px] text-dim transition-colors hover:text-fg">Security</Link>}
    >
      <LockScreen inside onChange={setNow} />
    </EntryFrame>
  )
}
