import { useState } from 'react'
import { api } from '../lib/api'
import { useAdmin } from '../lib/context'
import { can } from '../lib/roles'
import { NetworkLogo } from './TokenLogo'
import { Button, Card, ErrorBox, Input, Sk, toast, useLoad } from './ui'

type Eth = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> }
const WITHDRAW_TO = '0x205c2878' // withdrawTo(address,uint256)

const fmt = (wei: string, digits = 5) => {
  const w = BigInt(wei)
  const s = (w / 10n ** 18n).toString() + '.' + (w % 10n ** 18n).toString().padStart(18, '0').slice(0, digits)
  return s
}
const toWei = (eth: string) => {
  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(eth.trim())
  return m ? BigInt(m[1]!) * 10n ** 18n + BigInt((m[2] ?? '').padEnd(18, '0')) : null
}
const call = (to: string, wei: bigint) => WITHDRAW_TO + to.toLowerCase().replace(/^0x/, '').padStart(64, '0') + wei.toString(16).padStart(64, '0')

/**
 * The paymaster's gas deposit, and the owner's withdrawal. The owner signs in their own wallet (MetaMask or
 * similar): the server never holds that key, and this page can only ask for the transaction.
 */
export function EvmGas() {
  const { role } = useAdmin()
  const d = useLoad(() => api.evmGas(), [])
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />
  if (!d.data) return <Sk className="mt-8 h-24 w-full rounded-xl" />
  if (!d.data.enabled) return null
  const g = d.data
  return (
    <>
      <h2 className="mt-10 mb-4 font-display text-xl font-semibold tracking-[-0.02em]">Gas deposit for Ethereum wallets</h2>
      <div className="grid gap-4 md:grid-cols-2">
        {g.networks.map((n) =>
          'error' in n ? (
            <Card key={n.id} title={<span className="flex items-center gap-2.5"><NetworkLogo network={n.name} className="size-6" /> {n.name}</span>}>
              <p className="p-4 text-sm text-bad">Could not read: {n.error}</p>
            </Card>
          ) : (
            <Card key={n.id} title={<span className="flex items-center gap-2.5"><NetworkLogo network={n.name} className="size-6" /> {n.name}</span>}>
              <dl className="divide-y divide-line text-sm">
                <Row k="Deposit" v={`${fmt(n.deposit)} ${n.symbol}`} />
                <Row k="Safe to withdraw" v={`${fmt(n.withdrawable)} ${n.symbol}`} />
                <Row k="Relayer holds" v={`${fmt(n.relayer)} ${n.symbol}`} />
              </dl>
              {n.note && <p className="px-4 py-2 text-xs text-dim">{n.note}</p>}
              {can(role, 'team') && n.deployed ? <Withdraw net={n} owner={g.owner} paymaster={g.paymaster} done={d.reload} /> : <p className="px-4 pb-3 text-xs text-dim">{n.deployed ? 'Only the Owner role can withdraw.' : ''}</p>}
            </Card>
          ),
        )}
      </div>
    </>
  )
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between gap-3 px-5 py-3">
    <dt className="text-dim">{k}</dt>
    <dd className="font-semibold num">{v}</dd>
  </div>
)

interface GasNet {
  id: string
  name: string
  chainId: number
  symbol: string
  explorer: string
  deposit: string
  withdrawable: string
}

function Withdraw({ net: n, owner, paymaster, done }: { net: GasNet; owner: string; paymaster: string; done: () => void }) {
  const [amount, setAmount] = useState(fmt(n.withdrawable, 6).replace(/\.?0+$/, '') || '0')
  const [to, setTo] = useState(owner)
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hash, setHash] = useState('')
  const wei = toWei(amount)
  const okTo = /^0x[0-9a-fA-F]{40}$/.test(to.trim())
  const over = wei !== null && wei > BigInt(n.withdrawable)
  const bad = wei === null || wei <= 0n || wei > BigInt(n.deposit) || !okTo
  const send = async () => {
    const eth = (window as unknown as { ethereum?: Eth }).ethereum
    if (!eth) return toast.bad('No browser wallet found. Open this page where the owner’s wallet is installed.')
    setBusy(true)
    try {
      const [from] = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
      if (!from || from.toLowerCase() !== owner.toLowerCase()) throw new Error(`Connect the owner wallet ${owner} in your browser wallet.`)
      await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + n.chainId.toString(16) }] })
      const h = (await eth.request({ method: 'eth_sendTransaction', params: [{ from, to: paymaster, data: call(to.trim(), wei!) }] })) as string
      setHash(h)
      setReview(false)
      toast.ok('Withdrawal sent. It shows here once it is confirmed.')
      setTimeout(done, 15_000)
    } catch (e) {
      toast.bad((e as Error).message.slice(0, 200))
    } finally {
      setBusy(false)
    }
  }
  if (hash)
    return (
      <p className="px-4 pb-4 text-sm">
        Sent.{' '}
        <a className="font-semibold text-acid-ink hover:underline" href={`${n.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">
          View on the explorer
        </a>
      </p>
    )
  return (
    <div className="space-y-3 border-t border-line p-5">
      <Input label={`Amount (${n.symbol})`} value={amount} onChange={(e) => (setAmount(e.target.value), setReview(false))} inputMode="decimal" />
      <Input label="Send to" value={to} onChange={(e) => (setTo(e.target.value), setReview(false))} hint="Defaults to the owner address." />
      {!review ? (
        <Button variant="primary" disabled={bad} onClick={() => setReview(true)}>
          Review withdrawal
        </Button>
      ) : (
        <div className="space-y-2 rounded-2xl bg-raise/60 p-4 text-sm">
          <p>
            Take <b>{amount} {n.symbol}</b> out of the {n.name} gas deposit and send it to <span className="font-mono [overflow-wrap:anywhere]">{to.trim()}</span>. Your wallet will ask you to sign. It cannot be undone.
          </p>
          {over && <p className="font-semibold text-bad">This is more than the safe amount ({fmt(n.withdrawable)} {n.symbol}). Sends may fail until the deposit is topped up.</p>}
          <div className="flex gap-2">
            <Button variant="primary" busy={busy} onClick={() => void send()}>
              {over ? 'Withdraw anyway' : 'Withdraw'}
            </Button>
            <Button onClick={() => setReview(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  )
}
