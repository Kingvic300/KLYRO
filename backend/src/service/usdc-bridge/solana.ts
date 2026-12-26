/**
 * The Solana side of a USDC transfer: Circle's CCTP V2 burn, and the mint for one Circle did not deliver. Builds instructions only.
 *
 * Adapted from Xebra (https://github.com/xebra-org/xebra, commit 1c480fd, packages/cctp-solana), Apache-2.0: see
 * sdk/LICENSE-APACHE-xebra. Its account lists were checked against mainnet transactions. Changed by Klyro: one file, no Xebra fee
 * or memo, the plain burn for destinations that take no hook, and reads through Klyro's own RPC helper.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, type AccountMeta } from '@solana/web3.js'
import { hexToBytes, type Hex } from 'viem'

export const TRANSMITTER = new PublicKey('CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC')
export const MESSENGER = new PublicKey('CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe')
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
/** Anchor's names for the calls: the first 8 bytes of sha256("global:<name>"). */
export const CALL = { depositForBurn: 'd73c3d2e723780b0', depositForBurnWithHook: '6ff53e83cc6cdf9b', receiveMessage: '26907fe11fe1ee19' }

const pda = (program: PublicKey, ...seeds: (string | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds.map((s) => Buffer.from(s as string)), program)[0]
export const usdcAccount = (owner: PublicKey) => pda(ATA, owner.toBytes(), TOKEN.toBytes(), MINT.toBytes())
const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false })
const rw = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true })
const u32 = (v: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(v)
  return b
}
const u64 = (v: bigint) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(v)
  return b
}
const sized = (h: Hex) => {
  const b = Buffer.from(hexToBytes(h))
  return [u32(b.length), b]
}

/** The burn, already signed by the one-time account its message is written to. The owner's signature is the only one missing. */
export function solanaBurn(p: { owner: PublicKey; blockhash: string; lastValidBlockHeight: number; amount: bigint; domain: number; mintRecipient: Hex; destinationCaller: Hex; maxFee: bigint; finality: number; hookData: Hex }): Transaction {
  const event = Keypair.generate()
  const hook = p.hookData !== '0x'
  const data = Buffer.concat([Buffer.from(hook ? CALL.depositForBurnWithHook : CALL.depositForBurn, 'hex'), u64(p.amount), u32(p.domain), hexToBytes(p.mintRecipient), hexToBytes(p.destinationCaller), u64(p.maxFee), u32(p.finality), ...(hook ? sized(p.hookData) : [])])
  const keys = [
    { pubkey: p.owner, isSigner: true, isWritable: false },
    { pubkey: p.owner, isSigner: true, isWritable: true },
    ro(pda(MESSENGER, 'sender_authority')),
    rw(usdcAccount(p.owner)),
    ro(pda(MESSENGER, 'denylist_account', p.owner.toBytes())),
    rw(pda(TRANSMITTER, 'message_transmitter')),
    ro(pda(MESSENGER, 'token_messenger')),
    ro(pda(MESSENGER, 'remote_token_messenger', String(p.domain))),
    ro(pda(MESSENGER, 'token_minter')),
    rw(pda(MESSENGER, 'local_token', MINT.toBytes())),
    rw(MINT),
    { pubkey: event.publicKey, isSigner: true, isWritable: true },
    ro(TRANSMITTER),
    ro(MESSENGER),
    ro(TOKEN),
    ro(SystemProgram.programId),
    ro(pda(MESSENGER, '__event_authority')),
    ro(MESSENGER),
  ]
  // Mainnet burns use about 45,000 units.
  const tx = new Transaction({ feePayer: p.owner, blockhash: p.blockhash, lastValidBlockHeight: p.lastValidBlockHeight }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 80_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }), new TransactionInstruction({ programId: MESSENGER, keys, data }))
  tx.partialSign(event)
  return tx
}

/** Where the TokenMessenger account keeps Circle's fee recipient. */
const FEE_RECIPIENT = 109
export const messengerAccount = () => pda(MESSENGER, 'token_messenger')

/** The mint for a transfer Circle signed. `messenger` is the TokenMessenger account's data. It pays only the message's recipient. */
export function solanaMint(p: { payer: PublicKey; blockhash: string; lastValidBlockHeight: number; message: Hex; attestation: Hex; messenger: Uint8Array }): Transaction {
  const m = hexToBytes(p.message)
  const domain = String(new DataView(m.buffer, m.byteOffset).getUint32(4))
  const feeRecipient = new PublicKey(p.messenger.slice(FEE_RECIPIENT, FEE_RECIPIENT + 32))
  const keys = [
    { pubkey: p.payer, isSigner: true, isWritable: true },
    { pubkey: p.payer, isSigner: true, isWritable: false },
    ro(pda(TRANSMITTER, 'message_transmitter_authority', MESSENGER.toBytes())),
    ro(pda(TRANSMITTER, 'message_transmitter')),
    rw(pda(TRANSMITTER, 'used_nonce', m.slice(12, 44))),
    ro(MESSENGER),
    ro(SystemProgram.programId),
    ro(pda(TRANSMITTER, '__event_authority')),
    ro(TRANSMITTER),
    ro(messengerAccount()),
    ro(pda(MESSENGER, 'remote_token_messenger', domain)),
    ro(pda(MESSENGER, 'token_minter')),
    rw(pda(MESSENGER, 'local_token', MINT.toBytes())),
    ro(pda(MESSENGER, 'token_pair', domain, m.slice(152, 184))),
    rw(usdcAccount(feeRecipient)),
    rw(new PublicKey(m.slice(184, 216))),
    rw(pda(MESSENGER, 'custody', MINT.toBytes())),
    ro(TOKEN),
    ro(pda(MESSENGER, '__event_authority')),
    ro(MESSENGER),
  ]
  // No compute-budget instruction: this is within 10 bytes of the largest transaction Solana takes.
  return new Transaction({ feePayer: p.payer, blockhash: p.blockhash, lastValidBlockHeight: p.lastValidBlockHeight }).add(new TransactionInstruction({ programId: TRANSMITTER, keys, data: Buffer.concat([Buffer.from(CALL.receiveMessage, 'hex'), ...sized(p.message), ...sized(p.attestation)]) }))
}
