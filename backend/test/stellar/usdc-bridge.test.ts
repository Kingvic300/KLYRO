/** USDC between chains and the MCP server: what is refused, what a wallet is asked to sign, and that agents can only read and prepare. */
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { decodeFunctionData, encodeAbiParameters, parseAbi, type Hex } from 'viem'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { BRIDGE_CHAINS, FORWARD_HOOK, burnData, planFee, recipientAndHook } from '@klyro/sdk/bridge'
import { closeCtx, testCtx } from '../helpers'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { migrate } from '../../src/data/migrate'
import { STELLAR_CCTP, contractBytes32, forwarderHook } from '../../src/service/cctp/cctp'
import { stellarNet } from '../../src/service/stellar/net'
import { APTOS_BURN_SCRIPT, aptosArgs, aptosSimulation } from '../../src/service/usdc-bridge/aptos'
import { CALL } from '../../src/service/usdc-bridge/solana'

const ME = '0x52908400098527886E0F7030069857D2E4169EE7'
const G = Keypair.random().publicKey()
const SOL = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const SUI = `0x${'ab'.repeat(32)}`
const HASH = `0x${'12'.repeat(32)}`
const BURN = parseAbi(['function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)', 'function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)', 'function approve(address spender, uint256 amount)'])
const word = (v: bigint) => encodeAbiParameters([{ type: 'uint256' }], [v])

let ctx: Ctx
let app: ReturnType<typeof createApp>
let held = 100_000_000n
let allowed = 0n
let delivery = 72_000
let solOwner: string | null = null
let iris: Record<string, unknown> | null = null
let feeStatus = 200
let near: Record<string, unknown> = { status: 'PENDING_DEPOSIT' }
let trust = true

beforeAll(async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    if (u.host === 'iris-api.circle.com' && u.pathname.includes('/fees/')) {
      if (feeStatus !== 200) return Response.json({ error: 'no' }, { status: feeStatus })
      const f = u.searchParams.has('forward') ? { forwardFee: { low: 1, med: 2, high: delivery } } : {}
      return Response.json([{ finalityThreshold: 1000, minimumFee: 1.3, ...f }, { finalityThreshold: 2000, minimumFee: 0, ...f }])
    }
    if (u.host === 'iris-api.circle.com') return iris ? Response.json({ messages: [iris] }) : Response.json({}, { status: 404 })
    if (u.pathname === '/v0/tokens') return Response.json([['bnb', 'bsc', 18], ['apt', 'aptos', 6], ['xlm', 'stellar', 7]].map(([assetId, blockchain, decimals]) => ({ assetId, blockchain, symbol: 'USDC', decimals, price: 1 })))
    if (u.pathname === '/v0/quote') {
      const b = JSON.parse(String(init!.body))
      return Response.json({ quote: { amountIn: b.amount, amountInUsd: '25', amountOut: '24900000', amountOutUsd: '24.9', minAmountOut: '24600000', timeEstimate: 30, ...(b.dry ? {} : { depositAddress: 'deposit-address-1' }) } })
    }
    if (u.pathname === '/v0/status') return Response.json(near)
    if (u.pathname.startsWith('/accounts/')) return Response.json({ balances: trust ? [{ asset_code: 'USDC', asset_issuer: stellarNet(ctx)!.usdcIssuer }] : [] })
    if (u.host === 'api.stellar.expert') return Response.json({ _embedded: { records: [] } })
    const b = JSON.parse(String(init?.body ?? '{}'))
    if (b.method === 'eth_call') return Response.json({ result: word(b.params[0].data.startsWith('0x70a08231') ? held : allowed) })
    if (b.method === 'getMultipleAccounts') return Response.json({ result: { value: [solOwner ? { owner: solOwner } : null, null] } })
    throw new Error(`unexpected request to ${u.host}${u.pathname}`)
  }) as typeof fetch
  ctx = await testCtx({ STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: StrKey.encodeContract(Keypair.random().rawPublicKey()), STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), STELLAR_BRIDGE_ENABLED: '1', ONECLICK_URL: 'http://oneclick.test', STELLAR_RPC_URL: 'http://127.0.0.1:9' }, { fetch: fake })
  await migrate(ctx.db)
  app = createApp(ctx)
})
afterAll(async () => {
  await app.close()
  await closeCtx(ctx)
})
beforeEach(async () => {
  ;[held, allowed, delivery, solOwner, iris, feeStatus, near, trust] = [100_000_000n, 0n, 72_000, null, null, 200, { status: 'PENDING_DEPOSIT' }, true]
  for (const k of await ctx.redis.keys('usdcbridge:fee:*')) await ctx.redis.del(k)
  for (const k of await ctx.redis.keys('rl:*')) await ctx.redis.del(k)
})

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, headers: r.headers, json: (await r.json().catch(() => null)) as any }
}
const prepare = (over: Record<string, unknown> = {}) => call('POST', '/v1/bridge/transfers', { from: 'base', to: 'arbitrum', amount: '25', sender: ME, recipient: ME, ...over })
const codeOf = async (over: Record<string, unknown>) => (await prepare(over)).json.code
const decode = (data: Hex) => decodeFunctionData({ abi: BURN, data }) as { functionName: string; args: readonly any[] }

