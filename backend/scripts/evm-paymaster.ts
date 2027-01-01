/**
 * Deploys KlyroPaymaster and funds its deposit, on every EVM network of this deployment
 * (STELLAR_NETWORK=testnet: Sepolia, Base Sepolia; mainnet: Ethereum, Base, Monad).
 *
 * Dry run by default: prints the relayer (EVM_RELAYER_KEY) address, the paymaster's address (the same
 * on every chain), balances, and what is missing. Spends only with --send.
 *
 *   npx tsx --env-file=.env scripts/evm-paymaster.ts                       # dry run
 *   npx tsx --env-file=.env scripts/evm-paymaster.ts --send --deposit=base-sepolia:0.01,sepolia:0.01
 */
import { createWalletClient, formatEther, http, parseEther, type Address } from 'viem'
import { loadConfig } from '../src/configuration/config'
import { CREATE2_DEPLOYER, evmNets, paymasterAddress, paymasterDeployData, paymasterDeposit, publicClient, relayer, sendFees } from '../src/gateway/evm-wallet'

const cfg = loadConfig()
const ctx = { cfg } as Parameters<typeof evmNets>[0]
const send = process.argv.includes('--send')
const deposits = Object.fromEntries(
  (process.argv.find((a) => a.startsWith('--deposit='))?.slice(10).split(',') ?? []).filter(Boolean).map((p) => {
    const [k, v] = p.split(':')
    return [k, parseEther(v)]
  }),
)

const from = relayer(ctx)
if (!from) throw new Error('Set EVM_RELAYER_KEY in backend/.env first.')
if (!cfg.EVM_PAYMASTER_OWNER) throw new Error('Set EVM_PAYMASTER_OWNER (the 0x address that may withdraw the deposit) in backend/.env first.')
const owner = cfg.EVM_PAYMASTER_OWNER as Address
const pm = paymasterAddress(from.address, owner)
console.log(`relayer (deployer, signer): ${from.address}\nowner: ${owner}\npaymaster (every chain): ${pm}\n${send ? 'SENDING' : 'dry run (add --send to spend)'}\n`)

for (const n of evmNets(ctx)) {
  if (n.userGas) {
    console.log(`${n.name}: people pay their own gas (EVM_USER_GAS_NETWORKS). Nothing to deploy, deposit or fund.`)
    continue
  }
  if (n.noPaymaster) {
    console.log(`${n.name}: runs without a paymaster (EVM_NO_PAYMASTER_NETWORKS). Only the relayer needs ${n.native.symbol} there.`)
    continue
  }
  const c = publicClient(n)
  const w = createWalletClient({ account: from, chain: n.chain, transport: http(n.rpc) })
  const [bal, code, fees] = await Promise.all([c.getBalance({ address: from.address }), c.getCode({ address: pm }), c.estimateFeesPerGas()])
  const price = fees.maxFeePerGas ?? fees.gasPrice ?? 0n
  const deployed = !!code && code !== '0x'
  // An account with no balance can't be estimated for: a dry run then uses a rough figure (the contract is about 6 KB).
  const gas = deployed
    ? 0n
    : await c.estimateGas({ account: from, to: CREATE2_DEPLOYER, data: paymasterDeployData(from.address, owner) }).catch(() => 1_600_000n)
  const deployCost = gas * price
  const want = deposits[n.id] ?? 0n
  const need = deployCost + want + 50_000n * price
  console.log(`${n.name}: relayer holds ${formatEther(bal)} ${n.native.symbol}; paymaster ${deployed ? `deployed, deposit ${formatEther((await paymasterDeposit(n, pm)) ?? 0n)}` : `not deployed (≈ ${formatEther(deployCost)} ${n.native.symbol})`}; to add to deposit: ${formatEther(want)}`)
  if (bal < need) {
    console.log(`  needs ≈ ${formatEther(need)} ${n.native.symbol} on ${from.address}: skipped`)
    continue
  }
  if (!send) continue
  if (!deployed) {
    const h = await w.sendTransaction({ to: CREATE2_DEPLOYER, data: paymasterDeployData(from.address, owner), ...(await sendFees(n)) })
    await c.waitForTransactionReceipt({ hash: h })
    console.log(`  deployed: ${n.explorer}/tx/${h}`)
  }
  if (want > 0n) {
    const h = await w.sendTransaction({ to: pm, value: want, data: '0xd0e30db0', ...(await sendFees(n)) }) // deposit()
    await c.waitForTransactionReceipt({ hash: h })
    console.log(`  deposited ${formatEther(want)}: ${n.explorer}/tx/${h}`)
  }
}
