/**
 * Structured Stellar actions. The client never sends a transaction: it sends one of these,
 * the server builds the only invocation it maps to, simulates it, explains it and checks it
 * against the account's rules, and the passkey signs the exact authorization payload.
 */
import { Account, Address, MuxedAccount, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { z } from 'zod'
import { batchCalls, uncompressed } from './core'
import { tokenBySymbolOrContract, type StellarDeployment } from './net'

const DECIMALS = 7
const G = /^G[A-Z2-7]{55}$/
const C = /^C[A-Z2-7]{55}$/
const M = /^M[A-Z2-7]{68}$/
export const stellarAddress = z.string().refine((s) => (G.test(s) && StrKey.isValidEd25519PublicKey(s)) || (C.test(s) && StrKey.isValidContract(s)), 'must be a Stellar G or C address')
/**
 * A payment recipient: G, C, or M (a G account plus a 64-bit ID, CAP-67). Soroban transactions
 * cannot carry a memo, so exchanges and bridges that route deposits by a numeric memo are paid
 * at the muxed address instead; the token contract emits the ID with the transfer.
 */
export const recipientAddress = z.string().refine((s) => (M.test(s) && StrKey.isValidMed25519PublicKey(s)) || stellarAddress.safeParse(s).success, 'must be a Stellar G, M or C address')
/** The G account behind a muxed M address; other addresses unchanged. */
export const baseAccount = (a: string) => (a.startsWith('M') ? MuxedAccount.fromAddress(a, '0').baseAccount().accountId() : a)
/** The muxed M address for a G account and a numeric memo (a 64-bit ID). */
export function muxed(g: string, id: string) {
  if (!/^\d{1,20}$/.test(id) || BigInt(id) >= 2n ** 64n) throw new Error('memo is not a 64-bit ID')
  return new MuxedAccount(new Account(g, '0'), id).accountId()
}
const asset = z.string().refine((s) => s === 'XLM' || s === 'USDC' || C.test(s), 'must be XLM, USDC or a token contract')
/** Decimal amount with up to 7 places, as a string. */
export const amount = z.string().regex(/^\d{1,15}(\.\d{1,7})?$/, 'must be a decimal amount with up to 7 places').refine((s) => Number(s) > 0, 'must be more than 0')
const b64key = z.string().min(40).max(100)
/** `memo` is a label shown to the user and recorded; it is not sent on-chain (use an M address for that). */
const transfer = z.object({ type: z.literal('transfer'), asset, to: recipientAddress, amount, memo: z.string().max(28).optional() })

export const stellarAction = z.discriminatedUnion('type', [
  transfer,
  /** XLM ⇄ USDC through the Soroswap router. The account receives at least minOut, or nothing happens. */
  z
    .object({ type: z.literal('swap'), from: z.enum(['XLM', 'USDC']), to: z.enum(['XLM', 'USDC']), amount, minOut: amount, deadline: z.number().int().positive() })
    .refine((s) => s.from !== s.to, 'from and to must differ'),
  z.object({ type: z.literal('batch'), transfers: z.array(transfer.omit({ type: true })).min(1).max(10) }),
  z.object({ type: z.literal('set_limit'), asset, perTx: amount, daily: amount }),
  z.object({ type: z.literal('remove_limit'), asset }),
  z.object({ type: z.literal('set_allowlist'), on: z.boolean() }),
  z.object({ type: z.literal('allow'), address: stellarAddress, label: z.string().max(60).optional() }),
  z.object({ type: z.literal('disallow'), address: stellarAddress }),
  z.object({ type: z.literal('lock') }),
  z.object({ type: z.literal('unlock') }),
  z.object({ type: z.literal('add_passkey'), publicKey: b64key, credentialId: z.string().max(1024).optional(), label: z.string().min(1).max(60) }),
  z.object({ type: z.literal('remove_passkey'), publicKey: b64key }),
  z.object({
    type: z.literal('create_session'),
    sessionKey: z.string().regex(/^G[A-Z2-7]{55}$/),
    asset,
    limit: amount,
    expiresAt: z.number().int().positive(),
    recipient: stellarAddress.nullish(),
    label: z.string().max(60).optional(),
  }),
  z.object({ type: z.literal('revoke_session'), sessionKey: z.string().regex(/^G[A-Z2-7]{55}$/) }),
  z.object({ type: z.literal('set_recovery'), guardians: z.array(stellarAddress).max(7), threshold: z.number().int().min(0).max(7), timelockSecs: z.number().int().min(600).max(30 * 86_400) }),
  z.object({ type: z.literal('cancel_recovery') }),
  // As a guardian: approve moving a friend's wallet (`ward`) to the passkey they recover with.
  z.object({ type: z.literal('guardian_approve'), ward: stellarAddress, newKey: b64key }),
  z.object({ type: z.literal('approve'), asset, spender: stellarAddress, amount: z.string().regex(/^\d{1,40}(\.\d{1,7})?$/), expirationLedger: z.number().int().positive() }),
  z.object({ type: z.literal('upgrade'), wasmHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ type: z.literal('propose_upgrade'), wasmHash: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ type: z.literal('cancel_upgrade') }),
])
export type StellarAction = z.infer<typeof stellarAction>

export const toUnits = (s: string) => {
  const [w, f = ''] = s.split('.')
  return BigInt(w) * 10n ** BigInt(DECIMALS) + BigInt((f + '0000000').slice(0, DECIMALS))
}
export const fromUnits = (u: bigint | string) => {
  const n = BigInt(u)
  const neg = n < 0n
  const a = neg ? -n : n
  const w = a / 10n ** BigInt(DECIMALS)
  const f = (a % 10n ** BigInt(DECIMALS)).toString().padStart(DECIMALS, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${w}${f ? '.' + f : ''}`
}
export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const addr = (a: string) => new Address(a).toScVal()
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b))

export function tokenOf(n: StellarDeployment, a: string) {
  const t = tokenBySymbolOrContract(n, a)
  return t ? { contract: t.contract, symbol: t.symbol as string } : { contract: a, symbol: short(a) }
}

export interface Built {
  contract: string
  fn: string
  args: xdr.ScVal[]
}

/** A token transfer the server adds to an action: Klyro's fee or a network fee paid in USDC. */
export interface FeeTransfer {
  asset: string
  to: string
  amount: string
}

/**
 * The action with fee transfers in the same transaction: one `execute` batch runs the fees, then
 * the action. `swapFee` comes out of a swap's amount (the router gets the rest). Only actions that
 * call another contract can carry fees: the account refuses batched calls back into itself.
 */
export function buildWithFees(n: StellarDeployment, account: string, a: StellarAction, fees: FeeTransfer[], swapFee = 0n): Built {
  const action: StellarAction = a.type === 'swap' && swapFee > 0n ? { ...a, amount: fromUnits(toUnits(a.amount) - swapFee) } : a
  if (!fees.length) return build(n, account, action)
  if (action.type === 'batch') return build(n, account, { type: 'batch', transfers: [...action.transfers, ...fees] })
  const b = build(n, account, action)
  if (b.contract === account) throw new Error(`${a.type} cannot carry a fee`)
  const pay = fees.map((t) => ({ contract: tokenOf(n, t.asset).contract, func: 'transfer', args: [addr(account), addr(t.to), i128(toUnits(t.amount))] }))
  return { contract: account, fn: 'execute', args: [batchCalls([...pay, { contract: b.contract, func: b.fn, args: b.args }])] }
}

/** The one invocation an action maps to. */
export function build(n: StellarDeployment, account: string, a: StellarAction): Built {
  const self = (fn: string, args: xdr.ScVal[] = []) => ({ contract: account, fn, args })
  switch (a.type) {
    case 'transfer':
      return { contract: tokenOf(n, a.asset).contract, fn: 'transfer', args: [addr(account), addr(a.to), i128(toUnits(a.amount))] }
    case 'swap':
      // swap_exact_tokens_for_tokens(amount_in, amount_out_min, path, to, deadline)
      return {
        contract: n.swapRouter,
        fn: 'swap_exact_tokens_for_tokens',
        args: [i128(toUnits(a.amount)), i128(toUnits(a.minOut)), xdr.ScVal.scvVec([addr(tokenOf(n, a.from).contract), addr(tokenOf(n, a.to).contract)]), addr(account), nativeToScVal(BigInt(a.deadline), { type: 'u64' })],
      }
    case 'batch':
      return self('execute', [batchCalls(a.transfers.map((t) => ({ contract: tokenOf(n, t.asset).contract, func: 'transfer', args: [addr(account), addr(t.to), i128(toUnits(t.amount))] })))])
    case 'set_limit':
      return self('set_limit', [addr(tokenOf(n, a.asset).contract), i128(toUnits(a.perTx)), i128(toUnits(a.daily))])
    case 'remove_limit':
      return self('remove_limit', [addr(tokenOf(n, a.asset).contract)])
    case 'set_allowlist':
      return self('set_allowlist', [xdr.ScVal.scvBool(a.on)])
    case 'allow':
      return self('allow', [addr(a.address)])
    case 'disallow':
      return self('disallow', [addr(a.address)])
    case 'lock':
      return self('lock')
    case 'unlock':
      return self('unlock')
    case 'add_passkey':
      return self('add_passkey', [bytes(uncompressed(Buffer.from(a.publicKey, 'base64')))])
    case 'remove_passkey':
      return self('remove_passkey', [bytes(uncompressed(Buffer.from(a.publicKey, 'base64')))])
    case 'create_session':
      return self('create_session', [
        bytes(StrKey.decodeEd25519PublicKey(a.sessionKey)),
        addr(tokenOf(n, a.asset).contract),
        i128(toUnits(a.limit)),
        nativeToScVal(BigInt(a.expiresAt), { type: 'u64' }),
        a.recipient ? addr(a.recipient) : xdr.ScVal.scvVoid(),
      ])
    case 'revoke_session':
      return self('revoke_session', [bytes(StrKey.decodeEd25519PublicKey(a.sessionKey))])
    case 'set_recovery':
      return self('set_recovery', [xdr.ScVal.scvVec(a.guardians.map(addr)), xdr.ScVal.scvU32(a.threshold), nativeToScVal(BigInt(a.timelockSecs), { type: 'u64' })])
    case 'cancel_recovery':
      return self('cancel_recovery')
    case 'guardian_approve':
      return { contract: a.ward, fn: 'approve_recovery', args: [addr(account), bytes(uncompressed(Buffer.from(a.newKey, 'base64')))] }
    case 'approve':
      return { contract: tokenOf(n, a.asset).contract, fn: 'approve', args: [addr(account), addr(a.spender), i128(toUnits(a.amount)), xdr.ScVal.scvU32(a.expirationLedger)] }
    case 'upgrade':
      return self('upgrade', [bytes(Buffer.from(a.wasmHash, 'hex'))])
    case 'propose_upgrade':
      return self('propose_upgrade', [bytes(Buffer.from(a.wasmHash, 'hex'))])
    case 'cancel_upgrade':
      return self('cancel_upgrade', [])
  }
}

export interface Effect {
  asset: string
  /** Signed amount for this account, as a decimal string. */
  delta: string
  counterparty: string
}

/** Balance changes for the account, decoded from the action (not guessed). */
export function effects(n: StellarDeployment, a: StellarAction): Effect[] {
  if (a.type === 'transfer') return [{ asset: tokenOf(n, a.asset).symbol, delta: `-${a.amount}`, counterparty: a.to }]
  if (a.type === 'batch') return a.transfers.map((t) => ({ asset: tokenOf(n, t.asset).symbol, delta: `-${t.amount}`, counterparty: t.to }))
  if (a.type === 'swap')
    return [
      { asset: a.from, delta: `-${a.amount}`, counterparty: n.swapRouter },
      { asset: a.to, delta: `+${a.minOut}`, counterparty: n.swapRouter },
    ]
  return []
}

/** Plain-language summary of exactly what the signature allows. */
export function describe(n: StellarDeployment, a: StellarAction): { title: string; summary: string; kind: string } {
  const net = n.name === 'mainnet' ? 'Stellar' : 'Stellar testnet'
  switch (a.type) {
    case 'transfer':
      return { kind: 'transfer', title: `Send ${a.amount} ${tokenOf(n, a.asset).symbol}`, summary: `You're sending ${a.amount} ${tokenOf(n, a.asset).symbol} to ${short(a.to)} on ${net}. Klyro pays the network fee.` }
    case 'swap':
      return { kind: 'swap', title: `Swap ${a.amount} ${a.from} for ${a.to}`, summary: `You're swapping ${a.amount} ${a.from} for at least ${a.minOut} ${a.to} on ${net}. If the price moves past that before it runs, nothing is swapped.` }
    case 'batch': {
      const total: Record<string, bigint> = {}
      for (const t of a.transfers) total[tokenOf(n, t.asset).symbol] = (total[tokenOf(n, t.asset).symbol] ?? 0n) + toUnits(t.amount)
      const sum = Object.entries(total).map(([k, v]) => `${fromUnits(v)} ${k}`).join(' and ')
      return { kind: 'transfer', title: `Send ${a.transfers.length} payments`, summary: `One signature sends ${a.transfers.length} payments totalling ${sum} on ${net}. If any one is refused, none of them go through.` }
    }
    case 'set_limit':
      return { kind: 'policy', title: `Limit ${tokenOf(n, a.asset).symbol} spending`, summary: `Every ${tokenOf(n, a.asset).symbol} transfer from this account, by any key, will be held to ${a.perTx} per transfer and ${a.daily} per day. Approvals of ${tokenOf(n, a.asset).symbol} will be refused.` }
    case 'remove_limit':
      return { kind: 'policy', title: `Remove the ${tokenOf(n, a.asset).symbol} limit`, summary: `${tokenOf(n, a.asset).symbol} transfers will no longer have a per-transfer or daily cap.` }
    case 'set_allowlist':
      return a.on
        ? { kind: 'policy', title: 'Turn on the allowlist', summary: 'Transfers and approvals from this account will only be allowed to addresses on your allowlist, whoever signs.' }
        : { kind: 'policy', title: 'Turn off the allowlist', summary: 'Transfers will be allowed to any address again.' }
    case 'allow':
      return { kind: 'policy', title: 'Add to the allowlist', summary: `${a.label ? `${a.label} (${short(a.address)})` : short(a.address)} will be allowed to receive transfers and approvals.` }
    case 'disallow':
      return { kind: 'policy', title: 'Remove from the allowlist', summary: `${short(a.address)} will no longer be allowed to receive from this account while the allowlist is on.` }
    case 'lock':
      return { kind: 'lock', title: 'Emergency lock', summary: 'Every outgoing transfer, approval and app session will be refused until you unlock with your fingerprint or face.' }
    case 'unlock':
      return { kind: 'lock', title: 'Unlock the account', summary: 'Transfers and app sessions will work again, within your limits.' }
    case 'add_passkey':
      return { kind: 'device', title: `Add device "${a.label}"`, summary: 'This fingerprint or face sign-in will be able to do everything your current passkey can, including adding and removing devices.' }
    case 'remove_passkey':
      return { kind: 'device', title: 'Remove a device', summary: 'That passkey will no longer be able to sign for this account. Your last passkey can never be removed.' }
    case 'create_session':
      return {
        kind: 'session',
        title: `Allow ${a.label ?? 'an app'} to spend`,
        summary: `${a.label ?? 'The app'} will be able to send up to ${a.limit} ${tokenOf(n, a.asset).symbol}${a.recipient ? ` only to ${short(a.recipient)}` : ' to anyone'} until ${new Date(a.expiresAt * 1000).toUTCString()}, without asking you again. It can never change your settings.`,
      }
    case 'revoke_session':
      return { kind: 'session', title: 'Revoke an app session', summary: `The session key ${short(a.sessionKey)} will stop working immediately.` }
    case 'set_recovery':
      return {
        kind: 'recovery',
        title: 'Set recovery guardians',
        summary: a.guardians.length
          ? `${a.threshold} of ${a.guardians.length} guardians will be able to move this account to a new sign-in device after a ${Math.round(a.timelockSecs / 3600)} hour wait, which you can cancel. Guardians can also lock the account in an emergency.`
          : 'Recovery will be turned off.',
      }
    case 'cancel_recovery':
      return { kind: 'recovery', title: 'Cancel recovery', summary: 'The pending recovery request will be discarded. Your sign-in devices stay as they are.' }
    case 'guardian_approve':
      return { kind: 'recovery', title: 'Approve a recovery', summary: `As a guardian, you approve moving the wallet ${short(a.ward)} to a new sign-in device. Only approve if its owner asked you directly: whoever holds that passkey gets the wallet once enough guardians approve and the wait is over.` }
    case 'approve':
      return { kind: 'approval', title: `Approve ${short(a.spender)}`, summary: `${short(a.spender)} will be able to take up to ${a.amount} ${tokenOf(n, a.asset).symbol} from this account until ledger ${a.expirationLedger}, without asking you again.` }
    case 'upgrade':
      return { kind: 'upgrade', title: 'Install the announced upgrade', summary: `The account's code will be replaced by WASM ${a.wasmHash.slice(0, 12)}…, which you announced at least a day ago. Only install code published by Klyro. Keys, settings and funds stay.` }
    case 'propose_upgrade':
      return { kind: 'upgrade', title: 'Announce an account upgrade', summary: `Announces replacing the account's code with WASM ${a.wasmHash.slice(0, 12)}…. Nothing changes yet: it can be installed after 24 hours, and you or a guardian can cancel it until then.` }
    case 'cancel_upgrade':
      return { kind: 'upgrade', title: 'Cancel the announced upgrade', summary: 'The announced upgrade will not be installed.' }
  }
}

/** Recipients and spenders an action sends value or rights to. */
export function counterparties(a: StellarAction): string[] {
  if (a.type === 'transfer') return [a.to]
  if (a.type === 'batch') return a.transfers.map((t) => t.to)
  if (a.type === 'approve') return [a.spender]
  return []
}
