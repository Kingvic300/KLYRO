/**
 * Circle CCTP V2 between Stellar and Base, for naira payments settled on Base by Paycrest.
 *
 *   Base → Stellar: the settlement wallet burns with depositForBurnWithHook. mintRecipient and
 *     destinationCaller are both Circle's CctpForwarder on Stellar, and the hook names the Klyro
 *     account to credit. Once Circle attests, the paymaster calls mint_and_forward, which mints
 *     and forwards to that account in one atomic invocation. (A G, C or M address as
 *     mintRecipient would strand the funds for good: Circle's docs say so.)
 *   Stellar → Base: the paymaster approves the TokenMessengerMinter and calls deposit_for_burn
 *     to the settlement wallet; once attested, the settlement wallet calls receiveMessage.
 *
 * Amounts: CCTP messages carry 6-decimal units. Stellar USDC has 7: a Stellar burn takes only
 * whole 6-decimal units, and a Stellar mint multiplies by 10.
 *
 * Sources: https://developers.circle.com/cctp/references/stellar,
 * https://developers.circle.com/cctp/references/technical-guide,
 * https://developers.circle.com/api-reference/cctp/all/get-messages-v2
 */
import { Address, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { bytesToHex, hexToBytes, pad, type Hex } from 'viem'
import type { Ctx } from '../../configuration/context'
import type { BaseWallet } from '../../gateway/base'
import { type OnSigned, paymasterInvoke, read, server } from '../stellar/core'
import type { StellarDeployment } from '../stellar/net'

export const DOMAIN = { monad: 15, ethereum: 0, avalanche: 1, optimism: 2, arbitrum: 3, base: 6, polygon: 7, unichain: 10, linea: 11, sonic: 13, injective: 29, stellar: 27 } as const
/** minFinalityThreshold: 2000 = standard (no fee), 1000 = fast. */
export const STANDARD = 2000

export const STELLAR_CCTP = {
  mainnet: {
    tokenMessengerMinter: 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
    messageTransmitter: 'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV',
    forwarder: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
  },
  testnet: {
    tokenMessengerMinter: 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
    messageTransmitter: 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
    forwarder: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  },
} as const

const IRIS = { mainnet: 'https://iris-api.circle.com', testnet: 'https://iris-api-sandbox.circle.com' } as const

/** Stellar USDC (7 decimals) → CCTP units (6), dropping the 7th digit. */
export const toCctp = (stellarUnits: bigint) => stellarUnits / 10n
/** CCTP units (6 decimals) → Stellar USDC units (7). */
export const toStellar = (cctpUnits: bigint) => cctpUnits * 10n

/** An EVM address as a CCTP bytes32. */
export const evmBytes32 = (address: Hex) => pad(address.toLowerCase() as Hex, { size: 32 })
/** A Stellar contract (C…) as a CCTP bytes32. */
export const contractBytes32 = (contract: string) => bytesToHex(StrKey.decodeContract(contract))

/**
 * Hook data for CctpForwarder: 24 zero bytes, uint32 version 0, uint32 length, then the
 * recipient's strkey in UTF-8.
 */
export function forwarderHook(recipient: string): Hex {
  if (!StrKey.isValidEd25519PublicKey(recipient) && !StrKey.isValidContract(recipient) && !StrKey.isValidMed25519PublicKey(recipient)) throw new Error(`not a Stellar address: ${recipient}`)
  const addr = new TextEncoder().encode(recipient)
  const out = new Uint8Array(32 + addr.length)
  const view = new DataView(out.buffer)
  view.setUint32(24, 0)
  view.setUint32(28, addr.length)
  out.set(addr, 32)
  return bytesToHex(out)
}

export interface ParsedMessage {
  sourceDomain: number
  destinationDomain: number
  nonce: Hex
  destinationCaller: Hex
  mintRecipient: Hex
  /** 6-decimal units burned. */
  amount: bigint
  feeExecuted: bigint
  hookData: Hex
}

/** Reads a CCTP V2 burn message (header + BurnMessageV2 body). */
export function parseMessage(message: Hex): ParsedMessage {
  const b = hexToBytes(message)
  if (b.length < 148 + 228) throw new Error('CCTP message too short')
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const slice = (o: number, n: number) => bytesToHex(b.slice(o, o + n))
  const u256 = (o: number) => BigInt(slice(o, 32))
  const body = 148
  return {
    sourceDomain: v.getUint32(4),
    destinationDomain: v.getUint32(8),
    nonce: slice(12, 32),
    destinationCaller: slice(108, 32),
    mintRecipient: slice(body + 36, 32),
    amount: u256(body + 68),
    feeExecuted: u256(body + 164),
    hookData: bytesToHex(b.slice(body + 228)),
  }
}

export interface Attested {
  message: Hex
  attestation: Hex
  parsed: ParsedMessage
}

/** Circle's attested message for a burn transaction, or null while it is pending. */
export async function attestation(ctx: Ctx, net: 'mainnet' | 'testnet', sourceDomain: number, txHash: string): Promise<Attested | null> {
  const r = await ctx.fetch(`${IRIS[net]}/v2/messages/${sourceDomain}?transactionHash=${encodeURIComponent(txHash)}`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
  if (!r || r.status === 404) return null
  if (!r.ok) throw new Error(`Circle attestation API answered HTTP ${r.status}`)
  const j = (await r.json().catch(() => null)) as { messages?: { message?: string; attestation?: string; status?: string }[] } | null
  const m = j?.messages?.[0]
  if (!m || m.status !== 'complete' || !m.message || m.message === '0x' || !m.attestation || m.attestation === 'PENDING') return null
  return { message: m.message as Hex, attestation: m.attestation as Hex, parsed: parseMessage(m.message as Hex) }
}

const bytes = (h: Hex) => xdr.ScVal.scvBytes(Buffer.from(hexToBytes(h)))

/**
 * The paymaster burns `stellarUnits` of its USDC (7 decimals; whole 6-decimal units only) for
 * minting on Base to `baseRecipient`. Standard finality: no CCTP fee.
 *
 * One at a time: the approval is a single figure, so two burns side by side would spend each other's.
 */
export function burnFromStellar(n: StellarDeployment, stellarUnits: bigint, baseRecipient: Hex, domain: number = DOMAIN.base, onSigned?: OnSigned) {
  const mine = burning.then(() => burnOnce(n, stellarUnits, baseRecipient, domain, onSigned))
  burning = mine.catch(() => {})
  return mine
}
let burning: Promise<unknown> = Promise.resolve()

const BURN_TRIES = 5
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Approves, then burns. The node answering the dry run can be a ledger behind the approval and refuse a burn that is fine
 * (28 Dec 2026: a purchase of INJ came back as USDC for that), so a refused dry run is tried again. Only that: nothing was signed then.
 */
async function burnOnce(n: StellarDeployment, stellarUnits: bigint, baseRecipient: Hex, domain: number, onSigned?: OnSigned) {
  if (stellarUnits % 10n !== 0n) throw new Error('a Stellar burn must be whole 6-decimal units')
  const c = STELLAR_CCTP[n.name]
  const me = new Address(n.paymaster.publicKey()).toScVal()
  const minter = new Address(c.tokenMessengerMinter).toScVal()
  const allowed = async () => BigInt(await read(n, n.usdcSac, 'allowance', [me, minter]).catch(() => 0n))
  for (let i = 1; ; i++) {
    if ((await allowed()) < stellarUnits) {
      const { sequence } = await server(n).getLatestLedger()
      await paymasterInvoke(n, n.usdcSac, 'approve', [me, minter, nativeToScVal(stellarUnits, { type: 'i128' }), nativeToScVal(sequence + 1000, { type: 'u32' })])
      for (let w = 0; w < 10 && (await allowed()) < stellarUnits; w++) await nap(1_000)
    }
    try {
      return await paymasterInvoke(n, c.tokenMessengerMinter, 'deposit_for_burn', [
        me,
        nativeToScVal(stellarUnits, { type: 'i128' }),
        nativeToScVal(domain, { type: 'u32' }),
        bytes(evmBytes32(baseRecipient)),
        new Address(n.usdcSac).toScVal(),
        bytes(`0x${'00'.repeat(32)}`),
        nativeToScVal(0n, { type: 'i128' }),
        nativeToScVal(STANDARD, { type: 'u32' }),
      ], onSigned)
    } catch (e) {
      if (i >= BURN_TRIES || !/simulation failed/i.test((e as Error).message ?? '')) throw e
      await nap(2_000)
    }
  }
}

/** The paymaster completes a Base → Stellar transfer: Circle's forwarder mints and pays the hook's recipient. */
export function mintAndForward(n: StellarDeployment, a: Pick<Attested, 'message' | 'attestation'>, onSigned?: OnSigned) {
  return paymasterInvoke(n, STELLAR_CCTP[n.name].forwarder, 'mint_and_forward', [bytes(a.message), bytes(a.attestation)], onSigned)
}

/** Arguments for the settlement wallet's burn from Base to a Klyro account on Stellar. */
export function burnToStellarArgs(n: StellarDeployment, cctpUnits: bigint, recipient: string) {
  const fwd = contractBytes32(STELLAR_CCTP[n.name].forwarder)
  return { units: cctpUnits, domain: DOMAIN.stellar, mintRecipient: fwd, destinationCaller: fwd, maxFee: 0n, minFinality: STANDARD, hookData: forwarderHook(recipient) }
}

/**
 * The settlement wallet sends `cctpUnits` (6 decimals) from Base to `recipient` on Stellar.
 * Returns the Base burn hash; finish with completeToStellar once Circle attests.
 */
export async function sendToStellar(w: BaseWallet, n: StellarDeployment, cctpUnits: bigint, recipient: string) {
  if (cctpUnits <= 0n) throw new Error('nothing to send')
  return w.burn(burnToStellarArgs(n, cctpUnits, recipient))
}

/** Mints a Base → Stellar transfer on Stellar. Null while Circle has not attested yet. */
export async function completeToStellar(ctx: Ctx, n: StellarDeployment, baseBurnTx: string) {
  const a = await attestation(ctx, n.name, DOMAIN.base, baseBurnTx)
  if (!a) return null
  if (a.parsed.destinationDomain !== DOMAIN.stellar || a.parsed.mintRecipient !== contractBytes32(STELLAR_CCTP[n.name].forwarder)) throw new Error(`attested message for ${baseBurnTx} is not a transfer to Klyro on Stellar`)
  const sent = await mintAndForward(n, a)
  return { hash: sent.hash, stellarUnits: toStellar(a.parsed.amount - a.parsed.feeExecuted) }
}

/**
 * Receives a Stellar → Base transfer into the settlement wallet. Null while Circle has not
 * attested yet. `cctpUnits` is what arrived (6 decimals).
 */
export async function completeToBase(ctx: Ctx, w: BaseWallet, n: StellarDeployment, stellarBurnTx: string) {
  const a = await attestation(ctx, n.name, DOMAIN.stellar, stellarBurnTx)
  if (!a) return null
  if (a.parsed.destinationDomain !== DOMAIN.base || a.parsed.mintRecipient !== evmBytes32(w.address)) throw new Error(`attested message for ${stellarBurnTx} does not pay Klyro's Base wallet`)
  const cctpUnits = a.parsed.amount - a.parsed.feeExecuted
  // Someone may already have relayed it (receiveMessage is open to anyone when destinationCaller is zero).
  if (await w.nonceUsed(a.parsed.nonce)) return { hash: 'relayed', cctpUnits }
  return { hash: await w.receive(a.message, a.attestation), cctpUnits }
}

/**
 * Mints a burn a person made from their own EVM wallet. The attested message must be exactly what the app recorded: to Stellar,
 * minted and forwarded by Circle's forwarder, for this amount and this Stellar account. Null while Circle has not attested yet.
 */
export async function completeEvmBurn(ctx: Ctx, n: StellarDeployment, sourceDomain: number, burnTx: string, expect: { cctpUnits: bigint; recipient: string; maxFee?: bigint }) {
  const a = await attestation(ctx, n.name, sourceDomain, burnTx)
  if (!a) return null
  const fwd = contractBytes32(STELLAR_CCTP[n.name].forwarder)
  const p = a.parsed
  if (p.sourceDomain !== sourceDomain || p.destinationDomain !== DOMAIN.stellar || p.mintRecipient !== fwd || p.destinationCaller !== fwd) throw new Error(`attested message for ${burnTx} is not a transfer through Circle's Stellar forwarder`)
  if (p.amount !== expect.cctpUnits || p.feeExecuted > (expect.maxFee ?? 0n)) throw new Error(`attested message for ${burnTx} has a different amount than the burn recorded`)
  if (p.hookData.toLowerCase() !== forwarderHook(expect.recipient).toLowerCase()) throw new Error(`attested message for ${burnTx} credits a different Stellar account`)
  const sent = await mintAndForward(n, a)
  return { hash: sent.hash, stellarUnits: toStellar(p.amount - p.feeExecuted) }
}