/** A CCTP V2 burn message as Circle signs it. */
const message = (to: number, recipient: string, amount = 25_000_000n): Hex => {
  const b = Buffer.alloc(376)
  b.writeUInt32BE(1, 0)
  b.writeUInt32BE(6, 4)
  b.writeUInt32BE(to, 8)
  Buffer.from(recipient.slice(2).padStart(64, '0'), 'hex').copy(b, 184)
  Buffer.from(word(amount).slice(2), 'hex').copy(b, 216)
  return `0x${b.toString('hex')}`
}

describe('an EVM transfer', () => {
  it('approves exactly the amount, then burns to the recipient with the fee shown', async () => {
    const { status, json } = await prepare()
    expect(status).toBe(200)
    const { steps, quote, follow } = json.transfer
    expect(quote).toMatchObject({ amount: '25', fees: { delivery: '0.072', speed: '0', klyro: '0', total: '0.072' }, recipientGets: '24.928', via: 'circle', delivery: 'automatic' })
    expect(steps.map((s: any) => s.id)).toEqual(['approve', 'burn'])
    expect(steps[0].tx).toMatchObject({ kind: 'evm', chainId: 8453, to: BRIDGE_CHAINS.base.usdcAddress, value: '0' })
    expect(decode(steps[0].tx.data).args).toEqual([BRIDGE_CHAINS.base.tokenMessengerAddress, 25_000_000n])
    const burn = decode(steps[1].tx.data)
    expect(burn.functionName).toBe('depositForBurnWithHook')
    expect(burn.args).toEqual([25_000_000n, 3, `0x${'00'.repeat(12)}${ME.slice(2).toLowerCase()}`, BRIDGE_CHAINS.base.usdcAddress, `0x${'00'.repeat(32)}`, 72_000n, 2000, FORWARD_HOOK])
    expect(follow).toEqual({ from: 'base', id: null })
    allowed = 25_000_000n
    expect((await prepare()).json.transfer.steps.map((s: any) => s.id)).toEqual(['burn'])
  })

  it('to Stellar names only the forwarder, with the account in the hook', async () => {
    const burn = decode((await prepare({ to: 'stellar', recipient: G })).json.transfer.steps[1].tx.data)
    const fwd = contractBytes32(STELLAR_CCTP.mainnet.forwarder)
    expect([burn.args[2], burn.args[4], burn.args[5], burn.args[7]]).toEqual([fwd, fwd, 0n, forwarderHook(G)])
  })

  it('to Solana names the token account, never the wallet, and has a missing one opened', async () => {
    const { json } = await prepare({ to: 'solana', recipient: SOL })
    const burn = decode(json.transfer.steps[1].tx.data)
    expect(json.transfer.quote.opensAccount).toBe(true)
    expect(burn.args[7]).toMatch(/^0x636374702d666f7277617264.{32}0000002101/)
    expect(burn.args[7].endsWith(burn.args[2].slice(2))).toBe(false)
    solOwner = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
    expect(await codeOf({ to: 'solana', recipient: SOL })).toBe('bad_address')
  })

  it('refuses what would lose the money', async () => {
    expect(await codeOf({ recipient: BRIDGE_CHAINS.arbitrum.usdcAddress })).toBe('bad_address')
    expect(await codeOf({ recipient: '0x52908400098527886E0F7030069857D2E4169Ee7' })).toBe('bad_address')
    expect(await codeOf({ to: 'solana', recipient: ME })).toBe('bad_address')
    expect(await codeOf({ to: 'sui', recipient: `0x${'00'.repeat(12)}${ME.slice(2)}` })).toBe('bad_address')
    expect(await codeOf({ to: 'stellar', recipient: StrKey.encodeContract(Keypair.random().rawPublicKey()) })).toBe('bad_address')
    trust = false
    expect(await codeOf({ to: 'stellar', recipient: G })).toBe('no_trustline')
    expect(await codeOf({ to: 'base' })).toBe('route_unavailable')
    expect(await codeOf({ to: 'toString' })).toBe('route_unavailable')
    expect(await codeOf({ amount: '0.5' })).toBe('bad_amount')
    expect(await codeOf({ amount: '200' })).toBe('insufficient_balance')
    expect(await codeOf({ maxFee: '0.05' })).toBe('fee_above_limit')
    for (const amount of ['0', '-1', '1e3', '1.0000001']) expect((await prepare({ amount })).status, amount).toBe(400)
  })

  it('stops when Circle charges too much or gives no price', async () => {
    delivery = 500_001
    expect(await codeOf({})).toBe('route_unavailable')
    feeStatus = 500
    for (const k of await ctx.redis.keys('usdcbridge:fee:*')) await ctx.redis.del(k)
    expect((await prepare()).status).toBe(503)
  })
})

