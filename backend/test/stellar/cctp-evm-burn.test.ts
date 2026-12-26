/**
 * service/cctp: USDC burned from a Monad wallet and minted on Stellar. The attested message must be exactly the recorded burn
 * (Circle's forwarder, this amount, this Stellar account), and the worker claims a burn once, retries, and stops on a mismatch.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bytesToHex, type Hex } from 'viem'
import { Keypair } from '@stellar/stellar-sdk'
import { CCTP_STELLAR_FORWARDER, cctpContractBytes32, cctpForwarderHook, cctpMaxFee } from '@klyro/sdk/verify/evm'

const core = { paymasterInvoke: vi.fn(), paymasterTransfer: vi.fn(), read: vi.fn() }
vi.mock('../../src/service/stellar/core', () => core)
vi.mock('../../src/service/stellar/events', () => ({ event: vi.fn(async () => {}) }))
const net = { name: 'mainnet', paymaster: Keypair.random(), usdcSac: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA' }
vi.mock('../../src/service/stellar/net', () => ({ stellarNet: () => net }))
const { completeEvmBurn } = await import('../../src/service/cctp/cctp')
const { burnOff, burnTick } = await import('../../src/service/cctp/evm-burn')

const ME = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey()
const OTHER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey()
const FWD = cctpContractBytes32(CCTP_STELLAR_FORWARDER)

/** A CCTP V2 burn message laid out as Circle's: 148-byte header, then the burn body, then the hook. */
function message(o: { src?: number; dst?: number; caller?: Hex; recipient?: Hex; amount?: bigint; fee?: bigint; hook?: Hex } = {}): Hex {
  const b = new Uint8Array(148 + 228)
  const v = new DataView(b.buffer)
  const put32 = (off: number, h: Hex) => b.set(Uint8Array.from(h.slice(2).match(/../g)!, (x) => parseInt(x, 16)), off)
  v.setUint32(4, o.src ?? 15)
  v.setUint32(8, o.dst ?? 27)
  put32(108, o.caller ?? FWD)
  const body = 148
  put32(body + 36, o.recipient ?? FWD)
  const big = (off: number, x: bigint) => put32(off, `0x${x.toString(16).padStart(64, '0')}` as Hex)
  big(body + 68, o.amount ?? 10_000_000n)
  big(body + 164, o.fee ?? 0n)
  const hook = Uint8Array.from((o.hook ?? cctpForwarderHook(ME)).slice(2).match(/../g)!, (x) => parseInt(x, 16))
  const out = new Uint8Array(b.length + hook.length)
  out.set(b)
  out.set(hook, b.length)
  return bytesToHex(out)
}
const attested = (m: Hex) => ({ ok: true, status: 200, json: async () => ({ messages: [{ message: m, attestation: '0xabcd', status: 'complete' }] }) })
const ctxWith = (m: Hex | null) => ({ fetch: async () => (m ? attested(m) : { ok: true, status: 404, json: async () => ({}) }), log: { error() {}, warn() {} } }) as never
const expectMe = { cctpUnits: 10_000_000n, recipient: ME }

beforeEach(() => {
  core.paymasterInvoke.mockReset()
  core.paymasterInvoke.mockResolvedValue({ hash: 'minthash' })
})

describe('completeEvmBurn', () => {
  it('mints once Circle has attested exactly this burn', async () => {
    const r = await completeEvmBurn(ctxWith(message()), net as never, 15, '0xburn', expectMe)
    expect(r).toEqual({ hash: 'minthash', stellarUnits: 100_000_000n })
    expect(core.paymasterInvoke).toHaveBeenCalledTimes(1)
    expect(core.paymasterInvoke.mock.calls[0]![2]).toBe('mint_and_forward')
  })
  it('waits while Circle has not attested', async () => {
    expect(await completeEvmBurn(ctxWith(null), net as never, 15, '0xburn', expectMe)).toBeNull()
    expect(core.paymasterInvoke).not.toHaveBeenCalled()
  })
  it('never mints a message that is not exactly the recorded burn', async () => {
    const bad = [
      message({ amount: 10_000_001n }), // another amount
      message({ amount: 9_000_000n }),
      message({ fee: 1n }), // a CCTP fee was taken
      message({ hook: cctpForwarderHook(OTHER) }), // credits another Stellar account
      message({ dst: 6 }), // another destination chain
      message({ src: 6 }), // another source chain
      message({ caller: `0x${'0'.repeat(64)}` }), // anyone may finish it
      message({ recipient: `0x${'7'.repeat(64)}` }), // minted to someone else
    ]
    for (const m of bad) await expect(completeEvmBurn(ctxWith(m), net as never, 15, '0xburn', expectMe)).rejects.toThrow(/not a transfer|different amount|different Stellar account/)
    expect(core.paymasterInvoke).not.toHaveBeenCalled()
  })
})

