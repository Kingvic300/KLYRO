/**
 * Bitcoin in the wallet: the address check, the arrival check, the one-address-per-account rule, and
 * Bitcoin in the buy list. Esplora is mocked; the database is the real one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { btcArrived, btcBalance, btcOff, validBtcAddress } from '../../src/gateway/btc'
import { closeCtx, testCtx } from '../helpers'

const A = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' // BIP-173 test vector
const B = 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3'.slice(0, 42)
const TX = 'ab'.repeat(32)

afterEach(() => vi.unstubAllGlobals())
const esplora = (body: unknown, ok = true) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body })))
const cfg = { cfg: { BTC_API_URL: 'https://x.test/api', BTC_WALLETS_ENABLED: true, STELLAR_NETWORK: 'mainnet' } } as never

describe('validBtcAddress', () => {
  it('takes a checksummed native SegWit address and nothing else', () => {
    expect(validBtcAddress(A)).toBe(true)
    expect(validBtcAddress(A.slice(0, -1) + 'q')).toBe(false) // bad checksum
    expect(validBtcAddress(A.toUpperCase())).toBe(false)
    expect(validBtcAddress('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2')).toBe(false) // legacy
    expect(validBtcAddress('bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297')).toBe(false) // taproot
    expect(validBtcAddress('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe(false) // testnet
    expect(validBtcAddress('')).toBe(false)
  })
})

describe('btcOff', () => {
  it('is on only when switched on, on mainnet', () => {
    expect(btcOff({ cfg: { BTC_WALLETS_ENABLED: false, STELLAR_NETWORK: 'mainnet' } } as never)).toMatch(/not switched on/)
    expect(btcOff({ cfg: { BTC_WALLETS_ENABLED: true, STELLAR_NETWORK: 'testnet' } } as never)).toMatch(/mainnet/)
    expect(btcOff(cfg)).toBeNull()
  })
})

describe('btcArrived', () => {
  it('needs a confirmed transaction that pays the address', async () => {
    esplora({ status: { confirmed: true }, vout: [{ scriptpubkey_address: 'bc1qother', value: 900 }, { scriptpubkey_address: A, value: 55_000 }] })
    expect(await btcArrived(cfg, TX, A)).toBe(true)
  })
  it('is not arrived while unconfirmed, when it pays someone else, or for a malformed id', async () => {
    esplora({ status: { confirmed: false }, vout: [{ scriptpubkey_address: A, value: 55_000 }] })
    expect(await btcArrived(cfg, TX, A)).toBe(false)
    esplora({ status: { confirmed: true }, vout: [{ scriptpubkey_address: 'bc1qother', value: 55_000 }] })
    expect(await btcArrived(cfg, TX, A)).toBe(false)
    esplora({ status: { confirmed: true }, vout: [{ scriptpubkey_address: A, value: 0 }] })
    expect(await btcArrived(cfg, TX, A)).toBe(false)
    expect(await btcArrived(cfg, 'nope', A)).toBe(false)
  })
  it('throws when the API is down, so the worker tries again', async () => {
    esplora({}, false)
    await expect(btcArrived(cfg, TX, A)).rejects.toThrow(/Bitcoin API/)
  })
})

describe('btcBalance', () => {
  it('reads confirmed and waiting satoshis', async () => {
    esplora({ chain_stats: { funded_txo_sum: 100_000, spent_txo_sum: 40_000 }, mempool_stats: { funded_txo_sum: 5_000, spent_txo_sum: 0 } })
    expect(await btcBalance(cfg, A)).toEqual({ sats: 60_000, pendingSats: 5_000 })
  })
})

describe('btc_wallets', () => {
  it('keeps the first address and refuses another, and refuses a malformed one', async () => {
    const ctx = await testCtx()
    try {
      const { rows } = await ctx.db.query<{ id: string }>('insert into identities default values returning id')
      const id = rows[0].id
      const put = (a: string) =>
        ctx.db.query<{ address: string }>('insert into btc_wallets (identity_id, address) values ($1, $2) on conflict (identity_id) do update set address = btc_wallets.address returning address', [id, a])
      expect((await put(A)).rows[0].address).toBe(A)
      expect((await put(A)).rows[0].address).toBe(A) // same again: fine
      expect((await put(B)).rows[0].address).toBe(A) // a different one does not replace it
      await expect(ctx.db.query('insert into btc_wallets (identity_id, address) values ($1, $2)', [id, 'bc1qBAD'])).rejects.toThrow()
      await ctx.db.query('delete from identities where id = $1', [id])
    } finally {
      await closeCtx(ctx)
    }
  })
})
