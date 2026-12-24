/**
 * Risk checks for a Stellar action, from decoded data and the account's on-chain state only.
 * "block" means the contract would refuse it (or it is a known drainer), so it is not offered
 * for signing; "warn" needs the user's attention; "info" is context.
 */
import { baseAccount, tokenOf, toUnits, fromUnits, short, counterparties, type StellarAction } from './actions'
import type { AccountState } from './state'
import type { StellarDeployment } from './net'

export type RiskLevel = 'info' | 'warn' | 'block'
export interface Risk {
  level: RiskLevel
  code: string
  title: string
  explain: string
}

export interface RiskInput {
  n: StellarDeployment
  account: string
  state: AccountState
  action: StellarAction
  /** Addresses this account has sent to before (from the timeline). */
  knownRecipients: Set<string>
  /** Whether each counterparty exists on-chain (G accounts) or is a deployed contract (C). */
  exists: Record<string, boolean>
  /** Plain G addresses that need a memo (exchange deposit accounts), with the exchange's name or ''. */
  memoRequired?: Record<string, string>
  /** Klyro's fee account: transfers to it are fees, so they count toward balance and limits but not toward "large" or "no limit". */
  feeTo?: string
}

const UNLIMITED = 1n << 100n
/** The shortest wait when an email code alone can start a recovery, in seconds. */
export const EMAIL_MIN_WAIT = 48 * 3600

/**
 * Address poisoning: a scammer makes an address whose start and end match one you have paid, sends you a
 * tiny amount from it, and waits for you to copy it from your history. Real addresses match this way
 * about once in a trillion, so a match with a different address is treated as an attack.
 */
export function lookalike(to: string, known: Iterable<string>): string | null {
  const a = baseAccount(to)
  for (const k of known) {
    const b = baseAccount(k)
    if (a !== b && a[0] === b[0] && a.slice(1, 5) === b.slice(1, 5) && a.slice(-4) === b.slice(-4)) return k
  }
  return null
}

