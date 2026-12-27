/** Turning all of one coin, on Sui or an EVM network, into USDC in the Klyro balance: the bridge order for exactly what is left after the fee. */
import { parseUnits } from 'viem'
import type { FarCoin } from '../components/PayFrom'
import type { evmWallet, receiveCrypto, ReceiveOrder, sui } from './stellar'
import { allBut, fmtUnits } from './sweepMath'

interface Api {
  evm: typeof evmWallet.prepare
  sui: typeof sui.prepare
  create: typeof receiveCrypto.create
}
/** Only ever priced, never signed: any address does, and Sui's fee is the same for all of them. */
const NOBODY = `0x${'0'.repeat(63)}1`

type Coin = Pick<FarCoin, 'symbol' | 'balance' | 'chainName' | 'from' | 'network'>
async function feeOf(coin: Coin, publicKey: string, api: Api, wallet: string): Promise<bigint> {
  const d = decimalsOf(coin)
  if (coin.network) {
    const p = await api.evm({ wallet, publicKey, network: coin.network.id, to: coin.from, asset: coin.symbol === 'USDC' ? 'USDC' : 'native', amount: coin.balance })
    return parseUnits(p.preview.fee.amount, d)
  }
  const half = fmtUnits(parseUnits(coin.balance, d) / 2n, d)
  const p = await api.sui({ publicKey, wallet, to: NOBODY, asset: coin.symbol as 'SUI' | 'USDC', amount: half })
  if (p.blocked) throw new Error(`Too little ${coin.symbol} on ${coin.chainName} to cover its network fee.`)
  // No fee line: Klyro takes none, or the account pays the gas itself, which this cannot promise to leave room for.
  if (!p.fee) throw new Error('The fee could not be worked out just now. Try again in a minute.')
  return BigInt(p.fee.units)
}
const decimalsOf = (c: Coin) => (c.symbol === 'USDC' ? 6 : c.network ? 18 : 9)

/** All the INJ the wallet holds, less the fee to send it. */
export async function allInj(coin: Coin, publicKey: string, api: Pick<Api, 'evm'>, wallet: string): Promise<string> {
  const left = allBut(parseUnits(coin.balance, 18), await feeOf(coin, publicKey, { ...api } as Api, wallet))
  return fmtUnits(left, 18, 9)
}

export async function bridgeAll(coin: FarCoin, publicKey: string, api: Api, wallet: string): Promise<ReceiveOrder> {
  const d = decimalsOf(coin)
  const left = allBut(parseUnits(coin.balance, d), await feeOf(coin, publicKey, api, wallet))
  const amount = fmtUnits(left, d, Math.min(d, 9))
  if (!(Number(amount) > 0)) throw new Error(`Too little ${coin.symbol} on ${coin.chainName} to cover its network fee.`)
  const { order: o } = await api.create(wallet, { sourceAsset: coin.source.assetId, amount, refundTo: coin.from })
  // What came back must be this wallet's own refund address, this amount, for this wallet, and an address it can pay.
  if (o.payTo || o.refundTo.toLowerCase() !== coin.from.toLowerCase() || parseUnits(o.amount, d) !== parseUnits(amount, d) || o.deposit.memo || !(coin.network ? /^0x[0-9a-fA-F]{40}$/ : /^0x[0-9a-fA-F]{64}$/).test(o.deposit.address))
    throw new Error('The quote did not match this wallet. Nothing was sent.')
  if (!(Number(o.minNetUsdc ?? 0) > 0)) throw new Error(`Too little ${coin.symbol} on ${coin.chainName} to be worth moving.`)
  return o
}
