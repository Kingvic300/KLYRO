/** Lets the sign-in prompt also bring back the secrets Bitcoin, Solana and Gno.land wallets are made from (lib/autoWallets.ts). */
import { createPasskey, isPhone, type PasskeyRecord, type PrfAsk } from './passkey'
import { BTC_PRF_SALT, GNO_PRF_SALT } from './prfSalts'

const DONE = (wallet: string) => `klyro.auto.done.${wallet}`
/** This wallet has them all: its sign-ins stop asking. */
export const autoDone = (wallet: string) => {
  try {
    localStorage.setItem(DONE(wallet), '1')
  } catch {
    /* storage blocked: asked again next time */
  }
}

/** After a prompt that failed, the next one is plain, so a provider that trips over the question never keeps anyone out. */
let failed = false

/**
 * Runs a sign-in, asking for the secrets too where that is wanted, and makes the wallets once signed in. Phones only, as for
 * making them by hand. `signIn` says who signed in; whatever happens to the wallets, the sign-in stands.
 */
export async function alsoMakeWallets(wallet: string | null, signIn: (ask?: PrfAsk) => Promise<{ wallet: string; credentialId: string }>): Promise<void> {
  let skip = failed || !isPhone()
  try {
    skip ||= !!wallet && !!localStorage.getItem(DONE(wallet))
  } catch {
    skip = true
  }
  failed = false
  if (skip) return void (await signIn())
  let got: [Uint8Array, Uint8Array] | null = null
  const wipe = () => got?.forEach((s) => s.fill(0))
  try {
    const who = await signIn({ salts: [BTC_PRF_SALT, GNO_PRF_SALT], got: (a, b) => (got = [a, b]) })
    const secrets = got as [Uint8Array, Uint8Array] | null
    if (secrets) void import('./autoWallets').then((m) => m.makeWallets(who.wallet, who.credentialId, { btc: secrets[0], gno: secrets[1] })).catch(() => {}).finally(wipe)
  } catch (e) {
    failed = true
    wipe()
    throw e
  }
}

/** The passkey of a new account. Its prompt counts as the first of the two that must agree, so the first sign-in makes the wallets. */
export async function createAccountPasskey(label: string): Promise<PasskeyRecord> {
  if (failed || !isPhone()) {
    failed = false
    return createPasskey(label)
  }
  let got: [Uint8Array, Uint8Array] | null = null
  try {
    const rec = await createPasskey(label, undefined, { salts: [BTC_PRF_SALT, GNO_PRF_SALT], got: (a, b) => (got = [a, b]) })
    const secrets = got as [Uint8Array, Uint8Array] | null
    if (secrets)
      void import('./autoWallets')
        .then((m) => m.noteNew(rec.credentialId, { btc: secrets[0], gno: secrets[1] }))
        .catch(() => {})
        .finally(() => secrets.forEach((x) => x.fill(0)))
    return rec
  } catch (e) {
    failed = true
    throw e
  }
}