export function assess(i: RiskInput): Risk[] {
  const { n, state, action: a, account } = i
  const out: Risk[] = []
  const add = (level: RiskLevel, code: string, title: string, explain: string) => out.push({ level, code, title, explain })
  const external = !['set_limit', 'remove_limit', 'set_allowlist', 'allow', 'disallow', 'lock', 'unlock', 'add_passkey', 'remove_passkey', 'create_session', 'revoke_session', 'set_recovery', 'cancel_recovery', 'guardian_approve', 'upgrade', 'propose_upgrade', 'cancel_upgrade'].includes(a.type)

  if (!state.exists) add('block', 'no_account', 'This account is not on the network', 'The smart account has not been created yet, or its storage expired.')
  if (state.lock && external)
    add('block', 'locked', 'The account is locked', `It was locked by ${state.lock.byGuardian ? `a guardian (${short(state.lock.by)})` : 'you'}. Unlock it with your fingerprint or face before sending.`)

  for (const to of counterparties(a)) {
    if (n.denylist.has(to) || n.denylist.has(baseAccount(to))) add('block', 'denylisted', `${short(to)} is a known drainer`, 'This address is on Klyro\'s list of addresses that steal funds. Nothing will be signed.')
    if (i.memoRequired && to in i.memoRequired)
      add('block', 'memo_required', `${i.memoRequired[to] || 'This address'} needs a memo`, `${short(to)} is an exchange deposit address shared by all its customers. The exchange tells deposits apart by the memo, so without one your money can be lost. Copy the memo from the exchange's deposit page and add it in the Memo field.`)
    if (to === account) add('block', 'self', 'Sending to yourself', 'The recipient is this same account.')
    if (state.allowlistOn && !state.allowlist.includes(to)) add('block', 'not_allowlisted', `${short(to)} is not on your allowlist`, 'Your allowlist is on, so the account will refuse this. Add the address first if you trust it.')
    if (i.exists[to] === false)
      add(to.startsWith('C') ? 'warn' : 'block', 'missing', `${short(to)} does not exist on ${n.name}`, to.startsWith('C') ? 'No contract is deployed at this address.' : a.type === 'transfer' && a.asset === 'XLM' ? 'Send at least 1 XLM, Stellar\'s minimum for a new account, and Klyro creates it for you. Check the address and the network first.' : 'A new Stellar account must first receive XLM: send it at least 1 XLM, and Klyro creates it. Check the address and the network first.')
    else if (!i.knownRecipients.has(to) && !state.allowlist.includes(to) && lookalike(to, [...i.knownRecipients, ...state.allowlist]))
      add('block', 'lookalike', 'This address only looks like one you’ve paid', `You're sending to ${to}. You've paid ${lookalike(to, [...i.knownRecipients, ...state.allowlist])}. They start and end the same, but the middle is different. Scammers make addresses like this and send you a tiny amount so you copy theirs from your history. Get the address again from the person or your saved contacts.`)
    else if (!i.knownRecipients.has(to) && !state.allowlist.includes(to)) add('warn', 'new_recipient', 'First payment to this address', `You have not sent to ${short(to)} from Klyro before. Scammers often swap an address you copied; check every character.`)
    if (to.startsWith('C') && to !== n.xlmSac && to !== n.usdcSac && a.type !== 'approve') add('warn', 'contract_recipient', 'The recipient is a contract', 'Funds sent to a smart contract can only be moved by that contract\'s code. Make sure it is meant to receive them.')
  }

  if (a.type === 'swap' && state.allowlistOn)
    add('block', 'swap_allowlist', 'Your allowlist is on', 'A swap pays the Soroswap pool, which is not on your allowlist, so the account would refuse it. Turn the allowlist off in Security to swap.')
  // A swap's input leaves through a token transfer the account authorizes, so limits and balance apply to it.
  const transfers = a.type === 'transfer' ? [a] : a.type === 'batch' ? a.transfers : a.type === 'swap' ? [{ asset: a.from, amount: a.amount }] : []
  const byToken: Record<string, bigint> = {}
  const sentByToken: Record<string, bigint> = {} // without fees
  for (const t of transfers) {
    const tok = tokenOf(n, t.asset)
    const amt = toUnits(t.amount)
    byToken[tok.contract] = (byToken[tok.contract] ?? 0n) + amt
    if (!('to' in t) || t.to !== i.feeTo) sentByToken[tok.contract] = (sentByToken[tok.contract] ?? 0n) + amt
    const limit = state.limits[tok.contract]
    if (limit && amt > BigInt(limit.perTx)) add('block', 'per_tx_limit', `Over your ${tok.symbol} per-transfer limit`, `Your limit is ${fromUnits(limit.perTx)} ${tok.symbol} per transfer; the account will refuse ${t.amount}.`)
  }
  for (const [contract, total] of Object.entries(byToken)) {
    const tok = tokenOf(n, contract)
    const limit = state.limits[contract]
    if (limit && BigInt(limit.spentToday) + total > BigInt(limit.daily))
      add('block', 'daily_limit', `Over your ${tok.symbol} daily limit`, `You have sent ${fromUnits(limit.spentToday)} of ${fromUnits(limit.daily)} ${tok.symbol} today. The limit resets at 00:00 UTC.`)
    const bal = BigInt(state.balances[tok.symbol] ?? '0')
    const sent = sentByToken[contract] ?? 0n
    if (total > bal) add('block', 'balance', `Not enough ${tok.symbol}`, `The account holds ${fromUnits(bal)} ${tok.symbol}.`)
    // A swap keeps the value in this account (it comes back as the other token): the "large" and
    // "no limit" nudges are about money leaving for someone else. Limits still block it if exceeded.
    else if (a.type !== 'swap' && bal > 0n && sent > 0n && sent * 2n >= bal) add('warn', 'large', `This is ${Number((sent * 100n) / bal)}% of your ${tok.symbol}`, 'Large transfers are what attackers aim for. Make sure you meant this amount.')
    if (a.type !== 'swap' && !limit && sent > 0n) add('info', 'no_limit', `No ${tok.symbol} limit is set`, 'Set a per-transfer and daily limit in Security so a mistake or a stolen session cannot empty the account.')
  }

  switch (a.type) {
    case 'approve': {
      const amt = toUnits(a.amount)
      if (amt >= UNLIMITED) add('block', 'unlimited_approval', 'Unlimited approval', `This would let ${short(a.spender)} take your entire ${tokenOf(n, a.asset).symbol} balance, now and in future, without asking. Klyro accounts refuse unlimited approvals.`)
      else add('warn', 'approval', 'This grants spending rights', `${short(a.spender)} could take up to ${a.amount} ${tokenOf(n, a.asset).symbol} at any time until the approval expires, with no further signature. Approve only what this action needs.`)
      if (state.limits[tokenOf(n, a.asset).contract]) add('block', 'approve_limited', 'Approvals are refused for limited tokens', 'An approval would side-step your spending limit, so the account refuses it.')
      break
    }
    case 'propose_upgrade':
      add('warn', 'upgrade', 'Announces new code for your account', 'Nothing changes for 24 hours. New code can do anything with this account, so only announce a version published by Klyro, and cancel it if you did not mean to.')
      break
    case 'upgrade':
      add('warn', 'upgrade', 'Replaces your account\'s code', 'New code can do anything with this account. Only upgrade to a version published by Klyro; check the hash against the release notes.')
      break
    case 'remove_passkey':
      if (state.passkeys.length <= 1) add('block', 'last_passkey', 'This is your only passkey', 'Removing it would lock you out. Add another device first.')
      else add('warn', 'remove_device', 'Removing a device', 'Make sure you still have another device with a fingerprint or face sign-in for this account.')
      break
    case 'add_passkey':
      add('warn', 'add_device', 'A new device gets full control', 'Only add a fingerprint or face sign-in you created yourself, on a device you own. Someone asking you to "verify" a device is a common scam.')
      break
    case 'set_allowlist':
      if (!a.on) add('warn', 'allowlist_off', 'Turning off a protection', 'Anyone with a signing key for this account will be able to send anywhere again.')
      else if (!state.allowlist.length) add('warn', 'allowlist_empty', 'Your allowlist is empty', 'With the allowlist on and no addresses on it, every transfer will be refused until you add some.')
      break
    case 'remove_limit':
      add('warn', 'limit_off', 'Removing a limit', 'Transfers of this token will have no cap, for every signer and session.')
      break
    case 'create_session': {
      if (!a.recipient) add('warn', 'session_any', 'The app can pay anyone', 'Fix a recipient if the app only needs to pay one address.')
      const days = (a.expiresAt - Date.now() / 1000) / 86_400
      if (days > 7) add('info', 'session_long', `Lasts ${Math.round(days)} days`, 'Shorter sessions limit the damage if the app is compromised. You can revoke it at any time.')
      if (days > 30) add('block', 'session_too_long', 'Sessions last at most 30 days', 'The account refuses longer sessions.')
      break
    }
    case 'set_recovery':
      if (a.guardians.length && a.threshold === 1 && a.guardians.length > 1) add('warn', 'threshold_one', 'Any single guardian can start a recovery', 'A threshold of 2 or more protects you if one guardian is compromised.')
      // Klyro's email guardian alone could otherwise move a wallet before its owner reads the alert.
      if (n.emailGuardian && a.threshold === 1 && a.guardians.includes(n.emailGuardian.publicKey()) && a.timelockSecs < EMAIL_MIN_WAIT)
        add('block', 'email_wait', 'Email recovery needs a wait of at least 48 hours', 'It gives you time to see the alert and cancel if the request is not yours. Set a longer wait, or ask for 2 approvals.')
      if (a.guardians.includes(account)) add('block', 'self_guardian', 'The account cannot guard itself', 'Choose other addresses.')
      break
    case 'unlock':
      if (state.lock?.byGuardian) add('warn', 'guardian_locked', 'A guardian locked this account', `${short(state.lock.by)} locked it, maybe because they believe it is at risk. Check with them before unlocking.`)
      break
  }
  return out
}
