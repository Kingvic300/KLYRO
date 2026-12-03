/**
 * Deploys Klyro on Stellar (testnet or mainnet) in one go, and is safe to re-run:
 *   1. uploads the account WASM and the factory WASM (skipped when already on-chain)
 *   2. deploys the factory, pointed at the account WASM
 *   3. renews the code and the factory to the network's maximum lifetime (about 180 days;
 *      the backend's hourly upkeep renews them after that)
 *   4. creates and funds the paymaster if it doesn't exist, and adds its USDC trustline
 *      (bills, USDC fees and bridge refunds settle in USDC)
 *   5. prints the backend settings
 *
 *   stellar contract build   # in contracts/stellar, first
 *   STELLAR_NETWORK=mainnet DEPLOYER_SECRET=S… PAYMASTER_SECRET=S… npx tsx scripts/stellar-deploy.ts          # prices it, spends nothing
 *   STELLAR_NETWORK=mainnet DEPLOYER_SECRET=S… PAYMASTER_SECRET=S… npx tsx scripts/stellar-deploy.ts --yes    # deploys
 *
 * Optional: STELLAR_RPC_URL, PAYMASTER_FUND_XLM (default 50, only when the paymaster is created).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256 } from '@noble/hashes/sha2.js'
import { Account, Address, Asset, Keypair, Networks, Operation, SorobanDataBuilder, StrKey, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk'
import { codeKey, instanceKey, liveUntil } from '../src/service/stellar/core'

const NET = (process.env.STELLAR_NETWORK ?? 'testnet') as 'testnet' | 'mainnet'
if (NET !== 'testnet' && NET !== 'mainnet') throw new Error('STELLAR_NETWORK must be testnet or mainnet')
const RPC = process.env.STELLAR_RPC_URL ?? (NET === 'mainnet' ? 'https://mainnet.sorobanrpc.com' : 'https://soroban-testnet.stellar.org')
const PASS = NET === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET
const USDC = new Asset('USDC', NET === 'mainnet' ? 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' : 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
const YES = process.argv.includes('--yes')
const MAX_TTL = 3_110_400 - 1

const deployer = Keypair.fromSecret(need('DEPLOYER_SECRET'))
const paymaster = process.env.PAYMASTER_SECRET ? Keypair.fromSecret(process.env.PAYMASTER_SECRET) : deployer
const s = new rpc.Server(RPC)
const n = { rpcUrl: RPC, passphrase: PASS, factoryId: '', paymaster: deployer }
const WASM = join(import.meta.dirname, '../../contracts/stellar/target/wasm32v1-none/release')
const accountWasm = readFileSync(join(WASM, 'klyro_account.wasm'))
const factoryWasm = readFileSync(join(WASM, 'klyro_factory.wasm'))
const accountHash = Buffer.from(sha256(accountWasm))
const factoryHash = Buffer.from(sha256(factoryWasm))
const xlm = (stroops: number | string) => `${(Number(stroops) / 1e7).toFixed(4)} XLM`
let spent = 0

function need(k: string) {
  const v = process.env[k]
  if (!v) throw new Error(`${k} is required`)
  return v
}

async function horizonAccount(id: string) {
  const h = NET === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'
  let r: Response | null = null
  for (let i = 0; i < 5 && !r; i++) {
    r = await fetch(`${h}/accounts/${id}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
    if (!r) await new Promise((x) => setTimeout(x, 2000 * (i + 1)))
  }
  if (!r) throw new Error('Horizon is not answering; nothing after this point was done. Re-run the script.')
  if (r.status !== 404 && !r.ok) throw new Error(`Horizon answered ${r.status}`)
  return r.ok ? ((await r.json()) as { sequence: string; balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[] }) : null
}

/** Simulates (Soroban) and sends a transaction from `who`; on a dry run, only reports the fee. */
async function run(label: string, who: Keypair, ops: xdr.Operation[], soroban = true, sorobanData?: xdr.SorobanTransactionData) {
  // Sequence from Horizon: the SDK cannot decode accounts that have traded (see core.ts).
  const h = await horizonAccount(who.publicKey())
  if (!h) throw new Error(`${who.publicKey()} does not exist`)
  const src = new Account(who.publicKey(), h.sequence)
  const b = new TransactionBuilder(src, { fee: '1000', networkPassphrase: PASS }).setTimeout(120)
  if (sorobanData) b.setSorobanData(sorobanData)
  for (const op of ops) b.addOperation(op)
  let tx = b.build()
  if (soroban) {
    const sim = await s.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${label}: ${sim.error}`)
    tx = rpc.assembleTransaction(tx, sim).build()
  }
  if (!YES) {
    console.log(`  would ${label}: about ${xlm(tx.fee)}`)
    spent += Number(tx.fee)
    return null
  }
  tx.sign(who)
  const sent = await s.sendTransaction(tx)
  if (sent.status === 'ERROR') throw new Error(`${label} refused: ${sent.errorResult?.toXDR('base64')}`)
  const done = await s.pollTransaction(sent.hash, { attempts: 60 })
  if (done.status !== 'SUCCESS') throw new Error(`${label}: ${done.status}`)
  const fee = done.resultXdr?.feeCharged.toString() ?? '0'
  spent += Number(fee)
  console.log(`  ${label}: ${sent.hash} (${xlm(fee)})`)
  return done
}

async function exists(key: xdr.LedgerKey) {
  return (await liveUntil(n, [key])).until[0] !== null
}

console.log(`Klyro on Stellar ${NET} (${RPC})${YES ? '' : ': dry run, nothing is sent. Add --yes to deploy.'}`)
console.log(`  deployer  ${deployer.publicKey()}`)
console.log(`  paymaster ${paymaster.publicKey()}`)
console.log(`  account WASM ${accountWasm.length} B, ${accountHash.toString('hex')}`)
console.log(`  factory WASM ${factoryWasm.length} B, ${factoryHash.toString('hex')}`)
const dep = await horizonAccount(deployer.publicKey())
if (!dep) throw new Error('The deployer account does not exist. Fund it first.')
console.log(`  deployer balance ${dep.balances.find((b) => b.asset_type === 'native')?.balance} XLM`)

// 1. Code
for (const [name, wasm, hash] of [['account', accountWasm, accountHash], ['factory', factoryWasm, factoryHash]] as const) {
  if (await exists(codeKey(hash))) console.log(`  ${name} WASM already on-chain`)
  else await run(`upload the ${name} WASM`, deployer, [Operation.uploadContractWasm({ wasm })])
}

// 2. Factory. Its address follows from the deployer and the salt; a fixed salt makes re-runs find it.
const salt = Buffer.from(sha256(Buffer.concat([Buffer.from('klyro-factory'), accountHash])))
const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
  new xdr.HashIdPreimageContractId({
    networkId: Buffer.from(sha256(Buffer.from(PASS))),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer.publicKey()).toScAddress(), salt })),
  }),
)
const factoryId = StrKey.encodeContract(Buffer.from(sha256(preimage.toXDR())))
n.factoryId = factoryId
if (await exists(instanceKey(factoryId))) console.log(`  factory already deployed at ${factoryId}`)
else if (!YES && !(await exists(codeKey(factoryHash)))) console.log('  would deploy the factory (after the uploads): about 0.1 XLM')
else await run('deploy the factory', deployer, [Operation.createCustomContract({ address: new Address(deployer.publicKey()), wasmHash: factoryHash, salt, constructorArgs: [xdr.ScVal.scvBytes(accountHash)] })])

// 3. Rent: the shared code and the factory, to the maximum.
const keep = [codeKey(accountHash), codeKey(factoryHash), instanceKey(factoryId)]
const live = YES ? await liveUntil(n, keep) : null
if (!YES) console.log('  would renew the code and the factory to about 180 days: see stellar-budget.ts for the rent')
else if (live!.until.some((u) => u === null || u - live!.latest < MAX_TTL - 17_280))
  await run('renew the code and the factory to about 180 days', deployer, [Operation.extendFootprintTtl({ extendTo: MAX_TTL })], true, new SorobanDataBuilder().setReadOnly(keep).build())

// 4. Paymaster
const pm = await horizonAccount(paymaster.publicKey())
if (!pm) {
  const fund = process.env.PAYMASTER_FUND_XLM ?? '50'
  await run(`create the paymaster with ${fund} XLM`, deployer, [Operation.createAccount({ destination: paymaster.publicKey(), startingBalance: fund })], false)
}
const trusted = pm?.balances.some((b) => b.asset_code === 'USDC' && b.asset_issuer === USDC.getIssuer())
if (trusted) console.log('  paymaster already holds a USDC trustline')
else if (!YES && !pm) console.log('  would add the paymaster USDC trustline: about 0.0001 XLM, and 0.5 XLM held in reserve')
else await run('add the paymaster USDC trustline', paymaster, [Operation.changeTrust({ asset: USDC })], false)

console.log(`\n${YES ? 'Spent' : 'Estimated fees'}: ${xlm(spent)} (rent included; reserves are held, not spent).`)
console.log('\nBackend settings:')
console.log(`STELLAR_NETWORK=${NET}`)
console.log(`STELLAR_FACTORY_ID=${factoryId}`)
console.log('STELLAR_PAYMASTER_SECRET=<the paymaster secret you passed>')
if (process.env.STELLAR_RPC_URL) console.log(`STELLAR_RPC_URL=${RPC}`)
