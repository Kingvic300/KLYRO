/** Which of a wallet's money nothing would bring back if every device were lost. */
type Known = {
  code: { evmOwner: string; btc: boolean; gno: boolean; sui?: string | null } | null
  guarded: boolean
  networks: { id: string; name: string }[]
  evm: { networks: { id: string; recovery?: string | null; balances?: Record<string, string>; error?: string }[] } | null
  sats: number
  sui: { balances: Record<string, string>; code?: string | null; plan: { guardians: string[] } } | null
  stellar: Record<string, string> | null
  /** On the wallet's own Solana address. Its key comes from the Bitcoin one, so a code that covers Bitcoin covers it. */
  solana?: Record<string, number> | null
}

/** The money that would be lost with every device: where it is, and how much of each coin. What could not be read is left out. */
export function unprotected(c: Known, gnot = 0): { networks: string[]; holdings: Record<string, number> } {
  const networks: string[] = []
  const holdings: Record<string, number> = {}
  const add = (network: string, balances: Record<string, string | number>) => {
    const held = Object.entries(balances).filter(([, v]) => Number(v) > 0)
    if (!held.length) return
    networks.push(network)
    for (const [coin, v] of held) holdings[coin] = (holdings[coin] ?? 0) + Number(v)
  }
  if (!c.guarded && c.stellar) add('Stellar', c.stellar)
  for (const n of c.networks) {
    const at = c.evm?.networks.find((x) => x.id === n.id)
    if (at && !at.error && !(at.recovery && at.recovery === c.code?.evmOwner)) add(n.name, at.balances ?? {})
  }
  if (c.sui && !c.sui.plan.guardians.length && !(c.sui.code && c.sui.code === c.code?.sui)) add('Sui', c.sui.balances)
  if (!c.code?.btc) add('Bitcoin', { BTC: c.sats / 1e8 })
  if (!c.code?.btc && c.solana) add('Solana', c.solana)
  if (!c.code?.gno) add('Gno.land', { GNOT: gnot })
  return { networks, holdings }
}
