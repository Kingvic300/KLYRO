/**
 * Klyro smart wallets on EVM: one Coinbase Smart Wallet (v1.1, ERC-4337 v0.6) per Klyro wallet, at the
 * same address on Ethereum, Base and Monad. Its address comes from the wallet's first passkey alone
 * (factory.createAccount([passkey0], 0)), so it never changes: the wallet's other passkeys are added
 * as owners of the same account, and removed ones taken off, inside the next operation any owner signs.
 *
 * Gas: KlyroPaymaster (contracts/evm) pays for operations Klyro's server built and signed, deployed by
 * CREATE2 at one address on every chain. Klyro submits them itself (EntryPoint.handleOps) from
 * EVM_RELAYER_KEY, which is refunded by the EntryPoint from the paymaster's deposit. On EVM_USER_GAS_NETWORKS Klyro takes no part:
 * the wallet pays the EntryPoint with its own coin, and an outside bundler submits.
 *
 * Checked on-chain 2026-12-11: the factory 0x0BA5…428a, implementation 0x0001…9e72 (removeOwnerAtIndex
 * (uint256,bytes): v1.1) and EntryPoint v0.6 are deployed on Ethereum, Base, Monad, Sepolia and Base Sepolia.
 */
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  http,
  keccak256,
  pad,
  parseAbi,
  concat,
  toHex,
  type Address,
  type Hex,
  type Transport,
} from 'viem'
import { entryPoint06Abi, entryPoint06Address, getUserOperationHash, type UserOperation } from 'viem/account-abstraction'
import { privateKeyToAccount } from 'viem/accounts'
import { arbitrum, avalanche, base, baseSepolia, injective, mainnet as ethereum, monad, optimism, polygon, sepolia, type Chain } from 'viem/chains'
import { KLYRO_PAYMASTER as paymasterArtifact } from './klyro-paymaster.artifact'
import type { Ctx } from '../configuration/context'
import { bundlerAt, BundlerError, rpcOp, type Bundler } from './bundler'
import { EVM_USDT } from '@klyro/sdk/verify/evm'
import { CB_FACTORY, passkeyOwner, smartWalletAddress } from './evm'

export type EvmNetId = 'ethereum' | 'base' | 'monad' | 'arbitrum' | 'optimism' | 'polygon' | 'avalanche' | 'injective' | 'sepolia' | 'base-sepolia'
export interface EvmNet {
  id: EvmNetId
  name: string
  chain: Chain
  rpc: string
  usdc: Address
  /** Tether, where it is there (6 decimals, like USDC). */
  usdt?: Address
  native: { symbol: string; gecko: string }
  explorer: string
  /**
   * Where the usual gas is not enough. `verify`: more for checking the passkey, on a network without the P-256 precompile (the
   * wallet then does the maths itself). `usdc`: what one USDC transfer may use, where Circle's token does more work.
   */
  gas?: { verify: bigint; usdc: bigint }
  /** Klyro has no paymaster here (EVM_NO_PAYMASTER_NETWORKS): operations carry a gas price of zero and the relayer pays for them. */
  noPaymaster?: boolean
  /** People pay the gas here with their own coin, and this bundler sends (EVM_USER_GAS_NETWORKS). A function, so its URL is never printed. */
  userGas?: Bundler
  /** Ethereum itself: new accounts and storage cost several times more from the Glamsterdam upgrade on (EIP-8037), so what they cost is asked. */
  stateGas?: boolean
}

/**
 * Ethereum with a least tip. Nodes there suggest almost nothing when blocks have room (9 wei on 2027-01-01, when half the
 * blocks had a median tip of 0.013 gwei or more), and a send left waiting expires in 5 minutes. Set on the chain, which fee
 * estimates follow. Sending does not (viem takes the node's own fees), so a transaction there needs `sendFees` too.
 */
export const ETHEREUM_MIN_TIP = 20_000_000n // 0.02 gwei
export const ethereumTip = (suggested: bigint) => (suggested > ETHEREUM_MIN_TIP ? suggested : ETHEREUM_MIN_TIP)
const ethereumTipped: Chain = {
  ...ethereum,
  fees: { maxPriorityFeePerGas: async ({ client }) => ethereumTip(BigInt(await client.request({ method: 'eth_maxPriorityFeePerGas' } as never).catch(() => '0x0') as string)) },
}

