/**
 * Every device lost: the recovery code opens the money on Base, Monad, Bitcoin and Gno.land. The code and the keys it
 * unlocks stay in this page's memory. Base and Monad can go back to the wallet's current devices; anything can be
 * moved out to an address. Every move is reviewed first.
 */
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { hexToBytes } from '@noble/hashes/utils.js'
import { ArrowLeft, KeyRound } from 'lucide-react'
import { Logo } from '../components/Logo'
import { HalfFromDrive, useGoogle } from '../components/DriveHalf'
import { reasonOf } from '../components/RecoveryCode'
import { Spin } from '../components/Spin'
import { toast } from '../components/Toast'
import { NetworkLogo, TokenLogo } from '../components/TokenLogo'
import { Button, Field, Panel } from '../components/ui'
import { btcAddressOf } from '../lib/btc'
import { buildSend, parseBtcAddress, planSend } from '../lib/btcSend'
import { GNO } from '../lib/gno'
import { FEE, gnoAddressOf, gnoBalance, gnoSend, gnotText, isGnoAddress } from '../lib/gnoChain'
import { byCode, openVault, secretFrom, secretFromAny, type CodeNetwork, type CodeSui } from '../lib/recoveryCode'
import type { Vault } from '../lib/recoveryKey'
import { deliver } from '../lib/sol'
import { buildSol, parseSolAddress, planSol, SOL_DECIMALS, solSeed, solText, unitsText, type SolAsset, type SolInfo } from '../lib/solTx'
import { evmCoins, evmWallet, myAddress, myPasskey, StellarError, type EvmAsset, type EvmNetwork } from '../lib/stellar'

const SATS = 100_000_000
const btcText = (sats: number) => (sats / SATS).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')

interface Opened {
  vault: Vault
  networks: (CodeNetwork & { net?: EvmNetwork })[]
  /** Null when Sui could not be read. */
  sui: CodeSui[] | null
}
interface Review {
  title: string
  symbol: string
  network: string
  lines: [string, string][]
  note?: string
  /** Sends it, and returns a link or id to show. */
  run: () => Promise<string>
}

