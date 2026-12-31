/** Where the app talks to, and what is pinned in the build rather than taken from the server. */
export const API_URL = (process.env.EXPO_PUBLIC_KLYRO_API ?? 'https://api.klyro.usestakesync.xyz').replace(/\/$/, '')
/** The web app: receipts, payment links and everything this app doesn't do yet. */
export const WEB_URL = 'https://klyro.usestakesync.xyz'
/**
 * The domain a person's sign-in belongs to. An account's address is worked out from the passkey and this name, so it must be
 * the web app's: with any other, the same person would get another, empty account.
 */
export const RP_ID = process.env.EXPO_PUBLIC_KLYRO_RP_ID ?? 'klyro.usestakesync.xyz'
/** Klyro's fee address on mainnet. Pinned here so the server can't name another one (see lib/sign.ts). */
export const MAINNET_FEE_COLLECTOR = 'GCPX2AGLVOZE3LLQMK2INQRB3TOFBXNY6F75MYGCWUPCNLESQOJ6WPPV'
