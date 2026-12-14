/**
 * Deploys Klyro on Starknet (Sepolia or mainnet), safe to re-run:
 *   1. declares KlyroAccount and KlyroFactory (skipped when the class is already declared)
 *   2. deploys the factory through the Universal Deployer, pointed at the account class, with the
 *      deployer as its admin (the admin only publishes newer account classes for upgrades)
 *   3. prints the backend settings
 *
 * Starknet only accepts the Sierra version its sequencer supports, so build with the matching Scarb
 * (2.22, Sierra 1.10.0, for Starknet 0.14.4; the `starknet` dependency in Scarb.toml must match):
 *   cd contracts/starknet && scarb build
 *   STARKNET_NETWORK=sepolia DEPLOYER_ADDRESS=0x… DEPLOYER_KEY=0x… npx tsx scripts/starknet-deploy.ts          # checks, spends nothing
 *   STARKNET_NETWORK=sepolia DEPLOYER_ADDRESS=0x… DEPLOYER_KEY=0x… npx tsx scripts/starknet-deploy.ts --yes    # deploys
 *
 * The deployer must be a deployed Starknet account holding STRK. It can also be the relayer.
 * Optional: STARKNET_RPC_URL.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Account, RpcProvider, hash } from 'starknet'

const NET = process.env.STARKNET_NETWORK ?? 'sepolia'
if (NET !== 'sepolia' && NET !== 'mainnet') throw new Error('STARKNET_NETWORK must be sepolia or mainnet')
const RPC = process.env.STARKNET_RPC_URL ?? (NET === 'mainnet' ? 'https://starknet-rpc.publicnode.com' : 'https://starknet-sepolia-rpc.publicnode.com')
const YES = process.argv.includes('--yes')
const need = (k: string) => process.env[k] ?? (console.error(`Set ${k}.`), process.exit(1))

const provider = new RpcProvider({ nodeUrl: RPC })
const deployer = new Account({ provider, address: need('DEPLOYER_ADDRESS'), signer: need('DEPLOYER_KEY') })
// STARKNET_BUILD_DIR: a build from a different Scarb than the one the tests use.
const DIR = process.env.STARKNET_BUILD_DIR ?? join(import.meta.dirname, '../../contracts/starknet/target/dev')
const load = (name: string) => ({
  contract: JSON.parse(readFileSync(join(DIR, `klyro_starknet_${name}.contract_class.json`), 'utf8')),
  casm: JSON.parse(readFileSync(join(DIR, `klyro_starknet_${name}.compiled_contract_class.json`), 'utf8')),
})

async function declared(classHash: string) {
  try {
    await provider.getClass(classHash)
    return true
  } catch {
    return false
  }
}

async function declare(name: string) {
  const c = load(name)
  const classHash = hash.computeContractClassHash(c.contract)
  const sierra = c.contract.contract_class_version as string
  if (await declared(classHash)) {
    console.log(`${name}: already declared ${classHash}`)
    return classHash
  }
  console.log(`${name}: class ${classHash} (Sierra ${sierra})`)
  if (!YES) return classHash
  // The library's ceiling is 1.5x the estimate on both gas and price, and the whole ceiling must be in the
  // balance. A tighter one (about 1.1x gas, 1.2x price) still covers it.
  const est = await deployer.estimateDeclareFee(c)
  const resourceBounds = Object.fromEntries(
    Object.entries(est.resourceBounds).map(([k, v]) => [k, { max_amount: (BigInt(v.max_amount) * 3n) / 4n, max_price_per_unit: (BigInt(v.max_price_per_unit) * 4n) / 5n }]),
  ) as typeof est.resourceBounds
  const r = await deployer.declare(c, { resourceBounds })
  await provider.waitForTransaction(r.transaction_hash)
  console.log(`${name}: declared in ${r.transaction_hash}`)
  return r.class_hash
}

const accountClass = await declare('KlyroAccount')
const factoryClass = await declare('KlyroFactory')
const factoryAddress = hash.calculateContractAddressFromHash('0x4b4c59524f', factoryClass, [accountClass, deployer.address], 0)
if (YES) {
  const r = await deployer.deployContract({ classHash: factoryClass, constructorCalldata: [accountClass, deployer.address], salt: '0x4b4c59524f', unique: false })
  await provider.waitForTransaction(r.transaction_hash)
  console.log(`factory: deployed at ${r.contract_address} in ${r.transaction_hash}`)
} else {
  console.log(`factory: would deploy at ${factoryAddress}. Run again with --yes to spend STRK.`)
}
console.log(`
backend/.env:
STARKNET_NETWORK=${NET}
STARKNET_FACTORY=${factoryAddress}
STARKNET_ACCOUNT_CLASS=${accountClass}
STARKNET_RELAYER_ADDRESS=<a funded Starknet account>
STARKNET_RELAYER_KEY=<its private key>`)