const NETS: Record<'mainnet' | 'testnet', EvmNet[]> = {
  mainnet: [
    { id: 'ethereum', name: 'Ethereum', chain: ethereumTipped, rpc: 'https://ethereum-rpc.publicnode.com', usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', usdt: EVM_USDT[ethereum.id], native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: 'https://etherscan.io', stateGas: true },
    { id: 'base', name: 'Base', chain: base, rpc: 'https://base-rpc.publicnode.com', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', usdt: EVM_USDT[base.id], native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: 'https://basescan.org' },
    { id: 'arbitrum', name: 'Arbitrum', chain: arbitrum, rpc: 'https://arbitrum-one-rpc.publicnode.com', usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', usdt: EVM_USDT[arbitrum.id], native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: 'https://arbiscan.io' },
    { id: 'optimism', name: 'Optimism', chain: optimism, rpc: 'https://optimism-rpc.publicnode.com', usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', usdt: EVM_USDT[optimism.id], native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: 'https://optimistic.etherscan.io' },
    { id: 'polygon', name: 'Polygon', chain: polygon, rpc: 'https://polygon-bor-rpc.publicnode.com', usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', usdt: EVM_USDT[polygon.id], native: { symbol: 'POL', gecko: 'polygon-ecosystem-token' }, explorer: 'https://polygonscan.com' },
    { id: 'avalanche', name: 'Avalanche', chain: avalanche, rpc: 'https://avalanche-c-chain-rpc.publicnode.com', usdc: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', usdt: EVM_USDT[avalanche.id], native: { symbol: 'AVAX', gecko: 'avalanche-2' }, explorer: 'https://snowtrace.io' },
    { id: 'monad', name: 'Monad', chain: monad, rpc: 'https://rpc.monad.xyz', usdc: '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', usdt: EVM_USDT[monad.id], native: { symbol: 'MON', gecko: 'monad' }, explorer: 'https://monadscan.com' },
    // Rehearsed on 2026-12-27 (scripts/evm-wallet-check.ts injective): no P-256 precompile, and a USDC transfer there uses 205k gas. Coinbase
    // had not put its wallet there, so Klyro did, at the same addresses (scripts/evm-wallet-factory.ts, 2026-12-27).
    { id: 'injective', name: 'Injective', chain: injective, rpc: 'https://sentry.evm-rpc.injective.network', usdc: '0xa00C59fF5a080D2b954d0c75e46E22a0c371235a', native: { symbol: 'INJ', gecko: 'injective-protocol' }, explorer: 'https://blockscout.injective.network', gas: { verify: 600_000n, usdc: 400_000n } },
  ],
  // Monad's testnet has no Coinbase Smart Wallet factory, so testing runs on Ethereum's and Base's testnets.
  testnet: [
    { id: 'sepolia', name: 'Sepolia', chain: sepolia, rpc: 'https://ethereum-sepolia-rpc.publicnode.com', usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: 'https://sepolia.etherscan.io', stateGas: true },
    { id: 'base-sepolia', name: 'Base Sepolia', chain: baseSepolia, rpc: 'https://sepolia.base.org', usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', native: { symbol: 'ETH', gecko: 'ethereum' }, explorer: 'https://sepolia.basescan.org' },
  ],
}

export const evmNets = (ctx: Ctx) => {
  const on = new Set(ctx.cfg.EVM_WALLET_NETWORKS.split(',').map((x) => x.trim()))
  const bare = new Set((ctx.cfg.EVM_NO_PAYMASTER_NETWORKS ?? '').split(',').map((x) => x.trim()))
  const own = new Set((ctx.cfg.EVM_USER_GAS_NETWORKS ?? '').split(',').map((x) => x.trim()))
  const bundler = ctx.cfg.EVM_BUNDLER_URL
  return NETS[ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet']
    // With nobody to send there, money could arrive and not leave: the network stays off.
    .filter((n) => on.has(n.id) && (!own.has(n.id) || !!bundler))
    .map((n) => (own.has(n.id) ? { ...n, userGas: bundlerAt(bundler!, n.chain.id, ctx.fetch) } : bare.has(n.id) ? { ...n, noPaymaster: true } : n))
}
export const evmNet = (ctx: Ctx, id: string) => evmNets(ctx).find((n) => n.id === id) ?? null

export const WALLET_ABI = parseAbi([
  'function execute(address target, uint256 value, bytes data)',
  'function executeBatch((address target, uint256 value, bytes data)[] calls)',
  'function addOwnerPublicKey(bytes32 x, bytes32 y)',
  'function addOwnerAddress(address owner)',
  'function removeOwnerAtIndex(uint256 index, bytes owner)',
  'function ownerAtIndex(uint256 index) view returns (bytes)',
  'function nextOwnerIndex() view returns (uint256)',
])
const FACTORY_ABI = parseAbi(['function createAccount(bytes[] owners, uint256 nonce) payable returns (address)'])
const ERC20_ABI = parseAbi(['function transfer(address to, uint256 amount) returns (bool)', 'function balanceOf(address) view returns (uint256)'])
const PAYMASTER_ABI = parseAbi(['function senderNonce(address) view returns (uint256)', 'function getDeposit() view returns (uint256)', 'function deposit() payable'])

/** The deterministic CREATE2 deployer (Arachnid's), present on every chain above. */
export const CREATE2_DEPLOYER: Address = '0x4e59b44847b379578588920ca78fbf26c0b4956c'
const PAYMASTER_SALT = keccak256(toHex('klyro.paymaster.v1'))

const clients = new Map<string, ReturnType<typeof createPublicClient>>()
/** Reads only. Injective's public node now and then refuses a good request as "invalid parameters" and takes the same one a moment later. */
function patient(url: string): Transport {
  const inner = http(url, { timeout: 20_000, retryCount: 2 })
  return (o) => {
    const t = inner(o)
    const request = (async (args: { method: string; params?: unknown }) => {
      for (let i = 0; ; i++)
        try {
          return await t.request(args as never)
        } catch (e) {
          if (i >= 2 || (e as { code?: number }).code !== -32602) throw e
          await new Promise((r) => setTimeout(r, 200 * (i + 1)))
        }
    }) as typeof t.request
    return { ...t, request }
  }
}
export function publicClient(n: EvmNet) {
  let c = clients.get(n.id)
  if (!c) clients.set(n.id, (c = createPublicClient({ chain: n.chain, pollingInterval: 500, transport: n.id === 'injective' ? patient(n.rpc) : http(n.rpc, { timeout: 20_000, retryCount: 2 }) })))
  return c
}

/** Fees to send a transaction with on Ethereum, so its least tip holds. Nothing elsewhere: viem picks them. */
export async function sendFees(n: EvmNet) {
  if (n.id !== 'ethereum') return {}
  const { maxFeePerGas, maxPriorityFeePerGas } = await publicClient(n).estimateFeesPerGas()
  return { maxFeePerGas, maxPriorityFeePerGas }
}

/** Klyro's relayer and paymaster signer (EVM_RELAYER_KEY), or null. */
export function relayer(ctx: Ctx) {
  return ctx.cfg.EVM_RELAYER_KEY ? privateKeyToAccount(ctx.cfg.EVM_RELAYER_KEY as Hex) : null
}

/** The paymaster's deploy code: KlyroPaymaster(EntryPoint v0.6, signer, owner). */
export function paymasterInitCode(signer: Address, owner: Address) {
  return encodeDeployData({ abi: paymasterArtifact.abi, bytecode: paymasterArtifact.bytecode as Hex, args: [entryPoint06Address, signer, owner] })
}
/** Its address: the same on every chain, as CREATE2 from the deterministic deployer. */
export function paymasterAddress(signer: Address, owner: Address): Address {
  return getContractAddress({ opcode: 'CREATE2', from: CREATE2_DEPLOYER, salt: PAYMASTER_SALT, bytecode: paymasterInitCode(signer, owner) })
}
/** Calldata for the deterministic deployer: salt ‖ init code. */
export const paymasterDeployData = (signer: Address, owner: Address) => concat([PAYMASTER_SALT, paymasterInitCode(signer, owner)])

export interface Sponsor {
  signer: ReturnType<typeof privateKeyToAccount>
  paymaster: Address
}
export function sponsor(ctx: Ctx): Sponsor | null {
  const signer = relayer(ctx)
  if (!signer || !ctx.cfg.EVM_PAYMASTER_OWNER) return null
  return { signer, paymaster: paymasterAddress(signer.address, ctx.cfg.EVM_PAYMASTER_OWNER as Address) }
}

/** Where a send's fee goes. Without a paymaster it is always the relayer, so each send refills what it took. */
export const feeCollector = (ctx: Ctx, n: EvmNet, sp: Sponsor) => getAddress(n.noPaymaster ? sp.signer.address : (ctx.cfg.EVM_FEE_COLLECTOR ?? sp.signer.address))

/* ------------------------------------------------------------------ owners */

/** A passkey as the wallet's owner bytes: abi.encode(x, y), 64 bytes. */
export const ownerOf = (publicKey: Uint8Array): Hex => `0x${passkeyOwner(publicKey)}`
/** An address as owner bytes: abi.encode(address), 32 bytes. */
export const addressOwner = (a: Address): Hex => pad(a.toLowerCase() as Hex, { size: 32 })
export const isAddressOwner = (o: Hex) => o.length === 66
export const walletAddressOf = (firstPasskey: Uint8Array) => smartWalletAddress(firstPasskey) as Address

/** The wallet's owners on `n` by index (removed ones are '0x'), or null while it is not deployed there. */
export async function ownersOn(n: EvmNet, address: Address): Promise<Hex[] | null> {
  const c = publicClient(n)
  // Asked together: a wallet that isn't there yet has no code, and its count is then ignored.
  const [code, count] = await Promise.all([c.getCode({ address }), c.readContract({ address, abi: WALLET_ABI, functionName: 'nextOwnerIndex' }).then((n) => ({ n }), (error: unknown) => ({ error }))])
  if (!code || code === '0x') return null
  if ('error' in count) throw count.error
  const next = count.n
  return Promise.all(Array.from({ length: Number(next) }, (_, i) => c.readContract({ address, abi: WALLET_ABI, functionName: 'ownerAtIndex', args: [BigInt(i)] })))
}

/**
 * The calls that make the wallet's owners match `want` (the wallet's passkeys on Stellar): add the
 * missing, remove the gone. Never removes `keep` (the passkey signing this very operation), so the
 * wallet always has an owner.
 *
 * An owner that is an address, not a passkey, is the wallet's recovery code. It is left alone unless `recovery`
 * says otherwise: an address makes it the only one, null takes it off.
 */
export function ownerSync(address: Address, current: Hex[], want: Hex[], keep: Hex, recovery?: Address | null) {
  const lc = (h: Hex) => h.toLowerCase()
  const have = new Set(current.filter((o) => o !== '0x').map(lc))
  const calls: { to: Address; value: bigint; data: Hex }[] = []
  for (const o of want) {
    if (have.has(lc(o))) continue
    calls.push({ to: address, value: 0n, data: encodeFunctionData({ abi: WALLET_ABI, functionName: 'addOwnerPublicKey', args: [`0x${o.slice(2, 66)}`, `0x${o.slice(66, 130)}`] }) })
  }
  if (recovery && !have.has(lc(addressOwner(recovery)))) calls.push({ to: address, value: 0n, data: encodeFunctionData({ abi: WALLET_ABI, functionName: 'addOwnerAddress', args: [recovery] }) })
  const wanted = new Set(want.map(lc))
  if (recovery) wanted.add(lc(addressOwner(recovery)))
  current.forEach((o, i) => {
    if (isAddressOwner(o) && recovery === undefined) return
    if (o === '0x' || wanted.has(lc(o)) || lc(o) === lc(keep)) return
    calls.push({ to: address, value: 0n, data: encodeFunctionData({ abi: WALLET_ABI, functionName: 'removeOwnerAtIndex', args: [BigInt(i), o] }) })
  })
  return calls
}

/* ------------------------------------------------------------------ operations */

/** A v0.6 user operation with every field set, as handleOps takes it. */
export interface Op06 {
  sender: Address
  nonce: bigint
  initCode: Hex
  callData: Hex
  callGasLimit: bigint
  verificationGasLimit: bigint
  preVerificationGas: bigint
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
  paymasterAndData: Hex
  signature: Hex
}

/** bigint ⇄ string for Redis and JSON. */
export const opOut = (op: Op06) => Object.fromEntries(Object.entries(op).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])) as Record<keyof Op06, string>
export const opIn = (o: Record<keyof Op06, string>): Op06 => ({ ...o, nonce: BigInt(o.nonce), callGasLimit: BigInt(o.callGasLimit), verificationGasLimit: BigInt(o.verificationGasLimit), preVerificationGas: BigInt(o.preVerificationGas), maxFeePerGas: BigInt(o.maxFeePerGas), maxPriorityFeePerGas: BigInt(o.maxPriorityFeePerGas) }) as Op06

export type Asset = 'native' | 'USDC' | 'USDT'
/** What the asset is called on this network, and how many decimals it has. */
export const symbolOn = (n: EvmNet, asset: Asset) => (asset === 'native' ? n.native.symbol : asset)
export const decimalsOf = (asset: Asset) => (asset === 'native' ? 18 : 6)
export const holds = (n: EvmNet, asset: Asset) => asset !== 'USDT' || !!n.usdt

export function transferCall(n: EvmNet, asset: Asset, to: Address, amount: bigint) {
  if (asset === 'native') return { to, value: amount, data: '0x' as Hex }
  const token = asset === 'USDT' ? n.usdt : n.usdc
  if (!token) throw new Error(`${asset} is not on ${n.name}`)
  return { to: token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [to, amount] }) }
}

export async function balancesOn(n: EvmNet, address: Address) {
  const c = publicClient(n)
  const token = (t?: Address) => (t ? c.readContract({ address: t, abi: ERC20_ABI, functionName: 'balanceOf', args: [address] }).catch(() => 0n) : 0n)
  const [native, usdc, usdt] = await Promise.all([c.getBalance({ address }), token(n.usdc), token(n.usdt)])
  return { native, usdc, usdt }
}
export const heldOf = (b: Awaited<ReturnType<typeof balancesOn>>, asset: Asset) => (asset === 'native' ? b.native : asset === 'USDT' ? b.usdt : b.usdc)

/**
 * The gas an operation is expected to use (not its limits), for the fee: measured on Sepolia and Base
 * Sepolia 2026-12-11 (validation 267k–370k with the wallet's creation, then about 60k per call).
 */
export const expectedGas = (deploying: boolean, calls: number) => BigInt(deploying ? 450_000 : 250_000) + BigInt(calls) * 60_000n

/** What creating a wallet used everywhere before Glamsterdam, and what `expectedGas` and `limits` allow for. */
const CREATION_GAS = 220_000n
/** With dear storage: more for a payment that opens an account or a token balance, and for adding an owner (four new slots). */
const DEAR_PAYMENT = 180_000n
const DEAR_OWNER = 400_000n
/** The extra gas of an operation on a network where storage is dear, from the extra a wallet's creation costs there. */
export const dearGas = (creation: bigint, deploying: boolean, owners: number, payments = 0) => (creation > 0n ? (deploying ? creation : 0n) + BigInt(owners) * DEAR_OWNER + BigInt(payments) * DEAR_PAYMENT : 0n)

const creations = new Map<string, { at: number; extra: bigint }>()
/** How much more creating a wallet costs on `n` than it used to, as its node estimates it now. 0 where storage has its old price. Kept for ten minutes. */
export async function creationExtra(n: EvmNet): Promise<bigint> {
  if (!n.stateGas) return 0n
  const known = creations.get(n.id)
  if (known && Date.now() - known.at < 600_000) return known.extra
  // A wallet for an owner nobody has: the same work as a real first send.
  const data = encodeFunctionData({ abi: FACTORY_ABI, functionName: 'createAccount', args: [[toHex(crypto.getRandomValues(new Uint8Array(64)))], 0n] })
  const used = await publicClient(n).estimateGas({ account: CREATE2_DEPLOYER, to: CB_FACTORY as Address, data })
  // Estimates move a little: only a real change counts.
  const extra = used > (CREATION_GAS * 13n) / 10n ? used - CREATION_GAS : 0n
  creations.set(n.id, { at: Date.now(), extra })
  return extra
}

/** Gas limits for one operation: generous, since unused gas is refunded to the paymaster (v0.6). */
function limits(n: EvmNet, deploying: boolean, calls: { to: Address; data: Hex; gas?: bigint }[], owners: number, creation: bigint) {
  const call = 40_000n + calls.reduce((s, c) => s + (c.gas ?? (c.data === '0x' ? 40_000n : n.gas && c.to.toLowerCase() === n.usdc.toLowerCase() ? n.gas.usdc : 80_000n)), 0n)
  // Half as much again for the creation: a claim link's wallet has two owners, not one.
  return { callGasLimit: call + dearGas(creation, false, owners, calls.length - owners), verificationGasLimit: (deploying ? 700_000n + (creation * 3n) / 2n : 400_000n) + (n.gas?.verify ?? 0n), preVerificationGas: 80_000n }
}

/**
 * Builds the operation for `calls`, from the wallet at `address` (created with `first`, its first passkey, or
 * with several owners, when not deployed yet), with Klyro's paymaster signature for `validSecs`. Returns it unsigned by the
 * wallet, with the hash its passkey signs.
 *
 * Where there is no paymaster the gas price is zero instead: the EntryPoint then asks the wallet for nothing, and the relayer
 * pays. Such an operation has no end time of its own (the paymaster's signature had one): only another with the same nonce stops it.
 * Where people pay their own gas it has the network's price, and the same is true of its end time.
 */
export async function buildOperation(n: EvmNet, sp: Sponsor, address: Address, first: Hex | Hex[], deployed: boolean, calls: { to: Address; value: bigint; data: Hex; gas?: bigint }[], validSecs = 300) {
  const c = publicClient(n)
  const callData = calls.length === 1 ? encodeFunctionData({ abi: WALLET_ABI, functionName: 'execute', args: [calls[0].to, calls[0].value, calls[0].data] }) : encodeFunctionData({ abi: WALLET_ABI, functionName: 'executeBatch', args: [calls.map((x) => ({ target: x.to, value: x.value, data: x.data }))] })
  const initCode: Hex = deployed ? '0x' : concat([CB_FACTORY as Address, encodeFunctionData({ abi: FACTORY_ABI, functionName: 'createAccount', args: [typeof first === 'string' ? [first] : first, 0n] })])
  const sponsored = !n.noPaymaster && !n.userGas
  const [nonce, fees, pmNonce, creation] = await Promise.all([
    c.readContract({ address: entryPoint06Address, abi: entryPoint06Abi, functionName: 'getNonce', args: [address, 0n] }),
    n.noPaymaster ? null : n.userGas ? userGasPrice(n) : c.estimateFeesPerGas(),
    !sponsored ? 0n : c.readContract({ address: sp.paymaster, abi: PAYMASTER_ABI, functionName: 'senderNonce', args: [address] }),
    creationExtra(n),
  ])
  const maxPriorityFeePerGas = fees?.maxPriorityFeePerGas ?? 0n
  const maxFeePerGas = ((fees?.maxFeePerGas ?? fees?.gasPrice ?? 0n) * 12n) / 10n
  const op: Op06 = { sender: address, nonce, initCode, callData, ...limits(n, !deployed, calls, calls.filter((x) => x.to.toLowerCase() === address.toLowerCase()).length, creation), maxFeePerGas, maxPriorityFeePerGas, paymasterAndData: '0x' as Hex, signature: '0x' as Hex }
  const now = Math.floor(Date.now() / 1000)
  const validUntil = now + validSecs
  const validAfter = now - 60
  // The wallet pays what it uses, so the room for surprises is smaller: it has to hold all of it up front.
  if (n.userGas) op.verificationGasLimit = (deployed ? USER_GAS_VERIFY : USER_GAS_CREATE + (creation * 3n) / 2n) + (n.gas?.verify ?? 0n)
  if (sponsored) op.paymasterAndData = concat([sp.paymaster, encodeAbiParameters([{ type: 'uint48' }, { type: 'uint48' }], [validUntil, validAfter]), await sp.signer.signMessage({ message: { raw: paymasterHash(n, sp.paymaster, op, pmNonce, validUntil, validAfter) } })])
  const hash = getUserOperationHash({ chainId: n.chain.id, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: op as UserOperation<'0.6'> })
  return { op, hash }
}

/* ------------------------------------------------------------------ gas paid by the person */

/** What checking a passkey may use where the wallet pays: measured 2027-01-01 by scripts/evm-user-gas-check.ts, with room to spare. */
const USER_GAS_VERIFY = 200_000n
const USER_GAS_CREATE = 520_000n

/** The gas price to offer: the network's own, or the bundler's when it asks for more (Pimlico refuses less than its own). */
async function userGasPrice(n: EvmNet) {
  const [own, asked] = await Promise.all([
    publicClient(n).estimateFeesPerGas(),
    n.userGas!<{ standard?: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } } | null>('pimlico_getUserOperationGasPrice', []).then((r) => r?.standard, () => undefined),
  ])
  const most = (a: bigint, b?: Hex) => (b && BigInt(b) > a ? BigInt(b) : a)
  return { gasPrice: undefined, maxFeePerGas: most(own.maxFeePerGas ?? 0n, asked?.maxFeePerGas), maxPriorityFeePerGas: most(own.maxPriorityFeePerGas ?? 0n, asked?.maxPriorityFeePerGas) }
}

/** The most an operation can cost a wallet that pays for itself: what the EntryPoint (v0.6) asks for before it runs, and its ceiling after. */
export const mostGasCost = (op: Pick<Op06, 'callGasLimit' | 'verificationGasLimit' | 'preVerificationGas' | 'maxFeePerGas'>) => (op.callGasLimit + op.verificationGasLimit + op.preVerificationGas) * op.maxFeePerGas

/** What this wallet has at the EntryPoint: gas it paid for and did not use. The next operation uses it first. */
export const gasCredit = (n: EvmNet, address: Address) => publicClient(n).readContract({ address: entryPoint06Address, abi: entryPoint06Abi, functionName: 'balanceOf', args: [address] })

/** A signature of a real one's shape and length, that opens nothing: for asking what an operation would use. */
const STUB_SIGNATURE = walletSignature(
  0,
  new Uint8Array(37).fill(255),
  new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: 'f'.repeat(43), origin: 'https://klyro.usestakesync.xyz', crossOrigin: false })),
  new Uint8Array(64).fill(0x55),
)

