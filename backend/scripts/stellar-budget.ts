/**
 * Prices a Klyro deployment on Stellar mainnet without spending anything: simulates uploading
 * both contract WASMs against mainnet, and compares mainnet's Soroban fee settings with
 * testnet's (so testnet charges for per-user actions carry over).
 *
 *   npx tsx scripts/stellar-budget.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Account, Networks, Operation, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk'

const WASM = join(import.meta.dirname, '../../contracts/stellar/target/wasm32v1-none/release')
const nets = {
  mainnet: { url: process.env.STELLAR_MAINNET_RPC ?? 'https://mainnet.sorobanrpc.com', passphrase: Networks.PUBLIC, horizon: 'https://horizon.stellar.org' },
  testnet: { url: 'https://soroban-testnet.stellar.org', passphrase: Networks.TESTNET, horizon: 'https://horizon-testnet.stellar.org' },
}
const xlm = (stroops: bigint | number | string) => (Number(stroops) / 1e7).toFixed(4)

/** Any recently active mainnet account works as the (never signing) source of a simulation. */
async function someAccount(horizon: string) {
  const r = await fetch(`${horizon}/operations?order=desc&limit=1`).then((x) => x.json())
  const src = r._embedded.records[0].source_account as string
  const a = await fetch(`${horizon}/accounts/${src}`).then((x) => x.json())
  return new Account(src, a.sequence)
}

async function simulateUpload(name: string) {
  const n = nets.mainnet
  const s = new rpc.Server(n.url)
  const wasm = readFileSync(join(WASM, name))
  const tx = new TransactionBuilder(await someAccount(n.horizon), { fee: '100', networkPassphrase: n.passphrase })
    .addOperation(Operation.uploadContractWasm({ wasm }))
    .setTimeout(60)
    .build()
  const sim = await s.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${name}: ${sim.error}`)
  return { bytes: wasm.length, resourceFee: BigInt(sim.minResourceFee) }
}

/** Soroban fee/rent settings, read straight from the ledger. */
async function feeSettings(url: string) {
  const s = new rpc.Server(url)
  const ids = ['configSettingContractLedgerCostV0', 'configSettingContractLedgerCostExtV0', 'configSettingContractComputeV0', 'configSettingContractBandwidthV0', 'configSettingStateArchival', 'configSettingContractEventsV0', 'configSettingContractHistoricalDataV0']
  const keys = ids.map((id) => xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: ((c) => (typeof c === 'function' ? c() : c))((xdr.ConfigSettingId as unknown as Record<string, unknown>)[id]) as xdr.ConfigSettingId })))
  const r = await s.getLedgerEntries(...keys)
  return Object.fromEntries(r.entries.map((e) => [((e.val as unknown as { configSetting: { type: string } }).configSetting?.type) ?? 'setting', JSON.stringify(e.val, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))]))
}

const account = await simulateUpload('klyro_account.wasm')
const factory = await simulateUpload('klyro_factory.wasm')
console.log(JSON.stringify({ mainnetUploadAccountWasm: { ...account, xlm: xlm(account.resourceFee) }, mainnetUploadFactoryWasm: { ...factory, xlm: xlm(factory.resourceFee) } }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))

const [m, t] = await Promise.all([feeSettings(nets.mainnet.url), feeSettings(nets.testnet.url)])
const diff = Object.keys(m).filter((k) => m[k] !== t[k])
console.log(JSON.stringify({ settingsCompared: Object.keys(m).length, differ: diff }))
for (const k of diff) console.log(`${k}\n  mainnet ${m[k].slice(0, 600)}\n  testnet ${t[k]?.slice(0, 600)}`)
