/** Who has the app open, which addresses that means watching (feeds.ts), and telling the right screens when one changes. */
import type { Ctx } from '../../configuration/context'
import { forgetEvm } from '../../gateway/chains'
import { FEEDS, type Feed, type LiveChain, type MakeFeed } from './feeds'

export type Tell = (chain: LiveChain) => void
type Held = [LiveChain, string][]

/** Every address a wallet's balance is read from, on the networks with a feed. */
export async function addressesOf(ctx: Ctx, wallet: string): Promise<Held> {
  const { rows } = await ctx.db.query<{ chain: LiveChain; address: string }>(
    `select c.chain, c.address from stellar_accounts s join chain_accounts c on c.identity_id = s.identity_id
      where s.address = $1 and (c.chain = 'evm' or (c.chain in ('sui', 'solana') and c.network = 'mainnet'))
     union select 'sui', address from sui_accounts where wallet = $1 and network = 'mainnet'`,
    [wallet],
  )
  return [['stellar', wallet], ...rows.map((r): Held[number] => [r.chain, r.chain === 'evm' ? r.address.toLowerCase() : r.address])]
}

export class LiveHub {
  private wallets = new Map<string, { tell: Set<Tell>; held: Held }>()
  private feeds = new Map<LiveChain, Feed>()
  private asked = new Map<LiveChain, string>()
  private due: ReturnType<typeof setTimeout> | null = null
  constructor(
    private readonly ctx: Ctx,
    private readonly make: Record<LiveChain, MakeFeed> = FEEDS,
  ) {}

  /** Calls `tell` whenever a balance of this wallet changes, until the returned function is called. */
  async listen(wallet: string, tell: Tell): Promise<() => void> {
    const held = await addressesOf(this.ctx, wallet)
    const w = this.wallets.get(wallet) ?? { tell: new Set<Tell>(), held }
    w.held = held
    w.tell.add(tell)
    this.wallets.set(wallet, w)
    this.sync()
    return () => {
      w.tell.delete(tell)
      if (!w.tell.size && this.wallets.get(wallet) === w) this.wallets.delete(wallet)
      this.sync()
    }
  }

  count(wallet: string) {
    return this.wallets.get(wallet)?.tell.size ?? 0
  }

  /** Points each feed at the addresses on screen now. Many people arriving at once make one change. */
  private sync() {
    this.due ??= setTimeout(() => {
      this.due = null
      for (const chain of Object.keys(this.make) as LiveChain[]) {
        const list = [...new Set([...this.wallets.values()].flatMap((w) => w.held.filter(([c]) => c === chain).map(([, a]) => a)))].sort()
        const key = list.join()
        if (key === (this.asked.get(chain) ?? '')) continue
        this.asked.set(chain, key)
        let feed = this.feeds.get(chain)
        if (!list.length) {
          feed?.stop()
          this.feeds.delete(chain)
          continue
        }
        if (!feed) {
          const made = this.make[chain](this.ctx, (a) => void this.changed(chain, a))
          if (!made) continue
          this.feeds.set(chain, (feed = made))
        }
        feed.set(list)
      }
    }, 250)
    this.due.unref()
  }

  private async changed(chain: LiveChain, address: string) {
    // The next read must not be answered from a copy made before the change.
    if (chain === 'evm') forgetEvm(address)
    if (chain === 'evm' || chain === 'solana') await this.ctx.redis.del(`mkt:b:${chain}:${address}`).catch(() => {})
    for (const w of this.wallets.values()) if (w.held.some(([c, a]) => c === chain && a === address)) w.tell.forEach((t) => t(chain))
  }
}

const hubs = new WeakMap<Ctx, LiveHub>()
export function liveHub(ctx: Ctx) {
  let h = hubs.get(ctx)
  if (!h) hubs.set(ctx, (h = new LiveHub(ctx)))
  return h
}
