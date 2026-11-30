import { useState } from 'react'
import { Code2, Play, Webhook } from 'lucide-react'
import { Button, Field, PageHead, Panel } from '../../components/ui'
import { API_URL } from '../../lib/api'
import { useStore } from '../../lib/store'
import { stellar, type Asset } from '../../lib/stellar'

const api = (API_URL ?? 'https://api.klyro.app').replace(/\/$/, '')

const create = `curl -X POST ${api}/v1/stellar/pay/requests \\
  -H 'content-type: application/json' \\
  -d '{
    "to": "<your Stellar G… or C… address>",
    "asset": "USDC",
    "amount": "12.50",
    "memo": "Order #1042",
    "webhookUrl": "https://shop.example/klyro/webhook"
  }'
# → 201 { "id": "…", "url": "https://…/pay/…", "webhookSecret": "whsec_…" }`

const status = `curl ${api}/v1/stellar/pay/requests/<id>
# → { "status": "open" | "pending" | "paid" | "expired", "paidTx": "…", "paidBy": "C…" }`

const verify = `import { createHmac, timingSafeEqual } from 'node:crypto'

// X-Klyro-Signature: t=<unix seconds>,v1=<hex>
export function verifyKlyro(rawBody: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')))
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false // replay window
  const want = createHmac('sha256', secret).update(\`\${parts.t}.\${rawBody}\`).digest('hex')
  return timingSafeEqual(Buffer.from(want), Buffer.from(parts.v1 ?? ''))
}
// Body: { "event": "payment.confirmed", "data": { requestId, to, from, asset, amount, memo, tx, paidAt } }`

const session = `// 1. Your app makes an Ed25519 key and asks the user for a session
//    (Klyro: Security → App sessions), e.g. "up to 10 USDC for 24 hours".
// 2. To pay, prepare the transfer and sign the payload with the session key:
const p = await fetch('${api}/v1/stellar/prepare', { method: 'POST', body: JSON.stringify({
  account: userAccount, action: { type: 'transfer', asset: 'USDC', to: merchant, amount: '0.50' } }) })
// The account contract refuses anything outside the session: other tokens, other
// recipients (if fixed), over the limit, after expiry, or while the account is locked.`

function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-xl bg-ink p-4 font-mono text-[12px] leading-relaxed text-fg">{children}</pre>
}

export default function Connect() {
  const address = useStore((s) => s.stellar?.address)
  const [amount, setAmount] = useState('1')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [out, setOut] = useState('')
  return (
    <>
      <PageHead title="Klyro Connect">
        Let people pay you, or let your app spend within limits they set, without leaving your product. Payment requests, signed webhooks and session permissions over a plain HTTP API. The sandbox is Stellar testnet.
      </PageHead>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel label="1 · Create a payment request" aside={<Code2 className="size-3.5 text-dim" />}>
          <div className="space-y-3 p-5">
            <Code>{create}</Code>
            <Code>{status}</Code>
            <p className="text-xs text-dim">The payer opens the link (or scans its QR) and confirms with their passkey. Amount and recipient are enforced: a payment that doesn't match the request is refused.</p>
          </div>
        </Panel>
        <Panel label="2 · Get told when it's paid" aside={<Webhook className="size-3.5 text-dim" />}>
          <div className="space-y-3 p-5">
            <Code>{verify}</Code>
            <p className="text-xs text-dim">Delivered within seconds of confirmation, retried with backoff for about a day. Answer 2xx to acknowledge. Use the delivery id header to ignore duplicates.</p>
          </div>
        </Panel>
        <Panel label="3 · Session permissions">
          <div className="space-y-3 p-5">
            <Code>{session}</Code>
            <p className="text-xs text-dim">Good for games, AI agents and trading bots: the user caps the amount, the token, the time and optionally the recipient, and can revoke at any time.</p>
          </div>
        </Panel>
        <Panel label="Try it" aside={<Play className="size-3.5 text-dim" />}>
          <div className="space-y-3 p-5">
            {address ? (
              <>
                <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                  <Field label="Request to your account" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
                  <button onClick={() => setAsset(asset === 'USDC' ? 'XLM' : 'USDC')} className="mb-1 h-10 rounded-full border border-line px-4 font-mono text-sm">
                    {asset}
                  </button>
                </div>
                <Button
                  variant="primary"
                  onClick={async () => {
                    try {
                      const r = await stellar.createRequest({ to: address, asset, amount, memo: 'Klyro Connect test' })
                      setOut(JSON.stringify({ ...r, url: `${location.origin}/pay/${r.id}` }, null, 2))
                    } catch (e) {
                      setOut(String((e as Error).message))
                    }
                  }}
                >
                  Send request
                </Button>
                {out && <Code>{out}</Code>}
              </>
            ) : (
              <p className="text-sm text-dim">Set up your Stellar account (Pay or Security) to try the API against it.</p>
            )}
            <div className="border-t border-line pt-3 text-xs text-dim">
              <p className="font-medium text-fg">Pricing</p>
              <p className="mt-1">The wallet is free for people. For businesses: usage-based API pricing, embedded wallets for your users, and a small fee on payments where permitted. Testnet is free.</p>
            </div>
          </div>
        </Panel>
      </div>
    </>
  )
}
