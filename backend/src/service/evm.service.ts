import { Injectable } from '@nestjs/common'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { rateLimit } from '../utils/ratelimit'
import { decodeB64 } from '../utils/encoding'
import { CB_FACTORY, NETS, getAddressCalldata, rpc, word } from '../gateway/evm'

export const accountQuery = z.object({ publicKey: z.string().min(40).max(100) })

/** The passkey's Coinbase Smart Wallet address and balances on Base. Receive only: send is not offered. */
@Injectable()
export class EvmService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async account(q: z.infer<typeof accountQuery>) {
    const ctx = this.ctx
    const data = getAddressCalldata(decodeB64(q.publicKey))
    const out = await Promise.all(
      (Object.keys(NETS) as (keyof typeof NETS)[]).map(async (k) => {
        const n = NETS[k]
        try {
          const res = await rpc(ctx, n.rpc, 'eth_call', [{ to: CB_FACTORY, data }, 'latest'])
          const address = '0x' + res.slice(-40)
          const [code, eth, usdc] = await Promise.all([
            rpc(ctx, n.rpc, 'eth_getCode', [address, 'latest']),
            rpc(ctx, n.rpc, 'eth_getBalance', [address, 'latest']),
            rpc(ctx, n.rpc, 'eth_call', [{ to: n.usdc, data: '0x70a08231' + word(BigInt(address)) }, 'latest']),
          ])
          return { network: k, name: n.name, address, deployed: code !== '0x', balances: { ETH: (Number(BigInt(eth)) / 1e18).toString(), USDC: (Number(BigInt(usdc === '0x' ? 0 : usdc)) / 1e6).toString() }, explorer: n.explorer + address }
        } catch (e) {
          return { network: k, name: n.name, error: (e as Error).message.slice(0, 120) }
        }
      }),
    )
    return { wallet: 'Coinbase Smart Wallet', factory: CB_FACTORY, networks: out, canSend: false }
  }

  limit(ipHash: string) {
    return rateLimit(this.ctx.redis, `evm:${ipHash}`, 60, 60)
  }
}
