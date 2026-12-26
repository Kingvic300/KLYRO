/**
 * The Solana wallets in this browser, found without picking one in advance: wallets that follow the Wallet Standard
 * announce themselves, and the older ones that put an object on `window` are listed too. Connecting only asks a wallet
 * for its public address. `send` is there for wallets that can sign and send a transaction Klyro built, and the wallet
 * shows it to the person first.
 */
export type SolWallet = { id: string; name: string; icon?: string; connect: () => Promise<string>; send?: (tx: Uint8Array, from: string) => Promise<void> }

type StdAccount = { address: string }
type Connect = { connect: () => Promise<{ accounts: StdAccount[] }> }
type SignAndSend = { signAndSendTransaction: (i: { account: StdAccount; chain: string; transaction: Uint8Array }) => Promise<unknown> }
type StdWallet = {
  name: string
  icon?: string
  chains: readonly string[]
  features: Record<string, unknown>
}
type Legacy = { connect: (o?: unknown) => Promise<unknown>; publicKey?: { toString: () => string } | null }

const registered: StdWallet[] = []
let listening = false

function listen() {
  if (listening || typeof window === 'undefined') return
  listening = true
  const api = {
    register: (...ws: StdWallet[]) => {
      registered.push(...ws)
      return () => {}
    },
  }
  // A wallet that loaded first asks us to take its registration; one that loads later waits for the app-ready event.
  window.addEventListener('wallet-standard:register-wallet', (e) => (e as CustomEvent<(a: typeof api) => void>).detail(api))
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }))
}

const LEGACY: { id: string; name: string; get: () => Legacy | undefined }[] = (() => {
  const w = () => window as unknown as Record<string, any>
  return [
    { id: 'phantom', name: 'Phantom', get: () => w().phantom?.solana ?? (w().solana?.isPhantom ? w().solana : undefined) },
    { id: 'solflare', name: 'Solflare', get: () => (w().solflare?.isSolflare ? w().solflare : undefined) },
    { id: 'backpack', name: 'Backpack', get: () => w().backpack },
    { id: 'coinbase', name: 'Coinbase Wallet', get: () => w().coinbaseSolana },
    { id: 'okx', name: 'OKX Wallet', get: () => w().okxwallet?.solana },
    { id: 'trust', name: 'Trust Wallet', get: () => w().trustwallet?.solana },
    { id: 'glow', name: 'Glow', get: () => w().glowSolana },
    { id: 'other', name: 'Browser wallet', get: () => (w().solana && !w().solana.isPhantom && !w().solana.isSolflare ? w().solana : undefined) },
  ]
})()

async function legacyAddress(p: Legacy) {
  const r = (await p.connect()) as { publicKey?: { toString: () => string } } | boolean | undefined
  // Some wallets answer with the key, others with `true` and keep it on the provider.
  const key = (typeof r === 'object' && r?.publicKey) || p.publicKey
  if (!key) throw new Error('The wallet did not share its address.')
  return key.toString()
}

export async function findSolanaWallets(): Promise<SolWallet[]> {
  listen()
  // Wallets register within a moment of the app-ready event.
  await new Promise((r) => setTimeout(r, 200))
  const out: SolWallet[] = []
  for (const w of registered) {
    const connect = (w.features['standard:connect'] as { connect: () => Promise<{ accounts: StdAccount[] }> } | undefined)?.connect
    if (!connect || !w.chains.some((c) => c.startsWith('solana:'))) continue
    out.push({
      id: `std:${w.name}`,
      name: w.name,
      icon: w.icon,
      connect: async () => {
        const { accounts } = await (w.features['standard:connect'] as { connect: () => Promise<{ accounts: StdAccount[] }> }).connect()
        if (!accounts[0]) throw new Error('The wallet did not share an account.')
        return accounts[0].address
      },
      ...(w.features['solana:signAndSendTransaction']
        ? {
            send: async (transaction: Uint8Array, from: string) => {
              const { accounts } = await (w.features['standard:connect'] as Connect).connect()
              const account = accounts.find((a) => a.address === from)
              if (!account) throw new Error('Your wallet is on another account now. Connect it again.')
              await (w.features['solana:signAndSendTransaction'] as SignAndSend).signAndSendTransaction({ account, chain: 'solana:mainnet', transaction })
            },
          }
        : {}),
    })
  }
  for (const l of LEGACY) {
    const p = l.get()
    if (!p || typeof p.connect !== 'function') continue
    if (out.some((o) => o.name.toLowerCase().includes(l.name.toLowerCase()))) continue
    out.push({ id: l.id, name: l.name, connect: () => legacyAddress(p) })
  }
  return out
}

/**
 * The Sui wallets in this browser (Slush, Phantom, OKX, Backpack, Suiet and any other that follows the Wallet Standard). Only asks for the
 * address.
 */
export async function findSuiWallets(): Promise<SolWallet[]> {
  listen()
  await new Promise((r) => setTimeout(r, 200))
  const seen = new Set<string>()
  return registered.flatMap((w) => {
    const f = w.features['standard:connect'] as Connect | undefined
    if (!f || !w.chains.some((c) => c.startsWith('sui:')) || seen.has(w.name)) return []
    seen.add(w.name)
    return {
      id: `sui:${w.name}`,
      name: w.name,
      icon: w.icon,
      connect: async () => {
        // One wallet can hold accounts on several networks: only a Sui address will do.
        const a = (await f.connect()).accounts.find((x) => /^0x[0-9a-fA-F]{64}$/.test(x.address))
        if (!a) throw new Error(`${w.name} did not share a Sui account.`)
        return a.address
      },
    }
  })
}

interface Eip6963 {
  info: { uuid: string; name: string; icon: string }
  provider: { request: (r: { method: string }) => Promise<unknown> }
}

/** The Ethereum-style wallets in this browser (MetaMask, Rabby, Phantom, OKX, Trust and any other that follows EIP-6963). Only asks for the address. */
export async function findEvmWallets(): Promise<SolWallet[]> {
  const found = new Map<string, Eip6963>()
  const hear = (e: Event) => {
    const d = (e as CustomEvent<Eip6963>).detail
    if (d?.info?.name && d.provider) found.set(d.info.name, d)
  }
  window.addEventListener('eip6963:announceProvider', hear)
  window.dispatchEvent(new Event('eip6963:requestProvider'))
  await new Promise((r) => setTimeout(r, 200))
  window.removeEventListener('eip6963:announceProvider', hear)
  return [...found.values()].map(({ info, provider }) => ({
    id: `evm:${info.uuid}`,
    name: info.name,
    icon: /^data:image\//.test(info.icon) ? info.icon : undefined,
    connect: async () => {
      const a = ((await provider.request({ method: 'eth_requestAccounts' })) as string[] | undefined)?.[0]
      if (!a || !/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`${info.name} did not share an account.`)
      return a
    },
  }))
}

/** A plain sentence for what went wrong while connecting. */
export const connectError = (e: unknown) => {
  const m = e instanceof Error ? e.message : ''
  return /reject|denied|cancel|closed|declin/i.test(m) ? 'You closed the wallet before sharing your address.' : m || 'The wallet did not share its address.'
}