describe('the encoders', () => {
  it('never pair a recipient with the wrong chain', () => {
    expect(() => recipientAndHook(ME, 5)).toThrow()
    expect(() => recipientAndHook(ME, 8)).toThrow()
    expect(() => recipientAndHook(ME, 27)).toThrow()
    expect(() => recipientAndHook(ME, 9)).toThrow()
    expect(() => recipientAndHook({ kind: 'sui', address: SUI as Hex }, 6)).toThrow()
    expect(() => recipientAndHook({ kind: 'stellar', forwarder: `0x${'11'.repeat(32)}`, hookData: '0x00' }, 27)).toThrow()
    expect(() => burnData({ amount: 10n, domain: 6, recipient: ME, burnToken: ME, maxFee: 10n, finality: 2000 })).toThrow()
  })

  it('uses the plain burn where Circle does not deliver', () => {
    expect(decode(burnData({ amount: 10n, domain: 29, recipient: ME, burnToken: ME, maxFee: 0n, finality: 2000 })).functionName).toBe('depositForBurn')
  })

  it('rounds the speed fee up and keeps fees to a tenth', () => {
    expect(planFee({ amount: 1_000_001n, deliveryFee: 0n, speedBps: 1.3, cap: 1n, to: 'x' }).speedFee).toBe(131n)
    expect(() => planFee({ amount: 700_000n, deliveryFee: 72_000n, speedBps: 0, cap: 500_000n, to: 'x' })).toThrow(/at least/)
  })

  it("pins Circle's Aptos script and Solana's call names", () => {
    expect(createHash('sha256').update(Buffer.from(APTOS_BURN_SCRIPT.slice(2), 'hex')).digest('hex')).toBe('a06ef2513f2406f72c396e76ac7825791a9b229567b14ae56be8e04ccbc697c3')
    const names = { depositForBurn: 'deposit_for_burn', depositForBurnWithHook: 'deposit_for_burn_with_hook', receiveMessage: 'receive_message' }
    for (const [k, n] of Object.entries(names)) expect(createHash('sha256').update(`global:${n}`).digest('hex').slice(0, 16)).toBe(CALL[k as keyof typeof CALL])
    const burn = { amount: 5n, domain: 6, ...recipientAndHook(ME, 6), maxFee: 1n, finality: 2000 }
    expect(aptosArgs(burn)).toHaveLength(8)
    expect(aptosSimulation(burn, SUI as Hex, 1n, 1, 100n).length).toBeGreaterThan(639)
    expect(() => aptosArgs({ ...burn, hookData: '0x' })).toThrow()
  })
})

