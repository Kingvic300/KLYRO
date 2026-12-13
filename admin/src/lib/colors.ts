/** One colour per kind of thing, the same everywhere. Full class names, so Tailwind keeps them. */
export const TONE = {
  orange: 'border-acid/30 bg-acid/10 text-acid-ink',
  blue: 'border-blue/30 bg-blue/10 text-blue',
  violet: 'border-violet/30 bg-violet/10 text-violet',
  teal: 'border-teal/30 bg-teal/10 text-teal',
  amber: 'border-amber/30 bg-amber/10 text-amber',
  pink: 'border-pink/30 bg-pink/10 text-pink',
  green: 'border-mint/30 bg-mint/10 text-mint',
  red: 'border-bad/30 bg-bad/10 text-bad',
}
export type ToneName = keyof typeof TONE

export const TYPE_TONE: Record<string, ToneName> = { transfer: 'blue', starknet: 'violet', onchain: 'blue', solana: 'teal', sui_rescue: 'teal', deposit: 'green', purchase: 'amber', cashout: 'pink', bill: 'violet', bridge_out: 'teal', bridge_in: 'teal', cctp: 'teal', move: 'teal', payment: 'orange' }

const ASSET: Record<string, ToneName> = { USDC: 'blue', XLM: 'violet', ETH: 'teal', SUI: 'teal', STRK: 'pink', MON: 'amber', SOL: 'green' }
export const assetTone = (a: string) => TONE[ASSET[a] ?? 'orange']
