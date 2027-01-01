/**
 * Klyro's gas wallets, one per chain the treasury pools, each able to say what it holds and to pay
 * a 1Click deposit address. Only mainnet chains: Starknet and Solana join when they run on mainnet.
 *
 * 1Click asset ids read from https://1click.chaindefuser.com/v0/tokens on 2026-12-11.
 */
import { Transaction, coinWithBalance } from '@mysten/sui/transactions'
import { createWalletClient, encodeFunctionData, http, parseAbi, type Address, type Hex } from 'viem'
import type { Ctx } from '../../configuration/context'
import { creationExtra, evmNets, expectedGas, paymasterDeposit, publicClient, relayer, sendFees, sponsor, type EvmNet } from '../../gateway/evm-wallet'
import { COIN, suiNet } from '../../gateway/sui'
import { muxed } from '../stellar/actions'
import { balance, paymasterTransfer } from '../stellar/core'
import { stellarNet, tokens } from '../stellar/net'

export interface Holdings {
  /** The gas coin, in base units: all of it, and what may leave (above reserves). */
  gas: bigint
  movableGas: bigint
  /** Gas that pays fees but cannot be moved (an EVM paymaster's deposit). */
  locked: bigint
  /** Fees collected, in USDC base units, that may be swapped or moved. */
  usdc: bigint
  /** EVM: the relayer's own gas, the mark it is refilled under, and what it is filled to. */
  relayer?: { gas: bigint; low: bigint; full: bigint }
}

/** The relayer pays each send up front (up to about 1.8M gas): under three such sends it is refilled, to twice that. */
const RELAYER_LOW_GAS = 6_000_000n

export interface GasWallet {
  chain: string
  name: string
  address: string
  gas: { symbol: string; decimals: number; gecko: string; oc: string }
  usdc: { decimals: number; oc: string }
  /** 1Click: Stellar deposits carry a memo (paid to a muxed address); the others don't. */
  depositMode: 'SIMPLE' | 'MEMO'
  read(): Promise<Holdings>
  /** What one new user's first send costs Klyro there (it creates their wallet), in gas-coin base units. */
  firstSend(): Promise<bigint>
  /** Pays `amount` of its gas coin or USDC to a 1Click deposit address; returns the transaction hash. */
  pay(asset: 'gas' | 'usdc', to: string, amount: bigint, memo?: string): Promise<string>
}

const OC = {
  ethereum: { gas: 'nep141:eth.omft.near', usdc: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near' },
  base: { gas: 'nep141:base.omft.near', usdc: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near' },
  arbitrum: { gas: 'nep141:arb.omft.near', usdc: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near' },
  optimism: { gas: 'nep245:v2_1.omni.hot.tg:10_11111111111111111111', usdc: 'nep245:v2_1.omni.hot.tg:10_A2ewyUyDp6qsue1jqZsGypkCxRJ' },
  polygon: { gas: 'nep141:pol.omdep.near', usdc: 'nep141:pol-0x3c499c542cef5e3811e1192ce70d8cc03d5c3359.omdep.near' },
  avalanche: { gas: 'nep141:avax.omdep.near', usdc: 'nep141:avax-0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e.omdep.near' },
  monad: { gas: 'nep245:v2_1.omni.hot.tg:143_11111111111111111111', usdc: 'nep245:v2_1.omni.hot.tg:143_2dmLwYWkCQKyTjeUPAsGJuiVLbFx' },
  sui: { gas: 'nep141:sui.omft.near', usdc: 'nep141:sui-c1b81ecaf27933252d31a963bc5e9458f13c18ce.omft.near' },
  stellar: { gas: 'nep245:v2_1.omni.hot.tg:1100_111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz', usdc: 'nep245:v2_1.omni.hot.tg:1100_111bzQBB65GxAPAVoxqmMcgYo5oS3txhqs1Uh1cgahKQUeTUq1TJu' },
} as const

const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)', 'function balanceOf(address) view returns (uint256)'])

type PooledId = keyof typeof OC
const pooled = (id: string): id is Exclude<PooledId, 'sui' | 'stellar'> => id in OC && id !== 'sui' && id !== 'stellar'

function evmWallet(ctx: Ctx, n: EvmNet & { id: Exclude<PooledId, 'sui' | 'stellar'> }): GasWallet | null {
  const from = relayer(ctx)
  const sp = sponsor(ctx)
  if (!from || !sp) return null
  const c = publicClient(n)
  return {
    chain: n.id,
    name: n.name,
    address: from.address,
    gas: { symbol: n.native.symbol, decimals: 18, gecko: n.native.gecko, oc: OC[n.id].gas },
    usdc: { decimals: 6, oc: OC[n.id].usdc },
    depositMode: 'SIMPLE',
    async read() {
      const [gas, usdc, dep] = await Promise.all([c.getBalance({ address: from.address }), c.readContract({ address: n.usdc, abi: ERC20, functionName: 'balanceOf', args: [from.address] }), paymasterDeposit(n, sp.paymaster)])
      const low = (await c.estimateFeesPerGas().then((f) => f.maxFeePerGas ?? f.gasPrice ?? 0n)) * RELAYER_LOW_GAS
      const full = low * 2n
      // Only what is above a full relayer may leave it, for its deposit or another chain.
      return { gas: gas + (dep ?? 0n), movableGas: gas > full ? gas - full : 0n, locked: dep ?? 0n, usdc, relayer: { gas, low, full } }
    },
    async firstSend() {
      // Creates the wallet, pays the recipient and Klyro's fee: the same estimate the send itself prices.
      const [f, creation] = await Promise.all([c.estimateFeesPerGas(), creationExtra(n)])
      return (expectedGas(true, 2) + creation) * (f.maxFeePerGas ?? f.gasPrice ?? 0n)
    },
    async pay(asset, to, amount) {
      const w = createWalletClient({ account: from, chain: n.chain, transport: http(n.rpc) })
      const fees = await sendFees(n)
      const hash = asset === 'gas' ? await w.sendTransaction({ to: to as Address, value: amount, ...fees }) : await w.sendTransaction({ to: n.usdc, ...fees, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [to as Address, amount] }) as Hex })
      await c.waitForTransactionReceipt({ hash, timeout: 120_000 })
      return hash
    },
  }
}

