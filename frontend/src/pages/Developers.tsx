import { useEffect, useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { ArrowRight, Loader2, Play } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Check, Copy } from 'lucide-react'
import { Footer, SiteNav } from './Landing'
import { cx } from '../components/ui'
import { Klyro, memoryStorage, type Wallet } from '@klyro/sdk'

/** Tiny highlighter: strings, comments, keywords. */
function highlight(code: string) {
  const re = /(\/\/[^\n]*)|('(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(import|from|const|await|new|async|return|export|function|if|throw)\b|\b(\d+(?:\.\d+)?)\b/g
  const out: (string | { t: string; c: string })[] = []
  let last = 0
  for (const m of code.matchAll(re)) {
    if (m.index! > last) out.push(code.slice(last, m.index))
    const c = m[1] ? 'text-faint' : m[2] ? 'text-acid-ink' : m[3] ? 'text-[#b8a4ff]' : 'text-warn'
    out.push({ t: m[0], c })
    last = m.index! + m[0].length
  }
  out.push(code.slice(last))
  return out.map((p, i) => (typeof p === 'string' ? p : <span key={i} className={p.c}>{p.t}</span>))
}

export function Snippet({ code, file }: { code: string; file?: string }) {
  const [done, setDone] = useState(false)
  return (
    <div className="theme-dark overflow-hidden rounded-[20px] border border-line bg-panel text-fg shadow-[var(--k-shadow)]">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="font-mono text-xs text-dim">{file ?? 'ts'}</span>
        <button
          onClick={() => {
            navigator.clipboard.writeText(code)
            setDone(true)
            setTimeout(() => setDone(false), 1200)
          }}
          className="text-faint hover:text-acid-ink"
          aria-label="Copy code"
        >
          {done ? <Check className="size-3.5 text-acid-ink" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <pre className="p-4 font-mono text-[12.5px] leading-[1.7] text-fg whitespace-pre-wrap [overflow-wrap:anywhere]">
        <code>{highlight(code)}</code>
      </pre>
    </div>
  )
}

type Param = [string, string, string]

/** `prose` sets the middle column as text instead of a type. */
function Params({ rows, head = ['Name', 'Type', 'What it does'], prose = false }: { rows: Param[]; head?: [string, string, string]; prose?: boolean }) {
  return (
    <div className="mt-5 overflow-hidden rounded-2xl border border-line">
      <table className="stack-table w-full text-left text-sm sm:min-w-[520px]">
        <thead className="bg-raise text-dim">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-4 py-2.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([n, t, d]) => (
            <tr key={n} className="border-t border-line align-top">
              <td data-label={head[0]} className="stack-block px-4 py-3 font-mono text-[13px] font-medium sm:whitespace-nowrap">{n}</td>
              <td data-label={head[1]} className={cx('stack-block px-4 py-3 text-dim', !prose && 'font-mono text-[12.5px]')}>{t}</td>
              <td data-label={head[2]} className="stack-block px-4 py-3 text-dim">{d}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

interface Section {
  id: string
  group: string
  title: string
  body: ReactNode
  code?: { file: string; code: string }
}

const sections: Section[] = [
  {
    id: 'install',
    group: 'Start',
    title: 'Get started',
    body: (
      <>
        <p>
          The <code>@klyro/sdk</code> package is <b>coming soon</b>: it isn’t on npm yet, so <code>npm i @klyro/sdk</code> won’t work today. The examples below show what it will look like.
        </p>
        <p className="mt-3">
          Use the HTTP API now. Every route is under <code>https://api.klyro.usestakesync.xyz/v1/connect</code>, with your app’s API key in the <code>x-klyro-key</code> header. Get a key from the developer console once your access is approved. Using an AI assistant? Point it at{' '}
          <a href="/llms.txt" className="underline">/llms.txt</a>.
        </p>
      </>
    ),
    code: {
      file: 'shell',
      code: `curl https://api.klyro.usestakesync.xyz/v1/connect/naira/rate \\
  -H "x-klyro-key: $KLYRO_API_KEY"`,
    },
  },
  {
    id: 'networks',
    group: 'Start',
    title: 'Networks',
    body: (
      <>
        <p>One passkey works across chains. What each one supports today:</p>
        <Params
          head={['Chain', 'Account', 'From your app']}
          prose
          rows={[
            ['Stellar', 'Smart account (Soroban contract): limits, lock, allowlist, guardians, session keys. Fees sponsored or paid in USDC.', 'Klyro Connect: connect, pay, sign, sessions, webhooks. Bridging out through NEAR Intents (mainnet).'],
            ['Solana', 'Smart account program: limits, signers, session keys, guardians.', 'Coming soon.'],
            ['Sui', 'The passkey’s native Sui address. Gas sponsored by Klyro.', 'Inside the Klyro app only.'],
            ['Base', 'A Coinbase Smart Wallet owned by the passkey.', 'Receive only for now.'],
            ['Starknet', 'A passkey account in Cairo with limits and a lock.', 'Not deployed yet.'],
          ]}
        />
      </>
    ),
  },
  {
    id: 'connect-stellar',
    group: 'Klyro Connect · Stellar',
    title: 'Connect in the browser',
    body: (
      <>
        <p>
          Let people use their Klyro account in your app. Each call opens the Klyro popup; the user confirms with their passkey there, and your page never sees a key. The popup only answers origins you register for your app in the developer
          dashboard (Klyro app → Connect).
        </p>
        <Params
          rows={[
            ['connect()', '{ address, network }', 'Asks to connect. Creates a passkey account in place if the user has none.'],
            ['pay(requestId)', '{ hash, address, requestId }', 'Pays a payment request your server created. Amount and recipient are fixed by the request.'],
            ['cashOut({ amount? })', "{ status: 'submitted', orderId, naira, usdc, txHash }", "Opens the user's own Klyro cash-out screen (bank, amount, passkey). amount (USDC) pre-fills the naira. Resolves as soon as the USDC is sent, while Klyro shows its success screen. Rejects with code cancelled, declined, payout_refunded, bank_lookup_failed or another error code. Every Connect call answers exactly once."],
            ['signMessage(message)', 'SignedMessage', 'A passkey signature over your message, bound to your app. Check it on your server with verifyMessage.'],
            ['requestSession(s)', '{ address, expiresAt }', '{ sessionKey, asset, limit, hours, recipient?, label? }: a key your app holds that can spend up to limit of one asset for that many hours, optionally to one recipient only.'],
          ]}
        />
        <p className="mt-3">Every call is async. Errors are <code>KlyroConnectError</code> with a <code>code</code>, such as <code>closed</code> when the user closes the popup.</p>
      </>
    ),
    code: {
      file: 'app.ts',
      code: `import { KlyroConnect } from '@klyro/sdk/connect'

const klyro = new KlyroConnect({ appId: 'app_…' })

const { address } = await klyro.connect()

// requestId comes from your server (createPaymentRequest)
const { hash } = await klyro.pay(requestId)

const signed = await klyro.signMessage('Log in to Chess Arena')
await fetch('/login', { method: 'POST', body: JSON.stringify(signed) })`,
    },
  },
  {
    id: 'connect-server',
    group: 'Klyro Connect · Stellar',
    title: 'Connect on your server',
    body: (
      <>
        <p>Keep the API key on your server. It creates payment requests, reads their status, checks signed messages, and verifies webhooks.</p>
        <Params
          rows={[
            ['createPaymentRequest', 'PaymentRequest', '{ to, memoId?, asset, amount?, memo?, expiresInSecs?, feePaidBy?, idempotencyKey?, metadata? }: feePaidBy "payer" adds Klyro\'s 0.5% on top so you receive the exact amount; "merchant" takes it from the payment. A request your customer pays in the popup, or by opening its url. asset is XLM or USDC. Payments from Klyro wallets carry no on-chain memo: match by id or paidTx, or set memoId (with a G address) to have the 64-bit ID recorded on-chain through a muxed M address.'],
            ['getPaymentRequest', 'PaymentRequestDetail', '(id): to, asset, requestedAmount, paidAmount, fee, receivedAmount (= paidAmount - fee), feePaidBy, refundedAmount, memo, metadata, status (open, pending, paid, failed, expired, refunded), paidTx, paidBy, paidAt.'],
            ['refundPaymentRequest', '{ refund, deposit }', '(id, { amount?, idempotencyKey }): refund a paid request to the payer. Fund deposit; each delivered refund sends payment.refunded.'],
            ['getCashout', '{ cashout }', "(orderId): a cash-out your app opened with cashOut(). Also sent as cashout.<status> webhooks."],
            ['findPaymentRequestByTx', 'PaymentRequestDetail | null', '(paidTx): the request a transaction paid, if it was yours. For when your page lost the request id.'],
            ['lookupAccount', 'KlyroAccount', '(address or username): isKlyro, username, canReceive { USDC, XLM }. Check a withdrawal address before you send.'],
            ['createKlyroPayout', '{ payout, deposit }', '{ to, asset, amount, idempotencyKey, customerRef?, metadata? }: pay a Klyro user. Send deposit.amount to deposit.address with deposit.memo; Klyro delivers it. Webhooks klyro.payout.<status>.'],
            ['verifyMessage', 'boolean', '(signed): true when the signature came from a passkey on that account, for your app and that exact message.'],
            ['verifyWebhook', 'boolean', '(rawBody, header, secret): checks X-Klyro-Signature on payment.confirmed webhooks (HMAC-SHA256, 5 minute tolerance).'],
          ]}
        />
        <p className="mt-3">All but verifyWebhook are async. Usage is metered per app in the dashboard. Billing is not charged yet.</p>
      </>
    ),
    code: {
      file: 'server.ts',
      code: `import { KlyroServer, verifyWebhook } from '@klyro/sdk/connect/server'

const klyro = new KlyroServer({ apiKey: process.env.KLYRO_API_KEY! })

const req = await klyro.createPaymentRequest({ to: 'G…', asset: 'USDC', amount: '12.50', memo: 'Order 1042' })
// send req.id to the browser, then: klyro.pay(req.id)

app.post('/webhooks/klyro', async (c) => {
  const raw = await c.req.text()
  if (!verifyWebhook(raw, c.req.header('x-klyro-signature'), process.env.KLYRO_WEBHOOK_SECRET!)) return c.text('bad', 401)
  const { event, data } = JSON.parse(raw) // event === 'payment.confirmed'
  await markPaid(data.requestId, data.tx)
  return c.text('ok')
})`,
    },
  },
  {
    id: 'quickstart',
    group: 'Solana SDK',
    title: 'Quick start',
    body: <p>Create or sign in to a wallet, prepare a USDC transfer, show the user what it does, and approve it with their passkey.</p>,
    code: {
      file: 'checkout.ts',
      code: `import { Klyro } from '@klyro/sdk'

const klyro = new Klyro({ cluster: 'devnet' })
const wallet = await klyro.connect({ create: true, label: 'Ada' })

const tx = wallet.prepare.transfer({ to: merchant, amount: 25 })
const { summary, risks, blocked } = tx.explain()

if (!blocked) {
  const result = await wallet.approve(tx)   // passkey prompt
  console.log(result.status, result.checks)
}`,
    },
  },
  {
    id: 'client',
    group: 'Solana · Client',
    title: 'new Klyro(options)',
    body: (
      <>
        <p>Every option is optional. Without a server the SDK still creates accounts, prepares and signs; with <code>apiUrl</code> it relays and sponsors fees.</p>
        <Params
          rows={[
            ['cluster', `'devnet' | 'mainnet-beta'`, 'Network. Defaults to devnet.'],
            ['rpc', 'string', 'Solana RPC URL. Defaults to the public endpoint.'],
            ['programId', 'string', 'Deployed Klyro program id.'],
            ['apiUrl', 'string', 'Your Klyro server, for relaying and sponsored fees.'],
            ['rpId', 'string', 'WebAuthn relying party. Defaults to the page hostname.'],
            ['storage', 'Storage', 'Where account metadata lives. localStorage in browsers, memory elsewhere.'],
          ]}
        />
      </>
    ),
    code: { file: 'klyro.ts', code: `const klyro = new Klyro({
  cluster: 'devnet',
  apiUrl: 'https://api.example.com',
  rpId: 'app.example.com',
})` },
  },
  {
    id: 'connect',
    group: 'Solana · Client',
    title: 'Connect a wallet',
    body: (
      <>
        <p>
          <code>connect()</code> signs in with a passkey this device knows, or creates one. Devices with no authenticator and no Bluetooth (Firefox on Linux, for one) can use a PIN-locked browser key instead; it is
          capped at 100 USDC per transfer and 200 USDC a day until a hardware passkey is added.
        </p>
        <Params
          rows={[
            ['create', 'boolean', 'Create an account when none is found.'],
            ['label', 'string', 'Name shown in the passkey sheet.'],
            ['method', `'passkey' | 'pin'`, 'Signer type. Defaults to passkey.'],
            ['pin', 'string', 'Four digits, for method pin.'],
          ]}
        />
      </>
    ),
    code: {
      file: 'connect.ts',
      code: `const caps = await klyro.capabilities()

const wallet = caps.platform
  ? await klyro.connect({ create: true })
  : await klyro.connect({ method: 'pin', pin, create: true })

wallet.address   // smart account
wallet.vault     // deposit address
await wallet.balances()  // { sol, usdc, solPrice, totalUsd }`,
    },
  },
  {
    id: 'prepare',
    group: 'Solana · Transactions',
    title: 'Prepare',
    body: (
      <>
        <p>Every <code>prepare</code> call returns a <code>PreparedTx</code> with its instructions and risk checks. Nothing is signed or sent.</p>
        <Params
          head={['Method', 'Params', 'Builds']}
          rows={[
            ['transfer', '{ to, amount, asset?, memo?, solPrice?, balance? }', 'USDC (default) or SOL transfer'],
            ['addGuardian', '{ address, label? }', 'A recovery guardian'],
            ['removeGuardian', '{ address }', 'Removes a guardian'],
            ['recoveryConfig', '{ threshold, timelockHours }', 'M-of-N and the timelock'],
            ['limits', '{ perTxUsd?, dailyUsd?, allowNewRecipients? }', 'Spending policy in USDC'],
            ['sponsorship', '{ enabled }', 'Sponsored or self-paid fees'],
          ]}
        />
      </>
    ),
    code: { file: 'prepare.ts', code: `const tx = wallet.prepare.transfer({
  to: 'Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v',
  amount: 25,
  memo: 'Order #1042',
})

tx.blocked        // false
tx.instructions   // [secp256r1::verify, klyro::execute]` },
  },
  {
    id: 'explain',
    group: 'Solana · Transactions',
    title: 'Explain',
    body: (
      <p>
        <code>explain()</code> returns what to show before asking for a passkey: a title, a one-line summary, who pays the fee, each instruction, and risks graded <code>info</code>, <code>warn</code> or{' '}
        <code>block</code>. A blocked transaction cannot be approved.
      </p>
    ),
    code: {
      file: 'explain.json',
      code: `{
  "title": "Send 25 USDC",
  "summary": "25 USDC to Fw1ETa…WLb1v, “Order #1042”",
  "feePayer": "Klyro paymaster",
  "risks": [{ "level": "warn", "text": "First transfer to this address. Check every character." }],
  "blocked": false
}`,
    },
  },
  {
    id: 'approve',
    group: 'Solana · Transactions',
    title: 'Approve',
    body: (
      <>
        <p>
          <code>approve()</code> signs the transaction’s exact bytes with the passkey (or PIN), runs the same seven checks the program runs, then relays it if <code>apiUrl</code> is set.
        </p>
        <Params
          head={['Result field', 'Type', 'Meaning']}
          rows={[
            ['status', `'relayed' | 'signed'`, 'Relayed by your server, or signed and waiting'],
            ['checks', 'Check[]', 'Challenge, origin, relying party, flags, replay, signature'],
            ['approval', 'Approval', 'Base64 message, authenticator data, client data, signature'],
            ['signature', 'string?', 'Solana transaction signature, once relayed'],
          ]}
        />
      </>
    ),
    code: { file: 'approve.ts', code: `try {
  const res = await wallet.approve(tx)           // passkey
  // or: await wallet.approve(tx, { pin: '2580' })
} catch (e) {
  if (e.code === 'blocked_by_policy') showRisks(tx)
}` },
  },
  {
    id: 'sessions',
    group: 'Solana · Transactions',
    title: 'Session keys',
    body: <p>A session key lets your app act for a few hours within a USDC limit, without a passkey prompt for every action. Keep the secret key in your app; revoke it any time.</p>,
    code: {
      file: 'session.ts',
      code: `const { publicKey, secretKey, tx } = wallet.sessions.create({
  app: 'My game',
  limitUsd: 20,
  hours: 6,
})
await wallet.approve(tx)

// later
await wallet.approve(wallet.sessions.revoke(publicKey))`,
    },
  },
  {
    id: 'backup',
    group: 'Solana · Transactions',
    title: 'Backup and restore',
    body: <p>A backup restores the wallet in another browser. A passkey wallet’s backup holds no secret; a browser-key backup holds the key encrypted with the PIN (Argon2id).</p>,
    code: { file: 'backup.ts', code: `const json = wallet.backup()

// on another device
const again = await klyro.restore(json, pin)` },
  },
  {
    id: 'server',
    group: 'Solana · Server',
    title: 'Relayer',
    body: (
      <>
        <p>
          From <code>@klyro/sdk/server</code>. <code>verifyApproval</code> re-runs every check before your server pays a fee. <code>Relayer</code> adds a per-account daily cap and idempotency, then hands
          the verified message to your <code>submit</code> function.
        </p>
        <Params
          rows={[
            ['origins', 'string[]', 'Origins your app is served from'],
            ['rpId', 'string', 'Relying party, usually your app domain'],
            ['dailyTxPerAccount', 'number', 'Sponsored transactions per account per day (25)'],
            ['submit', '(input) => Promise<string>', 'Builds, pays and sends; returns the signature'],
          ]}
        />
      </>
    ),
    code: {
      file: 'server.ts',
      code: `import { Relayer } from '@klyro/sdk/server'

const relayer = new Relayer({
  origins: ['https://app.example.com'],
  rpId: 'app.example.com',
  dailyTxPerAccount: 25,
  submit: ({ account, message, approval }) =>
    sendWithPaymaster(account, message, approval),
})

app.post('/relay', async (req, res) => {
  const out = await relayer.relay(req.body)
  res.status(out.status).json(out.body)
})`,
    },
  },
  {
    id: 'errors',
    group: 'Solana · Server',
    title: 'Errors',
    body: (
      <Params
        head={['code', 'Thrown by', 'Means']}
        rows={[
          ['blocked_by_policy', 'approve', 'A risk check blocked the transaction'],
          ['signature_mismatch', 'approve, relay', 'An assertion check failed'],
          ['not_found', 'connect', 'No account for this passkey on this device'],
          ['invalid_request', 'connect, restore', 'Missing PIN or a bad backup'],
          ['invalid_network', 'airdrop', 'Airdrops are devnet only'],
          ['sponsor_cap_reached', 'relay', 'Daily sponsored limit reached'],
          ['relay_failed', 'approve', 'Your server refused or failed'],
        ]}
      />
    ),
  },
]

/* ---------------------------------------------------------------- playground */

function Playground() {
  const [klyro] = useState(() => new Klyro({ cluster: 'devnet', storage: memoryStorage() }))
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [out, setOut] = useState<string>('// Pick an example. It runs the real SDK in this page.')
  const [busy, setBusy] = useState<string | null>(null)

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id)
    const t = performance.now()
    try {
      const v = await fn()
      setOut(`// ${Math.round(performance.now() - t)} ms\n` + JSON.stringify(v, null, 2))
    } catch (e) {
      setOut(`// Error\n${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(null)
    }
  }

  const demo = async () => wallet ?? (await (async () => {
    const w = await klyro.connect({ method: 'pin', pin: '2580', create: true, label: 'Playground' })
    setWallet(w)
    return w
  })())

  const examples = [
    { id: 'price', label: 'klyro.price()', fn: () => klyro.price() },
    { id: 'name', label: "klyro.resolveName('toly.sol')", fn: () => klyro.resolveName('toly.sol') },
    { id: 'connect', label: "klyro.connect({ method: 'pin', … })", fn: async () => { const w = await demo(); return { address: w.address, vault: w.vault, signer: w.signerKind } } },
    { id: 'balances', label: 'wallet.balances()', fn: async () => (await demo()).balances() },
    { id: 'explain', label: 'wallet.prepare.transfer(…).explain()', fn: async () => (await demo()).prepare.transfer({ to: 'Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v', amount: 25, memo: 'Order #1042' }).explain() },
    { id: 'blocked', label: 'transfer over the cap', fn: async () => { const e = (await demo()).prepare.transfer({ to: 'Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v', amount: 150 }).explain(); return { blocked: e.blocked, risks: e.risks } } },
  ]

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,300px)_1fr]">
      <ul className="space-y-1.5">
        {examples.map((x) => (
          <li key={x.id}>
            <button
              onClick={() => run(x.id, x.fn)}
              disabled={!!busy}
              className="group flex w-full items-center gap-3 rounded-xl border border-line bg-panel px-3.5 py-3 text-left font-mono text-[13px] transition-colors hover:border-fg disabled:opacity-60"
            >
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-acid text-on-acid">
                {busy === x.id ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              </span>
              <span className="min-w-0 truncate">{x.label}</span>
            </button>
          </li>
        ))}
        <li className="px-1 pt-2 text-xs leading-relaxed text-faint">The demo wallet is a PIN key (2580) kept in memory on this page. Nothing is saved or sent.</li>
      </ul>
      <div className="theme-dark min-w-0 overflow-hidden rounded-[20px] border border-line bg-panel text-fg">
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5 font-mono text-xs text-dim">
          <span>output</span>
          {wallet && <span className="truncate">wallet {wallet.address.slice(0, 6)}…</span>}
        </div>
        <motion.pre key={out} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="max-h-[420px] overflow-y-auto p-4 font-mono text-[12.5px] leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {out}
        </motion.pre>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- page */

export default function Developers() {
  const [active, setActive] = useState('install')
  useEffect(() => {
    const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && setActive(e.target.id)), { rootMargin: '-25% 0px -65% 0px' })
    ;[...sections.map((s) => s.id), 'playground'].forEach((id) => {
      const el = document.getElementById(id)
      if (el) io.observe(el)
    })
    return () => io.disconnect()
  }, [])
  const groups = [...new Set(sections.map((s) => s.group))]
  const wrap = 'w-full px-5 sm:px-8 2xl:px-16'

  return (
    <div className="relative">
      <div className="grid-field pointer-events-none absolute inset-x-0 top-0 h-[600px]" />
      <SiteNav />

      <header className={`${wrap} relative pt-6 pb-14 sm:pt-12`}>
        <p className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1 font-mono text-xs text-dim">
          <span className="size-1.5 rounded-full bg-mint" /> HTTP API live · SDK coming soon
        </p>
        <h1 className="mt-5 max-w-4xl font-display text-5xl leading-[0.95] font-bold tracking-[-0.04em] sm:text-7xl">Passkey wallets in your app.</h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-dim">
          Take naira by bank transfer and get USDC, pay naira out to any Nigerian bank, and let Klyro users pay your app, all through the Klyro HTTP API. A TypeScript package for passkey accounts is coming soon.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <button
            onClick={() => navigator.clipboard.writeText('https://api.klyro.usestakesync.xyz/v1/connect')}
            className="group inline-flex h-12 max-w-full min-w-0 items-center gap-3 rounded-full bg-fg pr-5 pl-5 font-mono text-sm text-ink"
            title="Copy the API address"
          >
            <span className="truncate">api.klyro.usestakesync.xyz/v1/connect</span>
            <Copy className="size-4 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
          </button>
          <Link to="/developers/apply" className="inline-flex h-12 items-center gap-2 rounded-full bg-acid px-5 font-medium text-on-acid">
            Request access <ArrowRight className="size-4" />
          </Link>
          <Link to="/console" className="inline-flex h-12 items-center gap-2 rounded-full border border-line-strong px-5 font-medium hover:border-fg">
            Developer console
          </Link>
          <a href="#playground" className="inline-flex h-12 items-center gap-2 rounded-full border border-line-strong px-5 font-medium hover:border-fg">
            Try it live <ArrowRight className="size-4" />
          </a>
        </div>
      </header>

      <div className={`${wrap} grid grid-cols-[minmax(0,1fr)] gap-10 border-t border-line pt-10 lg:grid-cols-[200px_minmax(0,1fr)]`}>
        <aside className="hidden lg:block">
          <nav className="sticky top-28 space-y-5" aria-label="SDK reference">
            {groups.map((g) => (
              <div key={g}>
                <p className="mb-1.5 text-xs font-medium text-faint">{g}</p>
                <ul>
                  {sections.filter((s) => s.group === g).map((s) => (
                    <li key={s.id}>
                      <a href={`#${s.id}`} className={`relative block rounded-lg py-1.5 pl-3 text-sm transition-colors ${active === s.id ? 'font-semibold text-fg' : 'text-dim hover:text-fg'}`}>
                        {active === s.id && <motion.span layoutId="docs-marker" className="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
                        {s.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <a href="#playground" className={`block rounded-lg py-1.5 pl-3 text-sm font-medium ${active === 'playground' ? 'text-fg' : 'text-acid-ink'}`}>
              Playground
            </a>
          </nav>
        </aside>

        <main className="min-w-0 pb-20">
          {sections.map((s) => (
            <section key={s.id} id={s.id} className="grid scroll-mt-28 grid-cols-[minmax(0,1fr)] gap-6 border-b border-line py-10 first:pt-0 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:gap-10">
              <div className="min-w-0 text-[15.5px] leading-relaxed text-dim [&_code]:rounded-md [&_code]:bg-raise [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[13px] [&_code]:text-fg">
                <p className="text-xs font-medium text-faint">{s.group}</p>
                <h2 className="mt-1 mb-4 font-display text-2xl font-semibold tracking-tight text-fg sm:text-3xl">{s.title}</h2>
                {s.body}
              </div>
              {s.code && (
                <div className="min-w-0 xl:sticky xl:top-28 xl:self-start">
                  <Snippet code={s.code.code} file={s.code.file} />
                </div>
              )}
            </section>
          ))}

          <section id="playground" className="scroll-mt-28 pt-12">
            <p className="text-xs font-medium text-faint">Live</p>
            <h2 className="mt-1 font-display text-3xl font-semibold tracking-tight">Playground</h2>
            <p className="mt-3 mb-6 max-w-2xl text-[15.5px] leading-relaxed text-dim">Each button calls the Solana SDK from this page against devnet and mainnet reads. Passkey prompts are skipped by using a PIN key.</p>
            <Playground />
            <p className="mt-10 text-sm text-dim">
              Want to see the full wallet built on this?{' '}
              <Link to="/app" className="font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg">
                Open the app
              </Link>
            </p>
          </section>
        </main>
      </div>
      <Footer />
    </div>
  )
}