describe('NEAR Intents, where Circle has no USDC', () => {
  it('is listed, and gives a deposit to pay from the sender’s own wallet', async () => {
    const { routes } = (await call('GET', '/v1/bridge/routes')).json
    expect(routes).toContainEqual({ from: 'bnb', to: 'aptos', speeds: ['standard'], via: 'near', delivery: 'automatic' })
    expect(routes.find((r: any) => r.from === 'base' && r.to === 'stellar')).toMatchObject({ via: 'circle', delivery: 'claim' })
    const { json } = await prepare({ from: 'bnb', to: 'aptos', recipient: SUI })
    expect(json.transfer).toMatchObject({ quote: { via: 'near', fees: { total: '0.1' }, recipientGets: '24.9', leastRecipientGets: '24.6' }, follow: { from: 'near', id: 'deposit-address-1' }, steps: [{ id: 'deposit', tx: { kind: 'deposit', chain: 'bnb', address: 'deposit-address-1', memo: null, amount: '25' } }] })
    expect(await codeOf({ from: 'bnb', to: 'aptos', recipient: SUI, maxFee: '0.05' })).toBe('fee_above_limit')
    expect(await codeOf({ from: 'bnb', to: 'aptos', recipient: ME })).toBe('bad_address')
    // A Stellar deposit with no memo can't be told from anyone else's.
    expect((await prepare({ from: 'stellar', to: 'bnb', sender: G })).status).toBe(503)
  })

  it('follows a transfer to its delivery or its refund', async () => {
    const at = async () => (await call('GET', '/v1/bridge/transfers/near/deposit-address-1')).json.status
    expect((await at()).state).toBe('waiting')
    near = { status: 'SUCCESS', swapDetails: {} }
    expect((await at()).state).toBe('delivering')
    near = { status: 'SUCCESS', swapDetails: { amountOutFormatted: '24.9', destinationChainTxHashes: [{ hash: '0xdone' }] } }
    expect(await at()).toMatchObject({ state: 'delivered', amount: '24.9', deliveryTx: '0xdone' })
    near = { status: 'REFUNDED', swapDetails: {} }
    expect((await at()).state).toBe('refunded')
  })
})

