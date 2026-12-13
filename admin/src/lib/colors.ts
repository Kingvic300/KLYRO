/** Neutral everywhere; colour is kept only for status (done, waiting, failed). */
const PLAIN = 'border-line bg-panel text-fg'
export const TONE = {
  orange: PLAIN,
  blue: PLAIN,
  violet: PLAIN,
  teal: PLAIN,
  pink: PLAIN,
  amber: 'border-line bg-panel text-warn',
  green: 'border-line bg-panel text-mint',
  red: 'border-line bg-panel text-bad',
}
export type ToneName = keyof typeof TONE

export const TYPE_TONE: Record<string, ToneName> = { transfer: 'blue', starknet: 'violet', onchain: 'blue', solana: 'teal', sui_rescue: 'teal', deposit: 'blue', purchase: 'blue', cashout: 'pink', bill: 'violet', bridge_out: 'teal', bridge_in: 'teal', cctp: 'teal', move: 'teal', payment: 'orange' }

const ASSET: Record<string, ToneName> = { USDC: 'blue', XLM: 'violet', ETH: 'teal', SUI: 'teal', STRK: 'pink', MON: 'blue', SOL: 'blue' }
export const assetTone = (a: string) => TONE[ASSET[a] ?? 'orange']