/** The bundler's own count of the gas, on top of ours where it is more. Throws when it says the payment itself would fail. */
export async function askGas(n: EvmNet, op: Op06) {
  const r = await n.userGas!<{ preVerificationGas: Hex; callGasLimit: Hex }>('eth_estimateUserOperationGas', [rpcOp({ ...op, signature: STUB_SIGNATURE }), entryPoint06Address])
  const more = (ours: bigint, theirs: Hex) => (BigInt(theirs) > ours ? BigInt(theirs) : ours)
  // All of preVerificationGas is charged, used or not: take theirs and a tenth, not our round number.
  const next = { ...op, callGasLimit: more(op.callGasLimit, r.callGasLimit), preVerificationGas: (BigInt(r.preVerificationGas) * 11n) / 10n }
  return { op: next, hash: operationHash(n, next) }
}

export const operationHash = (n: EvmNet, op: Op06) => getUserOperationHash({ chainId: n.chain.id, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: op as UserOperation<'0.6'> })

/** How an operation sent by the bundler ended, or null while nobody can say. The bundler finds the transaction; the network's own node says what it did. */
export async function operationResult(n: EvmNet, opHash: Hex): Promise<{ hash: Hex; success: boolean } | null> {
  const found = await n.userGas?.<{ receipt?: { transactionHash?: Hex } } | null>('eth_getUserOperationReceipt', [opHash]).catch(() => null)
  const hash = found?.receipt?.transactionHash
  const receipt = hash ? await publicClient(n).getTransactionReceipt({ hash }).catch(() => null) : null
  // A transaction without this very operation in it is not an answer about it.
  if (!receipt || !opEvent(receipt, opHash)) return null
  return { hash: hash!, success: wentThrough(receipt, opHash) }
}

