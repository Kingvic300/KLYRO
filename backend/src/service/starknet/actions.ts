/**
 * Structured Starknet actions: the same action types as on Stellar (service/stellar/actions.ts),
 * so the app sends one shape for both. The server builds the only calls an action maps to, dry-runs
 * and explains them, and the passkey signs the exact calls (KlyroAccount::signing_hash).
 */
import { z } from 'zod'
import { isStarknetAddress, normalize, point, selector, u256, type SnCall } from '../../gateway/starknet'
import { tokenOf, type StarknetDeployment } from './net'

export const starknetAddress = z
  .string()
  .trim()
  .refine(isStarknetAddress, 'must be a Starknet address (0x…)')
  .transform((s) => normalize(s))
const asset = z.string().refine((s) => ['STRK', 'ETH', 'USDC'].includes(s.toUpperCase()) || isStarknetAddress(s), 'must be STRK, ETH, USDC or a token contract')
/** Decimal amount, up to 18 places (each token's own decimals are checked when building). */
export const amount = z.string().regex(/^\d{1,30}(\.\d{1,18})?$/, 'must be a decimal amount').refine((s) => /[1-9]/.test(s), 'must be more than 0')
const b64key = z.string().min(40).max(100)
const starkKey = z.string().regex(/^0x[0-9a-fA-F]{1,64}$/, 'must be a Stark public key')
const transfer = z.object({ type: z.literal('transfer'), asset, to: starknetAddress, amount, memo: z.string().max(28).optional() })

export const starknetAction = z.discriminatedUnion('type', [
  transfer,
  z.object({ type: z.literal('batch'), transfers: z.array(transfer.omit({ type: true })).min(1).max(10) }),
  z.object({ type: z.literal('set_limit'), asset, perTx: amount, daily: amount }),
  z.object({ type: z.literal('remove_limit'), asset }),
  z.object({ type: z.literal('set_allowlist'), on: z.boolean() }),
  z.object({ type: z.literal('allow'), address: starknetAddress, label: z.string().max(60).optional() }),
  z.object({ type: z.literal('disallow'), address: starknetAddress }),
  z.object({ type: z.literal('lock') }),
  z.object({ type: z.literal('unlock') }),
  z.object({ type: z.literal('add_passkey'), publicKey: b64key, credentialId: z.string().max(1024).optional(), label: z.string().min(1).max(60) }),
  z.object({ type: z.literal('remove_passkey'), publicKey: b64key }),
  z.object({ type: z.literal('create_session'), sessionKey: starkKey, asset, limit: amount, expiresAt: z.number().int().positive(), recipient: starknetAddress.nullish(), label: z.string().max(60).optional() }),
  z.object({ type: z.literal('revoke_session'), sessionKey: starkKey }),
  z.object({ type: z.literal('set_recovery'), guardians: z.array(starknetAddress).max(7), threshold: z.number().int().min(0).max(7), timelockSecs: z.number().int().min(600).max(30 * 86_400) }),
  z.object({ type: z.literal('cancel_recovery') }),
  // As a guardian: approve moving a friend's account (`ward`, their Starknet account) to a new passkey.
  z.object({ type: z.literal('guardian_approve'), ward: starknetAddress, newKey: b64key }),
  z.object({ type: z.literal('approve'), asset, spender: starknetAddress, amount: z.string().regex(/^\d{1,40}(\.\d{1,18})?$/) }),
  // Through AVNU: `quoteId` from GET /v1/starknet/swap/quote. The server fetches and checks the route's calls.
  z.object({ type: z.literal('swap'), from: asset, to: asset, amount, minOut: amount, quoteId: z.string().min(1).max(200) }),
  z.object({ type: z.literal('upgrade'), classHash: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/) }),
])
export type StarknetAction = z.infer<typeof starknetAction>

/** Settings changes: calls into the account itself. They ride alone and can't carry a fee. */
export const SETTINGS = ['set_limit', 'remove_limit', 'set_allowlist', 'allow', 'disallow', 'lock', 'unlock', 'add_passkey', 'remove_passkey', 'create_session', 'revoke_session', 'set_recovery', 'cancel_recovery', 'guardian_approve', 'upgrade'] as const
export const isSettings = (a: StarknetAction) => (SETTINGS as readonly string[]).includes(a.type)

