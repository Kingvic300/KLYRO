/**
 * The Gno wallet's chain code against a local Gno node: send, then create, pay and cancel a payment request.
 *
 *   gnoland start -lazy -chainid dev -skip-genesis-sig-verification
 *   PAYLINK_DIR=~/Documents/klyro-paylink/paylink npx tsx e2e/gno.e2e.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { GnoWallet } from '@gnolang/gno-js-client'
import { GnoJSONRPCProvider } from '@gnolang/gno-js-client'
import { TransactionEndpoint } from '@gnolang/tm2-js-client'
import { cancelRequest, createRequest, gnoAddressOf, gnoBalance, gnoSend, isGnoAddress, payRequest, readRequest, toUgnot, type GnoNet } from '../src/lib/gnoChain'

const RPC = process.env.GNO_RPC ?? 'http://127.0.0.1:26657'
const dir = process.env.PAYLINK_DIR
assert(dir, 'set PAYLINK_DIR to the paylink realm folder')
// gnoland's public development account, funded only on local chains.
const TEST1 = 'source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast'

const funder = await GnoWallet.fromMnemonic(TEST1)
funder.connect(await GnoJSONRPCProvider.create(RPC))
const owner = await funder.getAddress()
const net: GnoNet = { rpc: RPC, web: '', realm: `gno.land/r/${owner}/paylink${Date.now()}` }
const name = net.realm.split('/').pop()!
const source = readFileSync(`${dir}/paylink.gno`, 'utf8').replace(/^package paylink$/m, `package ${name}`)
await funder.deployPackage(
  { name, path: net.realm, files: [{ name: 'gnomod.toml', body: `module = "${net.realm}"\ngno = "0.9"\n` }, { name: 'paylink.gno', body: source }] },
  TransactionEndpoint.BROADCAST_TX_COMMIT,
  undefined,
  undefined,
  { gas_wanted: 100_000_000n, gas_fee: '200000ugnot' },
)
console.log('deployed', net.realm)

const key = () => crypto.getRandomValues(new Uint8Array(32))
const alice = key()
const bob = key()
const a = gnoAddressOf(alice)
const b = gnoAddressOf(bob)
assert(isGnoAddress(a) && !isGnoAddress(a.slice(0, -1) + (a.endsWith('q') ? 'p' : 'q')))
assert.equal(toUgnot('1.5'), 1_500_000)
assert.equal(toUgnot('0'), null)
assert.equal(toUgnot('1.0000001'), null)

await funder.transferFunds(a, new Map([['ugnot', 20_000_000]]), TransactionEndpoint.BROADCAST_TX_COMMIT, { gas_wanted: 3_000_000n, gas_fee: '5000ugnot' })
await gnoSend(net, alice, b, 10_000_000)
assert.equal(await gnoBalance(net, b), 10_000_000)
console.log('send ok')

// With Klyro's fee: both payments in one transaction, or neither.
const carol = key()
const [c, klyro] = [gnoAddressOf(carol), gnoAddressOf(key())]
await funder.transferFunds(c, new Map([['ugnot', 1_000_000]]), TransactionEndpoint.BROADCAST_TX_COMMIT, { gas_wanted: 3_000_000n, gas_fee: '5000ugnot' })
const had = await gnoBalance(net, b)
await assert.rejects(gnoSend(net, carol, b, 900_000, { address: klyro, ugnot: 200_000 }))
assert.deepEqual([await gnoBalance(net, b), await gnoBalance(net, klyro)], [had, 0])
const left = await gnoBalance(net, c)
await gnoSend(net, carol, b, left - 205_000, { address: klyro, ugnot: 200_000 })
assert.deepEqual([await gnoBalance(net, b), await gnoBalance(net, klyro), await gnoBalance(net, c)], [had + left - 205_000, 200_000, 0])
console.log('send with fee ok')

const id = await createRequest(net, alice, 2_000_000, 'lunch "today" | ₦')
assert.deepEqual(await readRequest(net, id), { id, status: 'open', ugnot: 2_000_000, creator: a, note: 'lunch "today" | ₦' })
console.log('create ok', id)

const before = await gnoBalance(net, a)
await payRequest(net, bob, id, 2_000_000)
assert.equal((await gnoBalance(net, a)) - before, 2_000_000)
assert.equal((await readRequest(net, id))?.status, 'paid')
console.log('pay ok')

await assert.rejects(payRequest(net, bob, id, 2_000_000))
const second = await createRequest(net, alice, 1, '')
await cancelRequest(net, alice, second)
assert.equal((await readRequest(net, second))?.status, 'cancelled')
assert.equal(await readRequest(net, 9999), null)
console.log('cancel ok\nALL OK')
process.exit(0)