/** Hands a signed operation to the bundler and waits for it. `hash` is '' while the transaction that carried it is not known. */
async function submitByBundler(n: EvmNet, op: Op06, waitMs: number) {
  const opHash = operationHash(n, op)
  // The bundler checks the signature and the gas, not the payment inside. Run that first, or the gas is spent on a send that fails.
  if (op.initCode === '0x') await publicClient(n).call({ account: entryPoint06Address, to: op.sender, data: op.callData })
  await n.userGas!<Hex>('eth_sendUserOperation', [rpcOp(op), entryPoint06Address]).catch((e: unknown) => {
    // No answer is not a no: it may have been taken, so look for it below.
    if (e instanceof BundlerError && !e.refused) return
    if (/already known/i.test((e as Error).message)) return
    throw e
  })
  for (const end = Date.now() + waitMs; ; ) {
    const r = await operationResult(n, opHash)
    if (r) return { hash: r.hash as string, opHash, success: r.success, pending: false, explorer: `${n.explorer}/tx/${r.hash}` }
    if (Date.now() >= end) break
    await new Promise((ok) => setTimeout(ok, 3_000))
  }
  const tx = await landed(n, opHash)
  if (tx) return { hash: tx as string, opHash, success: true, pending: false, explorer: `${n.explorer}/tx/${tx}` }
  return { hash: '', opHash, success: false, pending: true, explorer: `${n.explorer}/address/${op.sender}` }
}