export function toUnits(s: string, decimals: number) {
  const [w, f = ''] = s.split('.')
  if (f.length > decimals) throw new Error(`at most ${decimals} decimal places`)
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}
export function fromUnits(u: bigint | string, decimals: number) {
  const n = BigInt(u)
  const neg = n < 0n
  const a = neg ? -n : n
  const w = a / 10n ** BigInt(decimals)
  const f = (a % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${w}${f ? '.' + f : ''}`
}
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** An amount in a token's base units; too many decimal places for the token is the caller's error. */
export const unitsOf = (n: StarknetDeployment, assetName: string, amt: string) => toUnits(amt, tokenOf(n, assetName).decimals)

const keyCd = (b64: string) => {
  const p = point(Buffer.from(b64, 'base64'))
  return [...u256(p.x), ...u256(p.y)]
}

/** A token transfer the server adds to an action: a network fee paid in USDC. */
export interface FeeTransfer {
  asset: string
  to: string
  amount: string
}

/** The calls an action maps to, with fee transfers first (payments only: settings ride alone). */
/** `route`: a swap's checked calls (gateway/avnu.ts), with Klyro's swap fee first. */
export function build(n: StarknetDeployment, account: string, a: StarknetAction, fees: FeeTransfer[] = [], route: SnCall[] = []): SnCall[] {
  const self = (fn: string, calldata: string[] = []): SnCall[] => [{ to: account, selector: selector(fn), calldata }]
  const pay = (t: { asset: string; to: string; amount: string }): SnCall => ({ to: tokenOf(n, t.asset).contract, selector: selector('transfer'), calldata: [normalize(t.to), ...u256(unitsOf(n, t.asset, t.amount))] })
  if (fees.length && isSettings(a)) throw new Error(`${a.type} cannot carry a fee`)
  const feeCalls = fees.map(pay)
  switch (a.type) {
    case 'transfer':
      return [...feeCalls, pay(a)]
    case 'swap':
      if (!route.length) throw new Error('a swap needs its route')
      return [...feeCalls, ...route]
    case 'batch':
      return [...feeCalls, ...a.transfers.map(pay)]
    case 'approve':
      return [...feeCalls, { to: tokenOf(n, a.asset).contract, selector: selector('approve'), calldata: [a.spender, ...u256(unitsOf(n, a.asset, a.amount))] }]
    case 'set_limit':
      return self('set_limit', [tokenOf(n, a.asset).contract, ...u256(unitsOf(n, a.asset, a.perTx)), ...u256(unitsOf(n, a.asset, a.daily))])
    case 'remove_limit':
      return self('remove_limit', [tokenOf(n, a.asset).contract])
    case 'set_allowlist':
      return self('set_allowlist', [a.on ? '1' : '0'])
    case 'allow':
      return self('allow', [a.address])
    case 'disallow':
      return self('disallow', [a.address])
    case 'lock':
      return self('lock')
    case 'unlock':
      return self('unlock')
    case 'add_passkey':
      return self('add_passkey', keyCd(a.publicKey))
    case 'remove_passkey':
      return self('remove_passkey', keyCd(a.publicKey))
    case 'create_session':
      return self('create_session', [normalize(a.sessionKey), tokenOf(n, a.asset).contract, ...u256(unitsOf(n, a.asset, a.limit)), String(a.expiresAt), a.recipient ?? '0x0'])
    case 'revoke_session':
      return self('revoke_session', [normalize(a.sessionKey)])
    case 'set_recovery':
      return self('set_recovery', [String(a.guardians.length), ...a.guardians, String(a.threshold), String(a.timelockSecs)])
    case 'cancel_recovery':
      return self('cancel_recovery')
    case 'guardian_approve':
      return [{ to: normalize(a.ward), selector: selector('approve_recovery'), calldata: keyCd(a.newKey) }]
    case 'upgrade':
      return self('upgrade', [normalize(a.classHash)])
  }
}

export interface Effect {
  asset: string
  /** Signed amount for this account, as a decimal string. */
  delta: string
  counterparty: string
}

/** Balance changes for the account, decoded from the action. */
export function effects(n: StarknetDeployment, a: StarknetAction): Effect[] {
  if (a.type === 'transfer') return [{ asset: tokenOf(n, a.asset).symbol, delta: `-${a.amount}`, counterparty: a.to }]
  if (a.type === 'batch') return a.transfers.map((t) => ({ asset: tokenOf(n, t.asset).symbol, delta: `-${t.amount}`, counterparty: t.to }))
  if (a.type === 'swap')
    return [
      { asset: tokenOf(n, a.from).symbol, delta: `-${a.amount}`, counterparty: 'AVNU' },
      { asset: tokenOf(n, a.to).symbol, delta: `+${a.minOut}`, counterparty: 'AVNU' },
    ]
  return []
}

/** Plain-language summary of exactly what the signature allows. Same words as on Stellar. */
export function describe(n: StarknetDeployment, a: StarknetAction): { title: string; summary: string; kind: string } {
  const sym = (s: string) => tokenOf(n, s).symbol
  switch (a.type) {
    case 'swap':
      return { kind: 'swap', title: `Swap ${a.amount} ${sym(a.from)} for ${sym(a.to)}`, summary: `You're swapping ${a.amount} ${sym(a.from)} for at least ${a.minOut} ${sym(a.to)}. If the price moves past that before it runs, nothing is swapped.` }
    case 'transfer':
      return { kind: 'transfer', title: `Send ${a.amount} ${sym(a.asset)}`, summary: `You're sending ${a.amount} ${sym(a.asset)} to ${short(a.to)}. Klyro pays the network fee.` }
    case 'batch': {
      const total: Record<string, bigint> = {}
      const dec: Record<string, number> = {}
      for (const t of a.transfers) {
        const tk = tokenOf(n, t.asset)
        total[tk.symbol] = (total[tk.symbol] ?? 0n) + toUnits(t.amount, tk.decimals)
        dec[tk.symbol] = tk.decimals
      }
      const sum = Object.entries(total).map(([k, v]) => `${fromUnits(v, dec[k])} ${k}`).join(' and ')
      return { kind: 'transfer', title: `Send ${a.transfers.length} payments`, summary: `One signature sends ${a.transfers.length} payments totalling ${sum}. If any one is refused, none of them go through.` }
    }
    case 'set_limit':
      return { kind: 'policy', title: `Limit ${sym(a.asset)} spending`, summary: `Every ${sym(a.asset)} transfer from this account, by any key, will be held to ${a.perTx} per transfer and ${a.daily} per day. Approvals of ${sym(a.asset)} will be refused.` }
    case 'remove_limit':
      return { kind: 'policy', title: `Remove the ${sym(a.asset)} limit`, summary: `${sym(a.asset)} transfers will no longer have a per-transfer or daily cap.` }
    case 'set_allowlist':
      return a.on
        ? { kind: 'policy', title: 'Turn on the allowlist', summary: 'Transfers and approvals from this account will only be allowed to addresses on your allowlist, whoever signs.' }
        : { kind: 'policy', title: 'Turn off the allowlist', summary: 'Transfers will be allowed to any address again.' }
    case 'allow':
      return { kind: 'policy', title: 'Add to the allowlist', summary: `${a.label ? `${a.label} (${short(a.address)})` : short(a.address)} will be allowed to receive transfers and approvals.` }
    case 'disallow':
      return { kind: 'policy', title: 'Remove from the allowlist', summary: `${short(a.address)} will no longer be allowed to receive from this account while the allowlist is on.` }
    case 'lock':
      return { kind: 'lock', title: 'Emergency lock', summary: 'Every outgoing transfer, approval and app session will be refused until you unlock with your passkey.' }
    case 'unlock':
      return { kind: 'lock', title: 'Unlock the account', summary: 'Transfers and app sessions will work again, within your limits.' }
    case 'add_passkey':
      return { kind: 'device', title: `Add device "${a.label}"`, summary: 'This passkey will be able to do everything your current passkey can, including adding and removing devices.' }
    case 'remove_passkey':
      return { kind: 'device', title: 'Remove a device', summary: 'That passkey will no longer be able to sign for this account. Your last passkey can never be removed.' }
    case 'create_session':
      return {
        kind: 'session',
        title: `Allow ${a.label ?? 'an app'} to spend`,
        summary: `${a.label ?? 'The app'} will be able to send up to ${a.limit} ${sym(a.asset)}${a.recipient ? ` only to ${short(a.recipient)}` : ' to anyone'} until ${new Date(a.expiresAt * 1000).toUTCString()}, without asking you again. It can never change your settings.`,
      }
    case 'revoke_session':
      return { kind: 'session', title: 'Revoke an app session', summary: `The session key ${short(a.sessionKey)} will stop working immediately.` }
    case 'set_recovery':
      return {
        kind: 'recovery',
        title: 'Set recovery guardians',
        summary: a.guardians.length
          ? `${a.threshold} of ${a.guardians.length} guardians will be able to move this account to a new passkey after a ${Math.round(a.timelockSecs / 3600)} hour wait, which you can cancel. Guardians can also lock the account in an emergency.`
          : 'Recovery will be turned off.',
      }
    case 'cancel_recovery':
      return { kind: 'recovery', title: 'Cancel recovery', summary: 'The pending recovery request will be discarded. Your passkeys stay as they are.' }
    case 'guardian_approve':
      return { kind: 'recovery', title: 'Approve a recovery', summary: `As a guardian, you approve moving the account ${short(a.ward)} to a new passkey. Only approve if its owner asked you directly.` }
    case 'approve':
      return { kind: 'approval', title: `Approve ${short(a.spender)}`, summary: `${short(a.spender)} will be able to take up to ${a.amount} ${sym(a.asset)} from this account, without asking you again, until you set the approval back to 0.` }
    case 'upgrade':
      return { kind: 'upgrade', title: 'Upgrade the account code', summary: `The account's code will be replaced by class ${a.classHash.slice(0, 12)}…. Only install code published by Klyro. Keys, settings and funds stay.` }
  }
}

/** Recipients and spenders an action sends value or rights to. */
export function counterparties(a: StarknetAction): string[] {
  if (a.type === 'transfer') return [a.to]
  if (a.type === 'batch') return a.transfers.map((t) => t.to)
  if (a.type === 'approve') return [a.spender]
  return []
}
