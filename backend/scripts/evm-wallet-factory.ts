/**
 * Puts Coinbase Smart Wallet v1.1 (the wallet's code, then its factory) on an EVM network Coinbase has not deployed it to, such as
 * Injective, at the same addresses as everywhere else, so every wallet has the same address there too.
 *
 * Both were deployed through the Safe singleton factory, which gives the same address to the same code on every network. The
 * exact transactions are read from Ethereum and used only if they lead to the addresses Klyro expects.
 *
 * Dry run by default: spends only with --send, from EVM_RELAYER_KEY. Safe to run again: what is there is left alone.
 *
 *   npx tsx --env-file=.env scripts/evm-wallet-factory.ts injective [--send]
 */
import { createPublicClient, createWalletClient, formatEther, getContractAddress, http, keccak256, type Address, type Hex } from 'viem'
import { mainnet } from 'viem/chains'
import { loadConfig } from '../src/configuration/config'
import { CB_FACTORY, CB_IMPLEMENTATION } from '../src/gateway/evm'
import { evmNet, publicClient, relayer } from '../src/gateway/evm-wallet'

const SINGLETON: Address = '0x914d7Fec6aaC8cd542e72Bca78B30650d45643d7'
/** Coinbase's own deployments on Ethereum (block 19791673), in the order they must be made. */
const STEPS: { what: string; at: Address; tx: Hex }[] = [
  { what: 'wallet code', at: CB_IMPLEMENTATION as Address, tx: '0xdd4aae47824f66607ab783bb30272578c2443e70f2b9127264e850f3251f7fa9' },
  { what: 'factory', at: CB_FACTORY as Address, tx: '0xfbf9c8150a6c2d19dfb36ae13f3fc2569e39ba511611123b3a90638f178bfd8e' },
]

const id = process.argv[2] ?? ''
const send = process.argv.includes('--send')
const cfg = { ...loadConfig(), EVM_WALLET_NETWORKS: id }
const ctx = { cfg } as Parameters<typeof evmNet>[0]
const n = evmNet(ctx, id)
if (!n) throw new Error('Name one network, such as injective.')
const from = relayer(ctx)
if (!from) throw new Error('Set EVM_RELAYER_KEY in backend/.env first.')
const c = publicClient(n)
if ((await c.getChainId()) !== n.chain.id) throw new Error('That RPC is for another network.')
const eth = createPublicClient({ chain: mainnet, transport: http('https://ethereum-rpc.publicnode.com', { retryCount: 3 }) })
const price = (((await c.estimateFeesPerGas()).maxFeePerGas ?? 0n) * 12n) / 10n
const held = await c.getBalance({ address: from.address })
console.log(`${n.name}: ${from.address} holds ${formatEther(held)} ${n.native.symbol}\n${send ? 'SENDING' : 'dry run (add --send to spend)'}`)

const there = async (a: Address) => ((await c.getCode({ address: a })) ?? '0x') !== '0x'
for (const s of STEPS) {
  if (await there(s.at)) {
    console.log(`${s.what} ${s.at}: already there`)
    continue
  }
  const t = await eth.getTransaction({ hash: s.tx })
  const salt = t.input.slice(0, 66) as Hex
  const at = getContractAddress({ opcode: 'CREATE2', from: SINGLETON, salt, bytecodeHash: keccak256(`0x${t.input.slice(66)}`) })
  if (t.to?.toLowerCase() !== SINGLETON.toLowerCase() || at.toLowerCase() !== s.at.toLowerCase()) throw new Error(`The ${s.what} transaction does not lead to ${s.at}. Nothing was sent.`)
  const gas = ((await c.estimateGas({ to: SINGLETON, data: t.input })) * 115n) / 100n
  console.log(`${s.what} ${s.at}: to deploy, at most ${formatEther(gas * price)} ${n.native.symbol}`)
  if (!send) continue
  if (held < gas * price) throw new Error(`Not enough ${n.native.symbol} on ${from.address}.`)
  const hash = await createWalletClient({ account: from, chain: n.chain, transport: http(n.rpc) }).sendTransaction({ to: SINGLETON, data: t.input, gas, maxFeePerGas: price })
  console.log(`  sent: ${n.explorer}/tx/${hash}`)
  await c.waitForTransactionReceipt({ hash, timeout: 90_000 })
  if (!(await there(s.at))) throw new Error(`The ${s.what} is not at ${s.at}. Look at the transaction before trying again.`)
  console.log('  deployed')
}
