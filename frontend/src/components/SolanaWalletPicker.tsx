import { useEffect, useState } from 'react'
import { Wallet } from 'lucide-react'
import { Modal } from './Modal'
import { Skeleton } from './ui'
import { connectError, findSolanaWallets, type SolWallet } from '../lib/solanaProviders'

const GET = [
  ['Phantom', 'https://phantom.com/download'],
  ['Solflare', 'https://www.solflare.com/download'],
  ['Backpack', 'https://backpack.app/download'],
] as const

/** Pick one of the Solana wallets in this browser. Klyro only asks for its public address; `signing` lists the ones that can also send. */
export function SolanaWalletPicker({ onClose, onPick, signing }: { onClose: () => void; onPick: (address: string, wallet: SolWallet) => void; signing?: boolean }) {
  const [wallets, setWallets] = useState<SolWallet[] | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    findSolanaWallets().then((w) => setWallets(signing ? w.filter((x) => x.send) : w), () => setWallets([]))
  }, [signing])
  const pick = async (w: SolWallet) => {
    setBusy(w.id)
    setError('')
    try {
      onPick(await w.connect(), w)
    } catch (e) {
      setError(connectError(e))
      setBusy('')
    }
  }
  return (
    <Modal title="Connect a wallet" sub={signing ? 'Klyro reads your public address. Your wallet shows you every transfer before it sends.' : 'Klyro only reads your public address. It never asks your wallet to sign.'} icon={<Wallet className="size-5" />} onClose={onClose}>
      <div className="px-6 pt-2 pb-5">
        {!wallets ? (
          <div className="space-y-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : wallets.length ? (
          <ul className="space-y-2">
            {wallets.map((w) => (
              <li key={w.id}>
                <button type="button" disabled={!!busy} onClick={() => void pick(w)} className="flex h-14 w-full items-center gap-3 rounded-2xl border border-line px-4 text-left font-medium transition-colors hover:bg-raise disabled:opacity-60">
                  {w.icon ? <img src={w.icon} alt="" className="size-8 rounded-lg" /> : <span className="grid size-8 place-items-center rounded-lg bg-raise text-xs font-semibold">{w.name.slice(0, 2)}</span>}
                  <span className="flex-1">{w.name}</span>
                  {busy === w.id && <span className="text-xs text-dim">Check your wallet…</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-3 text-sm">
            <p>No Solana wallet was found in this browser. Install one, then reload this page{signing ? '' : ', or paste an address instead'}.</p>
            <ul className="flex flex-wrap gap-2">
              {GET.map(([n, href]) => (
                <li key={n}>
                  <a href={href} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center rounded-full border border-line px-4 font-medium hover:bg-raise">
                    Get {n}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      </div>
    </Modal>
  )
}