export default function RecoverWithCode() {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<Opened | null>(null)
  const secret = useRef<Uint8Array | null>(null)
  useEffect(() => () => void secret.current?.fill(0), [])

  const google = useGoogle()
  const wallet = myPasskey() ? myAddress() : null
  const openWith = async (s: Uint8Array) => {
    const [o, cfg] = await Promise.all([openVault(s), evmWallet.config().catch(() => null)])
    secret.current = s
    setTyped('')
    setOpen({ vault: o.vault, sui: o.sui, networks: o.networks.map((n) => ({ ...n, net: cfg?.networks?.find((x) => x.id === n.id) })) })
  }
  const read = async () => {
    setBusy(true)
    try {
      await openWith(await secretFrom(typed))
    } catch (e) {
      toast.error('Could not open it', reasonOf(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="min-h-dvh space-y-6 px-5 py-8 sm:px-8 2xl:px-16">
      <div className="flex items-center justify-between">
        <Logo />
        <Link to="/recover-wallet" className="flex items-center gap-1 text-sm text-dim hover:text-fg">
          <ArrowLeft className="size-4" /> Back
        </Link>
      </div>
      <div>
        <h1 className="font-display text-3xl font-semibold">Use your recovery code</h1>
        <p className="mt-2 text-sm text-dim">It opens your money on Base, Monad, Injective, Bitcoin, Solana and Gno.land. Type the whole code, or your half if Klyro guards the other. For a half, recover your Klyro account on this device first.</p>
      </div>
      {open ? (
        <Money open={open} secret={() => secret.current!} />
      ) : (
        <Panel>
          <div className="space-y-4 p-5">
            {google && wallet && (
              <>
                <HalfFromDrive client={google} wallet={wallet} onHalves={async (h) => openWith(await secretFromAny(h))} />
                <p className="text-center text-xs text-dim">or type it</p>
              </>
            )}
            {google && !wallet && (
              <p className="text-sm text-dim">Saved your half to Google Drive? <Link to="/recover-wallet" className="text-fg underline underline-offset-4">Get your Klyro account back on this phone first</Link>. Then it opens from here.</p>
            )}
            <Field label="Recovery code or your half" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
            <p className="text-xs text-dim">Check that the address bar says {location.host}. What you type stays on this device: Klyro never receives it.</p>
            <Button variant={google && wallet ? 'ghost' : 'primary'} className="h-11 w-full" disabled={busy || !typed.trim()} onClick={read}>
              {busy ? <Spin className="size-4" /> : <KeyRound className="size-4" />} {busy ? 'Opening…' : 'Open my money'}
            </Button>
          </div>
        </Panel>
      )}
    </div>
  )
}

function Money({ open, secret }: { open: Opened; secret: () => Uint8Array }) {
  const { vault } = open
  const [networks, setNetworks] = useState(open.networks)
  const [suis, setSuis] = useState(open.sui)
  const [coin, setCoin] = useState<Awaited<ReturnType<typeof byCode.btcInfo>> | null>(null)
  const [solana, setSolana] = useState<SolInfo | null>(null)
  const [ugnot, setUgnot] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [review, setReview] = useState<Review | null>(null)
  const [busy, setBusy] = useState(false)
  const gnoFrom = vault.gno ? gnoAddressOf(hexToBytes(vault.gno)) : null

  const load = () => {
    if (vault.btc) byCode.btcInfo(secret()).then(setCoin, (e: Error) => setError(e.message))
    // Most wallets have no Solana account: only a real failure is worth a word.
    if (vault.btc) byCode.solInfo(secret()).then(setSolana, (e: Error) => !(e instanceof StellarError && ['no_sol_wallet', 'sol_off'].includes(e.code)) && setError('Solana could not be read right now.'))
    if (gnoFrom) gnoBalance(GNO, gnoFrom).then(setUgnot, () => setError('Gno.land could not be read right now.'))
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [])

  const prepare = async (f: () => Promise<Review | null>) => {
    setBusy(true)
    try {
      setReview(await f())
    } catch (e) {
      toast.error('Not possible yet', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const confirm = async () => {
    setBusy(true)
    try {
      const id = await review!.run()
      toast.success('Done', id)
      setReview(null)
      openVault(secret()).then((o) => (setSuis(o.sui), setNetworks((was) => o.networks.map((n) => ({ ...n, net: was.find((x) => x.id === n.id)?.net })))), () => {})
      load()
    } catch (e) {
      toast.error('Not sent', reasonOf(e))
    } finally {
      setBusy(false)
    }
  }

  if (review)
    return (
      <Panel label="Review">
        <div className="space-y-4 p-5 text-sm">
          <p className="flex items-center gap-2 font-medium"><TokenLogo symbol={review.symbol} network={review.network} className="size-7" /> {review.title}</p>
          <dl className="space-y-3">{review.lines.map(([k, v]) => <div key={k}><dt className="micro">{k}</dt><dd className="break-all">{v}</dd></div>)}</dl>
          {review.note && <p className="text-dim">{review.note}</p>}
          <Button variant="primary" className="h-11 w-full" disabled={busy} onClick={confirm}>{busy ? <><Spin className="size-4" /> Working…</> : 'Confirm'}</Button>
          <Button className="w-full" disabled={busy} onClick={() => setReview(null)}>Cancel</Button>
        </div>
      </Panel>
    )

  const restore = (n: Opened['networks'][number]) =>
    prepare(async () => {
      const p = await byCode.prepare(secret(), n.id)
      if (p.done) {
        toast.info('Nothing to change', 'The devices on your Stellar account already control this wallet. Recover your Stellar account first, or move the money to an address.')
        return null
      }
      if (p.blocked) throw new Error(p.preview.risks[0]?.explain ?? 'This cannot be done right now.')
      return { title: p.preview.title, symbol: p.preview.fee.asset, network: n.name, lines: [['What happens', p.preview.summary]], run: async () => (await byCode.confirm(secret(), vault, p, n.net!)).explorer }
    })
  const moveEvm = (n: Opened['networks'][number], asset: EvmAsset, to: string) =>
    prepare(async () => {
      const p = await byCode.prepare(secret(), n.id, { to, asset })
      const symbol = p.preview.fee.asset
      return {
        title: p.preview.title, symbol, network: n.name,
        lines: [['To', to], ['They receive', `${p.request!.amount} ${symbol}`], ['Fee', `${p.preview.fee.amount} ${symbol}`]],
        note: `On ${n.name}. This cannot be undone.`,
        run: async () => (await byCode.confirm(secret(), vault, p, n.net!, { to, asset })).explorer,
      }
    })
  const restoreSui = (x: CodeSui) =>
    prepare(async () => {
      const p = await byCode.suiPrepare(secret(), x.address)
      if (p.done) return (toast.info('Nothing to change', 'Your devices already control this account.'), null)
      if (p.blocked) throw new Error(p.preview.risks?.[0]?.explain ?? 'This cannot be done right now.')
      return { title: p.preview.title, symbol: p.preview.fee.asset, network: 'Sui', lines: [['Your address', x.address], ['What happens', p.preview.summary!]], run: async () => (await byCode.suiConfirm(secret(), vault, p, x.address)).explorer }
    })
  const moveSui = (x: CodeSui, asset: 'SUI' | 'USDC', to: string) =>
    prepare(async () => {
      const p = await byCode.suiPrepare(secret(), x.address, { to, asset })
      return {
        title: p.preview.title, symbol: asset, network: 'Sui',
        lines: [['To', to], ['They receive', `${p.amount} ${asset}`], ['Fee', `${p.preview.fee.amount} ${asset}`]],
        note: 'On Sui. This cannot be undone.',
        run: async () => (await byCode.suiConfirm(secret(), vault, p, x.address, { to, asset })).explorer,
      }
    })
  const moveBtc = (to: string) =>
    prepare(async () => {
      const key = hexToBytes(vault.btc!)
      const from = btcAddressOf(key)
      key.fill(0)
      const plan = planSend(coin!.utxos, 0, coin!.fees.normal, true)
      return {
        title: 'Move all your Bitcoin', symbol: 'BTC', network: 'Bitcoin',
        lines: [['To', to], ['They receive', `${btcText(plan.send)} BTC`], ['Network fee', `${btcText(plan.fee)} BTC`]],
        note: 'This cannot be undone.',
        run: async () => {
          const k = hexToBytes(vault.btc!)
          try {
            const built = buildSend({ key: k, from, to, sats: 0, feeRate: coin!.fees.normal, utxos: coin!.utxos, sweep: true })
            return (await byCode.btcBroadcast(secret(), built.hex)).txid
          } finally {
            k.fill(0)
          }
        },
      }
    })
  const moveSol = (asset: SolAsset, to: string) =>
    prepare(async () => {
      const first = planSol(await byCode.solInfo(secret(), to), asset, null)
      return {
        title: `Move all your ${asset} on Solana`, symbol: asset, network: 'Solana',
        lines: [['To', to], ['They receive', `${unitsText(first.units, SOL_DECIMALS[asset])} ${asset}`], ['Network fee', `${solText(first.network + first.opening)} SOL`], ...(first.klyro ? [['Klyro fee', `${solText(first.klyro)} SOL`] as [string, string]] : [])],
        note: 'On Solana. This cannot be undone.',
        run: async () => {
          const info = await byCode.solInfo(secret(), to)
          const plan = planSol(info, asset, first.units)
          if (plan.network + plan.opening + plan.klyro > first.network + first.opening + first.klyro) throw new Error('The fee changed. Review it again.')
          const key = hexToBytes(vault.btc!)
          const seed = solSeed(key)
          key.fill(0)
          try {
            const built = buildSol(seed, info, plan, to)
            const state = await deliver(built, info, (tx) => byCode.solBroadcast(secret(), tx))
            return state === 'done' ? built.id : `Not confirmed yet. Check ${built.id} before trying again.`
          } finally {
            seed.fill(0)
          }
        },
      }
    })
  const moveGno = (to: string) =>
    prepare(async () => {
      const amount = ugnot! - FEE.send
      return {
        title: 'Move all your GNOT', symbol: 'GNOT', network: 'gno',
        lines: [['To', to], ['They receive', `${gnotText(amount)} GNOT`], ['Network fee', `${gnotText(FEE.send)} GNOT`]],
        note: 'This cannot be undone.',
        run: async () => {
          const k = hexToBytes(vault.gno!)
          try {
            return await gnoSend(GNO, k, to, amount)
          } finally {
            k.fill(0)
          }
        },
      }
    })

  const sats = coin?.utxos.filter((u) => u.confirmed).reduce((n, u) => n + u.value, 0) ?? 0
  const waiting = coin?.utxos.filter((u) => !u.confirmed).reduce((n, u) => n + u.value, 0) ?? 0
  const isEvm = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a)
  const nothing = !networks.some((n) => n.covered) && !suis?.length && !vault.btc && !vault.gno
  return (
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {nothing && <Panel><p className="p-5 text-sm text-dim">This code does not cover any money. It was made, but never set on a network, and holds no Bitcoin or Gno key.</p></Panel>}
      {networks.filter((n) => n.covered && n.net).map((n) => (
        <Panel key={n.id} label={n.name} aside={<NetworkLogo network={n.name} className="size-5" />}>
          <div className="space-y-5 p-5">
            {!n.inSync && (
              <div className="space-y-2">
                <Button variant="primary" className="h-11 w-full" disabled={busy} onClick={() => restore(n)}>Open it on my new device</Button>
                <p className="text-xs text-dim">Your recovered Stellar account's device takes control of this wallet, and the lost ones are removed.</p>
              </div>
            )}
            {evmCoins(n.net!).map(({ asset, symbol }) => (
              <MoveOut key={asset} symbol={symbol} network={n.name} amount={n.balances?.[symbol] ?? '0'} empty={!(Number(n.balances?.[symbol]) > 0)} valid={isEvm} placeholder={`0x… on ${n.name}`} busy={busy} onGo={(to) => moveEvm(n, asset, to)} />
            ))}
          </div>
        </Panel>
      ))}
      {suis === null && <p className="text-sm text-warn">Sui could not be read right now. Open this page again in a minute.</p>}
      {suis?.map((x) => (
        <Panel key={x.address} label="Sui" aside={<NetworkLogo network="Sui" className="size-5" />}>
          <div className="space-y-5 p-5">
            {!x.inSync && (
              <div className="space-y-2">
                <Button variant="primary" className="h-11 w-full" disabled={busy} onClick={() => restoreSui(x)}>Open it on my new device</Button>
                <p className="text-xs text-dim">Your recovered Klyro account's device takes control, the lost ones are removed, and your address stays the same.</p>
              </div>
            )}
            {(['USDC', 'SUI'] as const).map((asset) => (
              <MoveOut key={asset} symbol={asset} network="Sui" amount={x.balances[asset] ?? '0'} empty={!(Number(x.balances[asset]) > 0)} valid={(a) => /^0x[0-9a-fA-F]{64}$/.test(a)} placeholder="0x… on Sui" busy={busy} onGo={(to) => moveSui(x, asset, to)} />
            ))}
          </div>
        </Panel>
      ))}
      {vault.btc && coin && (
        <Panel label="Bitcoin" aside={<NetworkLogo network="Bitcoin" className="size-5" />}>
          <div className="space-y-3 p-5">
            <MoveOut symbol="BTC" network="Bitcoin" amount={btcText(sats) || '0'} empty={!sats} valid={(a) => !!parseBtcAddress(a)} placeholder="bc1…" busy={busy} onGo={moveBtc} />
            {waiting > 0 && <p className="text-xs text-dim">{btcText(waiting)} BTC more is waiting for confirmation. Move it later with this code.</p>}
          </div>
        </Panel>
      )}
      {solana && (
        <Panel label="Solana" aside={<NetworkLogo network="Solana" className="size-5" />}>
          <div className="space-y-5 p-5">
            {/* Tokens first: their fee is paid in SOL. */}
            <MoveOut symbol="USDC" network="Solana" amount={unitsText(BigInt(solana.usdc), 6)} empty={solana.usdc === '0'} valid={(a) => !!parseSolAddress(a)} placeholder="Solana address" busy={busy} onGo={(to) => moveSol('USDC', to)} />
            {(solana.usdt ?? '0') !== '0' && <MoveOut symbol="USDT" network="Solana" amount={unitsText(BigInt(solana.usdt!), 6)} empty={false} valid={(a) => !!parseSolAddress(a)} placeholder="Solana address" busy={busy} onGo={(to) => moveSol('USDT', to)} />}
            <MoveOut symbol="SOL" network="Solana" amount={solText(solana.lamports)} empty={solana.lamports === '0'} valid={(a) => !!parseSolAddress(a)} placeholder="Solana address" busy={busy} onGo={(to) => moveSol('SOL', to)} />
            {(solana.usdc !== '0' || (solana.usdt ?? '0') !== '0') && <p className="text-xs text-dim">Move the USDC and USDT first: their fee is paid in SOL.</p>}
          </div>
        </Panel>
      )}
      {vault.gno && ugnot !== null && (
        <Panel label="Gno.land" aside={<NetworkLogo network="gno" className="size-5" />}>
          <div className="p-5">
            <MoveOut symbol="GNOT" network="gno" amount={gnotText(ugnot)} empty={ugnot <= FEE.send} valid={isGnoAddress} placeholder="g1…" busy={busy} onGo={moveGno} />
          </div>
        </Panel>
      )}
    </div>
  )
}

function MoveOut({ symbol, network, amount, empty, valid, placeholder, busy, onGo }: { symbol: string; network: string; amount: string; empty: boolean; valid: (a: string) => boolean; placeholder: string; busy: boolean; onGo: (to: string) => void }) {
  const [to, setTo] = useState('')
  return (
    <div className="space-y-3">
      <p className="flex items-center gap-2 text-sm"><TokenLogo symbol={symbol} network={network} className="size-6" /> <span className="font-medium tabular-nums">{amount} {symbol}</span></p>
      {!empty && (
        <>
          <Field label={`Move all of it to`} placeholder={placeholder} value={to} onChange={(e) => setTo(e.target.value.trim())} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          <Button className="w-full" disabled={busy || !valid(to)} onClick={() => onGo(to)}>Review</Button>
        </>
      )}
    </div>
  )
}
