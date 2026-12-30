/** What a passkey is asked its secret for, coin by coin. Kept apart so the sign-in prompt can ask without loading the coin code. */
const enc = new TextEncoder()
/** Fixed forever: changing either changes every wallet's key. */
export const BTC_PRF_SALT = enc.encode('klyro/bitcoin/v1/prf-salt')
export const GNO_PRF_SALT = enc.encode('klyro/gno/v1/prf-salt')
