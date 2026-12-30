/**
 * Which address a Klyro ID stands for on each network. One entry per network this deployment runs a wallet on, each
 * reading the account Klyro already records for that wallet. Nothing here derives an address from a name, and a network
 * the wallet cannot spend on is never listed: money sent there would be stuck.
 *
 * A new network is one more entry in idNetworks().
 */
import { getAddress, isAddress } from 'viem'
import type { Ctx } from '../../configuration/context'
import { btcOff, validBtcAddress } from '../../gateway/btc'
import { evmNets, sponsor, walletAddressOf } from '../../gateway/evm-wallet'
import { SOL_USDC, SOL_USDT, solOff, validSolAddress } from '../../gateway/solana-wallet'
import { suiNet } from '../../gateway/sui'
import { switches } from '../../chains/switches'
import { isGnoAddress } from '../gno-gas.service'
import { gnoAddressOf } from '../gno-wallet.service'
import { identityOf } from '../identity.service'
import { solAddressOf } from '../sol-wallet.service'
import { USDC_ISSUER } from '../stellar/bridge-in'
import { btcAddressOf } from '../stellar/buy'
import { stellarNet } from '../stellar/net'
import { starknetNet } from '../starknet/net'
import { walletAccount } from '../starknet/wallet'
import { suiHome } from '../sui/home'

export interface IdNetwork {
  id: string
  name: string
  /** What can be sent there. A token is listed only where the wallet really holds it. */
  assets: string[]
  addressType: 'contract' | 'account'
  /** EVM networks: the chain's number, for a wallet link. */
  chainId?: number
  /** The exact token behind a symbol there (contract, coin type or issuer), so a sender can check they have the right one. */
  tokens?: Record<string, string>
  /** The kill switch's key (chains/switches.ts). */
  switchKey: string
  /** This wallet's address there now, or null when it has not made one yet. Throws when it can't be read. */
  address(ctx: Ctx, wallet: string): Promise<string | null>
  valid(address: string): boolean
}

export function idNetworks(ctx: Ctx): IdNetwork[] {
  const out: IdNetwork[] = []
  const stellar = stellarNet(ctx)
  if (stellar) out.push({ id: 'stellar', name: 'Stellar', assets: ['USDC', 'XLM'], addressType: 'contract', switchKey: `stellar:${stellar.name}`, tokens: { USDC: USDC_ISSUER[stellar.name as 'mainnet' | 'testnet'] }, address: async (_c, w) => w, valid: (a) => /^[CG][A-Z2-7]{55}$/.test(a) })
  if (ctx.cfg.EVM_WALLETS_ENABLED && sponsor(ctx))
    for (const n of evmNets(ctx))
      out.push({
        id: n.id,
        name: n.name,
        assets: ['USDC', ...(n.usdt ? ['USDT'] : []), n.native.symbol],
        addressType: 'contract',
        switchKey: `evm:${n.id}`,
        chainId: n.chain.id,
        tokens: { USDC: n.usdc, ...(n.usdt ? { USDT: n.usdt } : {}) },
        // One smart wallet on all of them, fixed by the passkey the account was created with.
        address: async (c, w) => {
          const who = await identityOf(c, w)
          return who ? getAddress(walletAddressOf(new Uint8Array(who.publicKey))) : null
        },
        valid: (a) => isAddress(a),
      })
  const sui = suiNet(ctx)
  // Changes when a device or guardian does, so it is read from the wallet each time, never remembered.
  if (sui) out.push({ id: 'sui', name: 'Sui', assets: ['USDC', 'SUI'], addressType: 'account', switchKey: `sui:${sui.name}`, tokens: { SUI: '0x2::sui::SUI', ...(sui.usdc ? { USDC: sui.usdc } : {}) }, address: async (c, w) => (await suiHome(c, sui, w))?.address ?? null, valid: (a) => /^0x[0-9a-f]{64}$/.test(a) })
  const sn = starknetNet(ctx)
  if (sn) out.push({ id: 'starknet', name: 'Starknet', assets: ['USDC', 'STRK', 'ETH'], addressType: 'contract', switchKey: `starknet:${sn.name}`, tokens: { USDC: sn.tokens.USDC.contract }, address: async (c, w) => (await walletAccount(c, sn, w)).address, valid: (a) => /^0x[0-9a-f]{1,64}$/i.test(a) })
  if (!btcOff(ctx))
    out.push({
      id: 'bitcoin',
      name: 'Bitcoin',
      assets: ['BTC'],
      addressType: 'account',
      switchKey: 'bitcoin:mainnet',
      address: async (c, w) => {
        const who = await identityOf(c, w)
        return who ? btcAddressOf(c, who.id) : null
      },
      valid: validBtcAddress,
    })
  if (!solOff(ctx))
    out.push({
      id: 'solana',
      name: 'Solana',
      assets: ['USDC', 'USDT', 'SOL'],
      addressType: 'account',
      switchKey: 'solana:mainnet',
      tokens: { USDC: SOL_USDC, USDT: SOL_USDT },
      address: async (c, w) => {
        const who = await identityOf(c, w)
        return who ? solAddressOf(c, who.id) : null
      },
      valid: validSolAddress,
    })
  if (ctx.cfg.STELLAR_NETWORK === 'mainnet')
    out.push({
      id: 'gno',
      name: 'Gno',
      assets: ['GNOT'],
      addressType: 'account',
      switchKey: 'gno:mainnet',
      address: async (c, w) => {
        const who = await identityOf(c, w)
        return who ? gnoAddressOf(c, who.id) : null
      },
      valid: isGnoAddress,
    })
  return out
}

/** The networks above that staff have not paused. */
export async function openNetworks(ctx: Ctx) {
  const sw = await switches(ctx)
  return idNetworks(ctx).filter((n) => sw.get(n.switchKey)?.enabled !== false)
}

/** The address, checked against the network's own format before anyone is told to pay it. */
export async function addressOn(ctx: Ctx, n: IdNetwork, wallet: string): Promise<string | null> {
  const a = await n.address(ctx, wallet)
  if (a !== null && !n.valid(a)) {
    ctx.log.error({ wallet, network: n.id }, 'recorded address does not fit its network')
    throw new Error('address does not fit its network')
  }
  return a
}