/** Every gas wallet this deployment runs on mainnet. */
export function gasWallets(ctx: Ctx): GasWallet[] {
  const out: GasWallet[] = []
  if (ctx.cfg.STELLAR_NETWORK === 'mainnet') for (const n of evmNets(ctx)) {
    if (n.userGas) continue // people pay their own gas there: Klyro keeps nothing
    // A network without 1Click asset ids can't be pooled: it is left out instead of breaking the round.
    if (!pooled(n.id)) continue
    const w = evmWallet(ctx, n as EvmNet & { id: Exclude<PooledId, 'sui' | 'stellar'> })
    if (w) out.push(w)
  }

  const s = suiNet(ctx)
  if (s && s.name === 'mainnet' && s.usdc) {
    const me = s.sponsor.toSuiAddress()
    const usdcType = s.usdc
    out.push({
      chain: 'sui',
      name: 'Sui',
      address: me,
      gas: { symbol: 'SUI', decimals: 9, gecko: 'sui', oc: OC.sui.gas },
      usdc: { decimals: 6, oc: OC.sui.usdc },
      depositMode: 'SIMPLE',
      async read() {
        const [g, u] = await Promise.all([s.client.getBalance({ owner: me, coinType: COIN.SUI.type }), s.client.getBalance({ owner: me, coinType: usdcType })])
        const gas = BigInt(g.balance.balance)
        // Kept for sponsoring: 0.5 SUI never leaves.
        const keep = 500_000_000n
        return { gas, movableGas: gas > keep ? gas - keep : 0n, locked: 0n, usdc: BigInt(u.balance.balance) }
      },
      // A sponsored Sui send costs about 0.002 SUI; nothing is created (an address is just a key).
      firstSend: async () => 3_000_000n,
      async pay(asset, to, amount) {
        const t = new Transaction()
        t.setSender(me)
        t.transferObjects([coinWithBalance({ type: asset === 'gas' ? COIN.SUI.type : usdcType, balance: amount, useGasCoin: asset === 'gas' })], to)
        const r = await s.client.signAndExecuteTransaction({ transaction: t, signer: s.sponsor })
        const done = r.Transaction ?? r.FailedTransaction!
        if (!done.status.success) throw new Error(`Sui refused the payment: ${done.status.error?.message ?? 'unknown'}`)
        await s.client.waitForTransaction({ digest: done.digest })
        return done.digest
      },
    })
  }

  const st = stellarNet(ctx)
  if (st && st.name === 'mainnet') {
    const me = st.paymaster.publicKey()
    const tk = tokens(st)
    out.push({
      chain: 'stellar',
      name: 'Stellar',
      address: me,
      gas: { symbol: 'XLM', decimals: 7, gecko: 'stellar', oc: OC.stellar.gas },
      usdc: { decimals: 7, oc: OC.stellar.usdc },
      depositMode: 'MEMO',
      async read() {
        const [xlm, usdc] = await Promise.all([balance(st, tk.XLM.contract, me), balance(st, tk.USDC.contract, me)])
        // Reserves and new accounts keep TREASURY_STELLAR_XLM_KEEP; refunds and bills keep the USDC float.
        const keep = BigInt(Math.round(ctx.cfg.TREASURY_STELLAR_XLM_KEEP * 1e7))
        const float = BigInt(Math.round(ctx.cfg.TREASURY_STELLAR_USDC_FLOAT * 1e7))
        return { gas: xlm, movableGas: xlm > keep ? xlm - keep : 0n, locked: 0n, usdc: usdc > float ? usdc - float : 0n }
      },
      // A sponsored contract call with its resource fee: under 0.1 XLM.
      firstSend: async () => 1_000_000n,
      async pay(asset, to, amount, memo) {
        if (!memo) throw new Error('A Stellar deposit needs its memo.')
        const sent = await paymasterTransfer(st, asset === 'gas' ? tk.XLM.contract : tk.USDC.contract, muxed(to, memo), amount)
        return sent.hash
      },
    })
  }
  return out
}
