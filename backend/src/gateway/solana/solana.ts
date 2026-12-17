/** One Solana network: RPC connection, reading the Klyro smart account, and timeouts. Used by the original Solana routes. */
import { Connection, PublicKey, TransactionInstruction } from '@solana/web3.js'
import { decodeSmartAccount, type Ix, type OnchainAccount } from '@klyro/sdk/protocol'
import type { NetworkConfig } from '../../configuration/config'
import { AwsKmsSigner, awsKms, LocalDevSigner, type KmsLike, type ServiceSigner } from './signer'

export interface Chain {
  net: NetworkConfig
  conn: Connection
  paymaster: ServiceSigner | null
}

/** Builds a network client. With aws-kms, a key that cannot be opened stops startup (fail closed). */
export async function createChain(net: NetworkConfig, signerMode: 'local' | 'aws-kms' | 'none', kms?: KmsLike): Promise<Chain> {
  const conn = new Connection(net.rpcUrl, { commitment: 'confirmed', disableRetryOnRateLimit: true })
  let paymaster: ServiceSigner | null = null
  if (signerMode === 'local' && net.paymasterKeypair && net.name !== 'mainnet') paymaster = new LocalDevSigner(net.paymasterKeypair)
  if (signerMode === 'aws-kms') paymaster = await AwsKmsSigner.open(kms ?? awsKms(), net.paymasterKmsKeyId!)
  return { net, conn, paymaster }
}

export const toIx = (ix: Ix) =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
    data: Buffer.from(ix.data),
  })

/** Reads and decodes a smart account. null if it does not exist or is not owned by the program. */
export async function readSmartAccount(chain: Chain, address: string): Promise<OnchainAccount | null> {
  const info = await chain.conn.getAccountInfo(new PublicKey(address), 'confirmed')
  if (!info || !info.owner.equals(new PublicKey(chain.net.programId))) return null
  try {
    return decodeSmartAccount(new Uint8Array(info.data))
  } catch {
    return null
  }
}

/** Runs `fn` with a timeout. A timeout means "unknown", never "failed". */
export async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout
  return Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new TimeoutError(what)), ms)))]).finally(() => clearTimeout(t))
}
export class TimeoutError extends Error {
  constructor(what: string) {
    super(`${what} timed out`)
    this.name = 'TimeoutError'
  }
}
