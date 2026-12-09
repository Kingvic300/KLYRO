/**
 * Risk checks for a Starknet action, the same checks as on Stellar (service/stellar/risk.ts), from
 * the decoded action and the account's on-chain state. "block": the account would refuse it (or it
 * is a known drainer), so it is not offered for signing; "warn": needs attention; "info": context.
 */
import { counterparties, fromUnits, isSettings, short, unitsOf, type StarknetAction } from './actions'
import { tokenOf, type StarknetDeployment } from './net'
import type { AccountState } from './state'

export type RiskLevel = 'info' | 'warn' | 'block'
export interface Risk {
  level: RiskLevel
  code: string
  title: string
  explain: string
}

export interface RiskInput {
  n: StarknetDeployment
  account: string
  state: AccountState
  action: StarknetAction
  /** Addresses this wallet has sent to before. */
  knownRecipients: Set<string>
  /** Whether a contract is deployed at each counterparty. */
  exists: Record<string, boolean>
  /** Klyro's fee address: fee transfers count toward balance and limits but not toward "large" or "no limit". */
  feeTo?: string
  /** This device's passkey (base64, uncompressed), when known: it must be on a deployed account. */
  signer?: string
}

const UNLIMITED = 1n << 100n

export function assess(i: RiskInput): Risk[] {
  const { n, state, action: a, account } = i
  const out: Risk[] = []
  const add = (level: RiskLevel, code: string, title: string, explain: string) => out.push({ level, code, title, explain })
  const external = !isSettings(a)

  if (state.exists && i.signer && !state.passkeys.includes(i.signer))
    add('block', 'device_not_added', 'This device is not set up for this', 'Approve it from the device you set Klyro up with, or add this device in Security first.')
  if (state.lock && external) add('block', 'locked', 'The account is locked', `It was locked by ${state.lock.byGuardian ? `a guardian (${short(state.lock.by)})` : 'you'}. Unlock it with your passkey before sending.`)
  // Not deployed and empty: there is nothing to protect yet, and Klyro deploys only accounts that hold money.
  if (!state.exists && !Object.values(state.balances).some((b) => BigInt(b) > 0n))
    add('block', 'not_live', isSettings(a) ? 'Nothing to change yet' : 'Add money first', isSettings(a) ? 'This part of your wallet goes live once it holds money. Your settings apply to it from then on.' : 'Receive or deposit any amount first.')

  for (const to of counterparties(a)) {
    if (n.denylist.has(to)) add('block', 'denylisted', `${short(to)} is a known drainer`, "This address is on Klyro's list of addresses that steal funds. Nothing will be signed.")
    if (to === account) add('block', 'self', 'Sending to yourself', 'The recipient is this same account.')
    if (state.allowlistOn && !state.allowlist.includes(to)) add('block', 'not_allowlisted', `${short(to)} is not on your allowlist`, 'Your allowlist is on, so the account will refuse this. Add the address first if you trust it.')
    if (i.exists[to] === false && to !== i.feeTo)
      add('warn', 'missing', `Nobody has used ${short(to)} yet`, 'No account is deployed at this address. That is normal for a new wallet, but check every character: money sent to a mistyped address cannot be recovered.')
    else if (to !== i.feeTo && !i.knownRecipients.has(to) && !state.allowlist.includes(to)) add('warn', 'new_recipient', 'First payment to this address', `You have not sent to ${short(to)} from Klyro before. Scammers often swap an address you copied; check every character.`)
  }

  const transfers = a.type === 'transfer' ? [a] : a.type === 'batch' ? a.transfers : []
  const byToken: Record<string, bigint> = {}
  const sentByToken: Record<string, bigint> = {}
  for (const t of transfers) {
    const tok = tokenOf(n, t.asset)
    const amt = unitsOf(n, t.asset, t.amount)
    byToken[tok.contract] = (byToken[tok.contract] ?? 0n) + amt
    if (t.to !== i.feeTo) sentByToken[tok.contract] = (sentByToken[tok.contract] ?? 0n) + amt
    const limit = state.limits[tok.contract]
    if (limit && amt > BigInt(limit.perTx)) add('block', 'per_tx_limit', `Over your ${tok.symbol} per-transfer limit`, `Your limit is ${fromUnits(limit.perTx, tok.decimals)} ${tok.symbol} per transfer; the account will refuse ${t.amount}.`)
  }
  for (const [contract, total] of Object.entries(byToken)) {
    const tok = tokenOf(n, contract)
    const limit = state.limits[contract]
    if (limit && BigInt(limit.spentToday) + total > BigInt(limit.daily))
      add('block', 'daily_limit', `Over your ${tok.symbol} daily limit`, `You have sent ${fromUnits(limit.spentToday, tok.decimals)} of ${fromUnits(limit.daily, tok.decimals)} ${tok.symbol} today. The limit resets at 00:00 UTC.`)
    const bal = BigInt(state.balances[tok.symbol] ?? '0')
    const sent = sentByToken[contract] ?? 0n
    if (total > bal) add('block', 'balance', `Not enough ${tok.symbol}`, `The account holds ${fromUnits(bal, tok.decimals)} ${tok.symbol}.`)
    else if (bal > 0n && sent > 0n && sent * 2n >= bal) add('warn', 'large', `This is ${Number((sent * 100n) / bal)}% of your ${tok.symbol}`, 'Large transfers are what attackers aim for. Make sure you meant this amount.')
    if (!limit && sent > 0n) add('info', 'no_limit', `No ${tok.symbol} limit is set`, 'Set a per-transfer and daily limit in Security so a mistake or a stolen session cannot empty the account.')
  }

  switch (a.type) {
    case 'approve': {
      const tok = tokenOf(n, a.asset)
      if (unitsOf(n, a.asset, a.amount) >= UNLIMITED) add('block', 'unlimited_approval', 'Unlimited approval', `This would let ${short(a.spender)} take your entire ${tok.symbol} balance, now and in future, without asking. Klyro accounts refuse unlimited approvals.`)
      else add('warn', 'approval', 'This grants spending rights', `${short(a.spender)} could take up to ${a.amount} ${tok.symbol} at any time, with no further signature. Approve only what this action needs.`)
      if (state.limits[tok.contract]) add('block', 'approve_limited', 'Approvals are refused for limited tokens', 'An approval would side-step your spending limit, so the account refuses it.')
      break
    }
    case 'upgrade':
      add('warn', 'upgrade', "Replaces your account's code", 'New code can do anything with this account. Only upgrade to a version published by Klyro.')
      break
    case 'remove_passkey':
      if (state.passkeys.length <= 1) add('block', 'last_passkey', 'This is your only passkey', 'Removing it would lock you out. Add another device first.')
      else add('warn', 'remove_device', 'Removing a device', 'Make sure you still have another device with a passkey for this account.')
      break
    case 'add_passkey':
      add('warn', 'add_device', 'A new device gets full control', 'Only add a passkey you created yourself, on a device you own. Someone asking you to "verify" a device is a common scam.')
      if (state.passkeys.length >= 5) add('block', 'too_many_devices', 'Five devices already', 'An account can have at most 5 passkeys. Remove one first.')
      break
    case 'set_allowlist':
      if (!a.on) add('warn', 'allowlist_off', 'Turning off a protection', 'Anyone with a signing key for this account will be able to send anywhere again.')
      else if (!state.allowlist.length) add('warn', 'allowlist_empty', 'Your allowlist is empty', 'With the allowlist on and no addresses on it, every transfer will be refused until you add some.')
      break
    case 'remove_limit':
      add('warn', 'limit_off', 'Removing a limit', 'Transfers of this token will have no cap, for every signer and session.')
      break
    case 'set_limit': {
      const tok = tokenOf(n, a.asset)
      if (unitsOf(n, a.asset, a.perTx) > unitsOf(n, a.asset, a.daily)) add('block', 'bad_limit', 'Per-transfer is above the daily limit', `Set the per-transfer limit at or below the daily limit of ${a.daily} ${tok.symbol}.`)
      break
    }
    case 'create_session': {
      if (!a.recipient) add('warn', 'session_any', 'The app can pay anyone', 'Fix a recipient if the app only needs to pay one address.')
      const days = (a.expiresAt - Date.now() / 1000) / 86_400
      if (days > 7) add('info', 'session_long', `Lasts ${Math.round(days)} days`, 'Shorter sessions limit the damage if the app is compromised. You can revoke it at any time.')
      if (days > 30) add('block', 'session_too_long', 'Sessions last at most 30 days', 'The account refuses longer sessions.')
      break
    }
    case 'set_recovery':
      if (a.guardians.length && a.threshold === 1 && a.guardians.length > 1) add('warn', 'threshold_one', 'Any single guardian can start a recovery', 'A threshold of 2 or more protects you if one guardian is compromised.')
      if (a.guardians.includes(account)) add('block', 'self_guardian', 'The account cannot guard itself', 'Choose other addresses.')
      if ((a.guardians.length === 0) !== (a.threshold === 0) || a.threshold > a.guardians.length) add('block', 'bad_threshold', 'That threshold does not fit', 'Pick a threshold between 1 and the number of guardians.')
      break
    case 'unlock':
      if (state.lock?.byGuardian) add('warn', 'guardian_locked', 'A guardian locked this account', `${short(state.lock.by)} locked it, maybe because they believe it is at risk. Check with them before unlocking.`)
      break
  }
  return out
}
