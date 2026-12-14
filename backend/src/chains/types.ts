/**
 * The chain adapter contract (docs/MULTICHAIN_PLAN.md §3). An adapter states, per chain and network, what
 * Klyro can do there and where each rule is enforced, and gives the chain-specific pieces that need no
 * transaction flow: deriving an address, checking deployment, reading balances. Preparing and submitting
 * transactions stays in each chain's existing service for now; adapters wrap, they do not rewrite.
 */

export type Capability =
  | 'derive'
  | 'deploy'
  | 'send'
  | 'simulate'
  | 'sponsor'
  | 'tokens'
  | 'multi_device'
  | 'recovery'
  | 'limits'
  | 'allowlist'
  | 'lock'
  | 'sessions'
  | 'batch'
  | 'joint_sign'

/** Where a rule holds: in the account on-chain, only in Klyro's relayer (bypassed by signing elsewhere), or nowhere. */
export type Enforced = 'onchain' | 'relayer' | 'none'
/** How far it was tested: on the live network, a public test network, a local chain, or not at all. */
export type Verified = 'live' | 'testnet' | 'local' | 'unverified'
export type Controller = 'native_passkey' | 'programmable_passkey' | 'passkey_assisted' | 'watch_only'

export interface Profile {
  chain: string
  network: string
  name: string
  controller: Controller
  capabilities: Partial<Record<Capability, Enforced>>
  verified: Partial<Record<Capability, Verified>>
  /** Post-quantum signing (§16): none on every chain today. */
  pqSigning: 'none' | 'hybrid' | 'native'
}

export interface ChainAdapter {
  chain: string
  network: string
  profile: Profile
  /** The account address of a passkey, computed offline. Absent where Klyro cannot derive one. */
  derive?(publicKey: Uint8Array, rpId: string): string
  /** Whether the account exists on-chain. Throws on a network error; never reads an error as "no". */
  deployed?(address: string): Promise<boolean>
  balances?(address: string): Promise<Record<string, string>>
  /** The passkeys the account trusts on-chain (65-byte uncompressed), or null when it is not deployed. */
  keys?(address: string): Promise<Buffer[] | null>
}