describe("Base's fast finality", () => {
  it('takes a fee up to what was signed, credits the rest, and refuses more', async () => {
    const max = cctpMaxFee(8453, 10_000_000n)
    expect(max).toBe(5_000n) // 0.05% of 10 USDC
    const e = { ...expectMe, maxFee: max }
    expect(await completeEvmBurn(ctxWith(message({ src: 6, fee: 1_300n })), net as never, 6, '0xburn', e)).toEqual({ hash: 'minthash', stellarUnits: 99_987_000n })
    await expect(completeEvmBurn(ctxWith(message({ src: 6, fee: max + 1n })), net as never, 6, '0xburn', e)).rejects.toThrow(/different amount/)
  })
})

describe('burnOff', () => {
  const c = (over: Record<string, unknown> = {}) => ({ cfg: { CCTP_BURN_FROM: 'monad', STELLAR_NETWORK: 'mainnet', ...over } }) as never
  it('is off unless the network is switched on, on mainnet, and known to the SDK', () => {
    expect(burnOff(c(), 'monad', 143)).toBeNull()
    expect(burnOff(c({ CCTP_BURN_FROM: '' }), 'monad', 143)).toMatch(/not switched on/)
    expect(burnOff(c(), 'base', 8453)).toMatch(/not switched on/)
    expect(burnOff(c({ CCTP_BURN_FROM: 'base' }), 'base', 8453)).toBeNull()
    expect(burnOff(c({ CCTP_BURN_FROM: 'polygon' }), 'polygon', 137)).toMatch(/not set up/)
    expect(burnOff(c({ STELLAR_NETWORK: 'testnet' }), 'monad', 143)).toMatch(/mainnet only/)
  })
})

describe('burnTick', () => {
  const row = (over: Record<string, unknown> = {}) => ({ id: 'cb_1', address: ME, network: 'monad', amount: '10', burn_tx: '0xburn', status: 'burning', attempts: 0, ...over })
  const mk = (rows: unknown[], m: Hex | null, claim = true) => {
    const q: [string, unknown[]][] = []
    const ctx = {
      cfg: { CCTP_BURN_FROM: 'monad', STELLAR_NETWORK: 'mainnet' },
      ...(ctxWith(m) as object),
      redis: { lpop: async () => null }, // no burn waiting to be recorded
      db: {
        query: async (sql: string, args: unknown[] = []) => {
          q.push([sql, args])
          if (/^\s*select \* from cctp_burns/.test(sql)) return { rows }
          if (/set status = 'minting'/.test(sql)) return { rows: claim ? [rows[0]] : [] }
          return { rows: [] }
        },
      },
    } as never
    return { ctx, q }
  }
  const set = (q: [string, unknown[]][], status: string) => q.find(([s, a]) => /update cctp_burns set status = \$2/.test(s) && a[1] === status || s.includes(`status = '${status}'`))
  it('mints once and records it', async () => {
    const { ctx, q } = mk([row()], message())
    await burnTick(ctx)
    expect(core.paymasterInvoke).toHaveBeenCalledTimes(1)
    expect(set(q, 'minted')).toBeTruthy()
  })
  it('goes back to waiting, without counting a failure, while Circle has not attested', async () => {
    const { ctx, q } = mk([row()], null)
    await burnTick(ctx)
    expect(core.paymasterInvoke).not.toHaveBeenCalled()
    expect(q.some(([s]) => /set status = 'burning', attempts = attempts - 1/.test(s))).toBe(true)
  })
  it('does nothing when another worker already claimed it', async () => {
    const { ctx } = mk([row()], message(), false)
    await burnTick(ctx)
    expect(core.paymasterInvoke).not.toHaveBeenCalled()
  })
  it('stops at once on a message that does not match, and keeps retrying other errors until the limit', async () => {
    const a = mk([row()], message({ amount: 1n }))
    await burnTick(a.ctx)
    expect(a.q.find(([s]) => /set status = \$2, error = \$3/.test(s))![1][1]).toBe('failed')
    core.paymasterInvoke.mockRejectedValue(new Error('rpc down'))
    const b = mk([row({ attempts: 2 })], message())
    await burnTick(b.ctx)
    expect(b.q.find(([s]) => /set status = \$2, error = \$3/.test(s))![1][1]).toBe('burning')
    const c = mk([row({ attempts: 7 })], message())
    await burnTick(c.ctx)
    expect(c.q.find(([s]) => /set status = \$2, error = \$3/.test(s))![1][1]).toBe('failed')
  })
})