describe('following a Circle transfer', () => {
  const at = async (hash = HASH) => (await call('GET', `/v1/bridge/transfers/base/${hash}`)).json
  it('tells waiting, delivering, delivered, claimable and failed apart', async () => {
    expect((await at()).status.state).toBe('waiting')
    iris = { status: 'pending_confirmations', message: '0x', attestation: 'PENDING' }
    expect((await at()).status.state).toBe('waiting')
    iris = { status: 'complete', message: message(3, ME), attestation: '0xaa' }
    expect((await at()).status).toMatchObject({ state: 'claimable', to: 'arbitrum', amount: '25' })
    iris.forwardState = 'PENDING'
    expect((await at()).status.state).toBe('delivering')
    iris.forwardState = 'FAILED'
    expect((await at()).status.state).toBe('failed')
    Object.assign(iris, { forwardState: 'COMPLETE', forwardTxHash: '0xminted' })
    expect((await at()).status).toMatchObject({ state: 'delivered', deliveryTx: '0xminted' })
    expect((await at('nonsense')).code).toBe('invalid_request')
  })

  it('builds the last step only once Circle has signed', async () => {
    const claim = (body: unknown = {}) => call('POST', `/v1/bridge/transfers/base/${HASH}/claim`, body)
    expect((await claim()).status).toBe(404)
    iris = { status: 'pending_confirmations', message: '0x', attestation: 'PENDING' }
    expect((await claim()).json.code).toBe('not_ready')
    iris = { status: 'complete', message: message(29, ME), attestation: '0xaa' }
    expect((await claim()).json.step).toMatchObject({ id: 'claim', tx: { kind: 'evm', chainId: 1776, to: BRIDGE_CHAINS.injective.messageTransmitterAddress, value: '0' } })
    iris = { status: 'complete', message: message(27, `0x${'11'.repeat(32)}`), attestation: '0xaa' }
    expect((await claim()).status).toBe(400)
    expect((await claim({ payer: G })).json.code).toBe('not_a_transfer')
  })
})

describe('MCP', () => {
  const rpc = async (body: unknown) => call('POST', '/mcp', body)
  const tool = async (name: string, args: unknown = {}) => (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json.result

  it('introduces itself and lists tools that only read', async () => {
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'klyro' }, instructions: expect.stringContaining('Nothing here signs') })
    expect((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
    const { tools } = (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json.result
    expect(tools).toHaveLength(9)
    for (const t of tools) expect(t).toMatchObject({ inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, destructiveHint: false } })
    expect((await call('GET', '/mcp')).status).toBe(405)
  })

  it('prices, prepares and follows, and says what went wrong', async () => {
    expect((await tool('quote_bridge', { from: 'base', to: 'arbitrum', amount: '25' })).structuredContent.quote.recipientGets).toBe('24.928')
    const t = await tool('prepare_bridge_transfer', { from: 'base', to: 'arbitrum', amount: '25', sender: ME, recipient: ME })
    expect(t.structuredContent.transfer.steps).toHaveLength(2)
    expect(t.content[0].text).toContain(ME)
    expect((await tool('get_bridge_status', { from: 'base', txHash: HASH })).structuredContent.status.state).toBe('waiting')
    expect(await tool('quote_bridge', { from: 'base', to: 'nowhere', amount: '25' })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('route_unavailable') }] })
    expect((await tool('quote_bridge', { from: 'base' })).isError).toBe(true)
    expect((await tool('lookup_klyro_id', { name: 'nobody-here-xyz' })).isError).toBe(true)
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_money' } })).json.error.code).toBe(-32602)
  })

  it('counts every call in a batch against the limit', async () => {
    const batch = Array.from({ length: 20 }, (_, id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'get_bridge_status', arguments: { from: 'base', txHash: HASH } } }))
    for (let i = 0; i < 3; i++) expect((await rpc(batch)).json.every((r: any) => !r.result.isError)).toBe(true)
    expect((await rpc(batch)).json.every((r: any) => r.result.isError)).toBe(true)
  })
})

describe('other sites', () => {
  it('may call the bridge and MCP, and nothing else', async () => {
    const o = { origin: 'https://elsewhere.example' }
    const r = await call('GET', '/v1/bridge/routes', undefined, o)
    expect([r.status, r.headers.get('access-control-allow-origin')]).toEqual([200, '*'])
    const pre = await app.request('/mcp', { method: 'OPTIONS', headers: { ...o, 'access-control-request-method': 'POST' } })
    expect([pre.status, pre.headers.get('access-control-allow-origin')]).toEqual([204, '*'])
    expect((await call('GET', '/v1/stellar/config', undefined, o)).status).toBe(403)
  })
})

it('lets a Circle transfer to Monad be recorded', async () => {
  const { rows } = await ctx.db.query("select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'cctp_transfers_to_chain_check'")
  expect(rows[0].d).toContain("'monad'")
})
