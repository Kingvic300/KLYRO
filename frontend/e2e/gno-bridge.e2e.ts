/**
 * Sending GNOT to Solana, against the bridge's own realms on a local Gno node: the terms, a send, its hash, and what
 * is refused. The chain id must be mainnet's, since the realms choose Solana's domain by it.
 *
 *   git clone https://github.com/gnolang/bridges
 *   gnoland start -lazy -chainid gnoland-1 -skip-genesis-sig-verification
 *   BRIDGES_DIR=bridges/solana/realm npx tsx e2e/gno-bridge.e2e.ts
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { GnoJSONRPCProvider, GnoWallet } from '@gnolang/gno-js-client'
import { TransactionEndpoint } from '@gnolang/tm2-js-client'
import { BRIDGE_DEPOSIT, bridgeTerms, bridgeToSolana, FEE, gnoAddressOf, gnoBalance, isSolanaWallet, type GnoNet } from '../src/lib/gnoChain'

const RPC = process.env.GNO_RPC ?? 'http://127.0.0.1:26657'
const dir = process.env.BRIDGES_DIR
assert(dir, 'set BRIDGES_DIR to solana/realm of github.com/gnolang/bridges')
// gnoland's public development account, funded only on local chains.
const TEST1 = 'source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast'
const COMMIT = TransactionEndpoint.BROADCAST_TX_COMMIT

const provider = await GnoJSONRPCProvider.create(RPC)
const funder = await GnoWallet.fromMnemonic(TEST1)
funder.connect(provider)
const owner = await funder.getAddress()
const ns = `gno.land/r/${owner}`
const big = { gas_wanted: 900_000_000n, gas_fee: '1000000ugnot' }

// The realms as published, under the test account's name, with that account as governor and as the key that can pause.
const stage = (text: string) =>
  text
    .replaceAll('g1leu8d2vsplhehcfkjg50mwgdpxdkt8tztu95wr', owner)
    .replace(/^const launchGovernor = address\("[a-z0-9]*"\)/m, `const launchGovernor = address("${owner}")`)
    .replace(/launchSeat5 = address\("[a-z0-9]*"\)/, `launchSeat5 = address("${owner}")`)
// The realms were published for an older Gno. Today's reserves these two names in new uploads.
const modern = (src: string, text: string) => (src === 'p/hyperlane/v0' ? text.replace(/\bcur\b/g, 'current') : src === 'p/governor/v0' ? text.replace(/\bcap\b/g, 'ceiling') : text)
const onChain = (path: string) => provider.getFileContent(path).then((r) => !!r, () => false)
const deployed = await onChain(`${ns}/hlgnot`)
for (const [src, path] of [
  ['p/hyperlane/v0', `gno.land/p/${owner}/hyperlane/v0`],
  ['p/decisions/v0', `gno.land/p/${owner}/decisions/v0`],
  ['p/hlroute/v0', `gno.land/p/${owner}/hlroute/v0`],
  ['p/checkpoint/v0', `gno.land/p/${owner}/checkpoint/v0`],
  ['p/grc20votes/v0', `gno.land/p/${owner}/grc20votes/v0`],
  ['p/governor/v0', `gno.land/p/${owner}/governor/v0`],
  ['bubble', `${ns}/bubble`],
  ['hlmailbox', `${ns}/hlmailbox`],
  ['hlverifier', `${ns}/hlverifier`],
  ['hlfees', `${ns}/hlfees`],
  ['hlgnot', `${ns}/hlgnot`],
]) {
  if (await onChain(path)) continue
  const files = readdirSync(`${dir}/${src}`)
    .filter((f) => (f.endsWith('.gno') && !/_(file)?test\.gno$/.test(f)) || f === 'gnomod.toml')
    .sort()
    .map((name) => ({ name, body: modern(src, stage(readFileSync(`${dir}/${src}/${name}`, 'utf8'))) }))
  const name = /^package (\w+)/m.exec(files.find((f) => f.name.endsWith('.gno'))!.body)![1]
  await funder.deployPackage({ name, path, files }, COMMIT, undefined, undefined, big)
  console.log('deployed', path)
}

const net: GnoNet = { rpc: RPC, web: '', realm: '' }
if (!deployed) {
  const body = `package main\n\nimport "${ns}/hlmailbox"\n\nfunc main(cur realm) {\n\thlmailbox.Govern(cross(cur), hlmailbox.NewLaunchRequest(cross(cur)))\n}\n`
  await funder.executePackage({ name: 'main', path: '', files: [{ name: 'main.gno', body }] }, COMMIT, undefined, undefined, big)
}
const terms = await bridgeTerms(net, ns)
assert.deepEqual(terms, { paused: false, fee: 5_000_000, minimum: 10_000_000, maximum: 25_000_000_000 })
console.log('terms ok')

const key = crypto.getRandomValues(new Uint8Array(32))
const me = gnoAddressOf(key)
await funder.transferFunds(me, new Map([['ugnot', 100_000_000]]), COMMIT, { gas_wanted: 3_000_000n, gas_fee: '5000ugnot' })
const to = 'gDRtmPgLfK5PwX8Ktzixck8gnppUN1teVnS7C3R81tk'
assert(isSolanaWallet(to))
assert(!isSolanaWallet('9fVoXVp5cSTRXueb3mQHeYr4YrCDYAS4QBKZxBXxYRXh'), 'a program-derived address is refused')

let early = ''
const hash = await bridgeToSolana(net, key, to, 12_000_000, terms, (h) => (early = h), ns)
assert.equal(early, hash, 'the hash known before broadcasting is the transaction’s own')
const onGno = await fetch(RPC, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tx', params: { hash } }) }).then((r) => r.text())
assert(onGno.includes('SentTransferRemote'), 'Gno knows the transaction by that hash')
const left = await gnoBalance(net, me)
const deposit = 100_000_000 - 12_000_000 - terms.fee - FEE.bridge - left
assert(deposit > 0 && deposit <= BRIDGE_DEPOSIT, `storage deposit ${deposit}`)
console.log('send ok', hash, 'storage deposit', deposit, 'ugnot')

const never = () => assert.fail('nothing may be signed')
await assert.rejects(bridgeToSolana(net, key, to, 9_999_999, terms, never, ns), /does not take that amount/)
await assert.rejects(bridgeToSolana(net, key, to, 12_000_000, { ...terms, fee: 1 }, never, ns), /changed its fee/)
await assert.rejects(bridgeToSolana(net, key, me, 12_000_000, terms, never, ns), /not a Solana wallet/)
await funder.callMethod(`${ns}/hlmailbox`, 'SetFlag', [`${ns}/hlgnot`, 'sends', ''], COMMIT, undefined, undefined, big)
assert.equal((await bridgeTerms(net, ns)).paused, true)
await assert.rejects(bridgeToSolana(net, key, to, 12_000_000, terms, never, ns), /paused/)
assert.equal(await gnoBalance(net, me), left, 'refused sends cost nothing')
await funder.callMethod(`${ns}/hlmailbox`, 'ClearFlag', [`${ns}/hlgnot`, 'sends'], COMMIT, undefined, undefined, big)
console.log('pause ok\nALL OK')
process.exit(0)