/** KlyroPaymaster.getHash, computed here (the contract checks the same). */
export function paymasterHash(n: EvmNet, paymaster: Address, op: Omit<Op06, 'paymasterAndData' | 'signature'>, senderNonce: bigint, validUntil: number, validAfter: number) {
  const inner = keccak256(
    encodeAbiParameters(
      ['address', 'uint256', 'bytes32', 'bytes32', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256'].map((type) => ({ type })),
      [op.sender, op.nonce, keccak256(op.initCode), keccak256(op.callData), op.callGasLimit, op.verificationGasLimit, op.preVerificationGas, op.maxFeePerGas, op.maxPriorityFeePerGas],
    ),
  )
  return keccak256(encodeAbiParameters(['bytes32', 'uint256', 'address', 'uint256', 'uint48', 'uint48'].map((type) => ({ type })), [inner, BigInt(n.chain.id), paymaster, senderNonce, validUntil, validAfter]))
}

/**
 * The wallet's signature for one passkey assertion: SignatureWrapper(ownerIndex, abi.encode(WebAuthnAuth)).
 * `rs` is the 64-byte low-s signature (the contract refuses high s).
 */
export function walletSignature(ownerIndex: number, authenticatorData: Uint8Array, clientDataJSON: Uint8Array, rs: Uint8Array): Hex {
  const json = new TextDecoder().decode(clientDataJSON)
  const challengeIndex = json.indexOf('"challenge":"')
  const typeIndex = json.indexOf('"type":"webauthn.get"')
  if (challengeIndex < 0 || typeIndex < 0) throw new Error('That passkey response has no challenge or type.')
  const auth = encodeAbiParameters(
    [{ type: 'tuple', components: [{ name: 'authenticatorData', type: 'bytes' }, { name: 'clientDataJSON', type: 'string' }, { name: 'challengeIndex', type: 'uint256' }, { name: 'typeIndex', type: 'uint256' }, { name: 'r', type: 'uint256' }, { name: 's', type: 'uint256' }] }],
    [{ authenticatorData: toHex(authenticatorData), clientDataJSON: json, challengeIndex: BigInt(challengeIndex), typeIndex: BigInt(typeIndex), r: BigInt(toHex(rs.slice(0, 32))), s: BigInt(toHex(rs.slice(32))) }],
  )
  return encodeAbiParameters([{ type: 'tuple', components: [{ name: 'ownerIndex', type: 'uint256' }, { name: 'signatureData', type: 'bytes' }] }], [{ ownerIndex: BigInt(ownerIndex), signatureData: auth }])
}

/** The wallet's signature by an owner that is an address (the recovery code): a plain 65-byte signature of the hash. */
export const addressSignature = (ownerIndex: number, signature: Hex): Hex =>
  encodeAbiParameters([{ type: 'tuple', components: [{ name: 'ownerIndex', type: 'uint256' }, { name: 'signatureData', type: 'bytes' }] }], [{ ownerIndex: BigInt(ownerIndex), signatureData: signature }])

/**
 * The most gas handleOps can need for one operation, from its own signed limits. EntryPoint v0.6 spends at most the
 * verification limit validating, then must still hold call + verification gas (for postOp), with 1/64 kept back per call.
 */
export function handleOpsGas(op: Pick<Op06, 'callGasLimit' | 'verificationGasLimit' | 'preVerificationGas'>) {
  return ((op.callGasLimit + op.verificationGasLimit * 2n + op.preVerificationGas + 100_000n) * 64n) / 63n
}

/** Gas limit to send with: the estimate and a margin, never above what the operation can use. A bad estimate must not price the relayer out. */
export function submitGas(estimate: bigint, most: bigint) {
  const g = (estimate * 115n) / 100n
  return g < most ? g : most
}

/** Submits a signed operation from Klyro's relayer and waits for it. Simulated first, so a bad one costs nothing. */
export async function submitOperation(ctx: Ctx, n: EvmNet, op: Op06, waitMs = 90_000): Promise<{ hash: string; opHash?: Hex; success: boolean; pending: boolean; explorer: string }> {
  if (n.userGas) return submitByBundler(n, op, waitMs)
  const from = relayer(ctx)
  if (!from) throw new Error('No relayer key.')
  const c = publicClient(n)
  // Without a paymaster the fee inside the operation is all that pays the relayer back, and a failure inside it does not show in
  // the gas estimate: run it first. (A wallet not created yet can't be run alone; its balance was checked when this was prepared.)
  if (n.noPaymaster && op.initCode === '0x') await c.call({ account: entryPoint06Address, to: op.sender, data: op.callData })
  const data = encodeFunctionData({ abi: entryPoint06Abi, functionName: 'handleOps', args: [[op], from.address] })
  const most = handleOpsGas(op)
  const [estimate, fees] = await Promise.all([c.estimateGas({ account: from, to: entryPoint06Address, data }), sendFees(n)])
  const w = createWalletClient({ account: from, chain: n.chain, transport: http(n.rpc, { timeout: 30_000 }) })
  // Monad charges the gas limit, not the gas used: keep the margin small. Its RPC once answered 11.6M for a 1.27M
  // operation (2026-12-25), and the relayer could not cover that limit, so the operation's own limits are the ceiling.
  if ((estimate * 115n) / 100n > most) ctx.log.warn({ network: n.id, estimate: estimate.toString(), most: most.toString() }, 'evm gas estimate above the operation limits: capped')
  const hash = await w.sendTransaction({ to: entryPoint06Address, data, gas: submitGas(estimate, most), ...fees })
  // Sent: a slow network is not a refusal. The transaction may still land, so the caller gets the hash back as pending.
  const receipt = await c.waitForTransactionReceipt({ hash, timeout: 90_000 }).catch(() => null)
  if (!receipt) return { hash, success: false, pending: true, explorer: `${n.explorer}/tx/${hash}` }
  return { hash, success: wentThrough(receipt), pending: false, explorer: `${n.explorer}/tx/${hash}` }
}
type Logs = { address: string; topics: readonly string[]; data: string }[]
/** `opHash`: which one, in a bundler's transaction, where there can be several people's. */
const opEvent = (receipt: { logs: Logs }, opHash?: string) =>
  receipt.logs.find((l) => l.address.toLowerCase() === entryPoint06Address.toLowerCase() && l.topics[0] === USER_OP_EVENT && (!opHash || l.topics[1]?.toLowerCase() === opHash.toLowerCase()))
/** Whether the operation in this transaction did what was asked: the transaction can succeed while the operation inside it fails. */
export function wentThrough(receipt: { status: string; logs: Logs }, opHash?: string) {
  const event = opEvent(receipt, opHash)
  return receipt.status === 'success' && !!event && BigInt(`0x${event.data.slice(2 + 64 * 1, 2 + 64 * 2)}`) === 1n
}
/** UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed) */
const USER_OP_EVENT = keccak256(toHex('UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)'))

/** The transaction that carried this operation, when it went through in the last few minutes; null when not found. For an answer that was lost. */
export async function landed(n: EvmNet, opHash: Hex) {
  const c = publicClient(n)
  try {
    // 90 blocks: Monad's public node refuses more than 100 at a time.
    const fromBlock = (await c.getBlockNumber()) - 90n
    const logs = await c.getLogs({ address: entryPoint06Address, event: entryPoint06Abi.find((x) => x.type === 'event' && x.name === 'UserOperationEvent') as never, args: { userOpHash: opHash } as never, fromBlock })
    const hit = logs[0] as unknown as { transactionHash: Hex; args: { success: boolean } } | undefined
    return hit?.args.success ? hit.transactionHash : null
  } catch {
    return null
  }
}

/** The paymaster's deposit on `n` (what it can still pay), in wei; null when not deployed there. */
export async function paymasterDeposit(n: EvmNet, paymaster: Address) {
  const c = publicClient(n)
  const code = await c.getCode({ address: paymaster })
  if (!code || code === '0x') return null
  return c.readContract({ address: paymaster, abi: PAYMASTER_ABI, functionName: 'getDeposit' })
}

