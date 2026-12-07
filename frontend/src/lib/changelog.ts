/**
 * The Klyro Connect changelog, newest first. Shown at /changelog and summarised in llms.txt.
 * Every change to amounts, fees, field names or meanings goes here, dated, before or as it ships.
 */
export type Kind = 'breaking' | 'added' | 'changed' | 'deprecated' | 'fixed'
export interface Entry {
  date: string
  items: { kind: Kind; title: string; body: string }[]
}

export const POLICY = [
  'Changes to amounts, fees or what a field means are announced here at least 30 days before they take effect.',
  'A renamed or replaced field keeps working, marked deprecated, for at least 90 days after its replacement ships.',
  'Error codes are never renamed. New fields and new webhook events can appear at any time: ignore what you don\'t know.',
]

export const CHANGELOG: Entry[] = [
  {
    date: '2026-12-07',
    items: [
      {
        kind: 'breaking',
        title: 'Klyro moved to klyro.usestakesync.xyz',
        body: 'The app and popup moved from klyro-w48l.vercel.app to https://klyro.usestakesync.xyz, and the API from klyro-21k9.onrender.com to https://api.klyro.usestakesync.xyz. The old hosts are being retired. Update the popup URL, your event.origin check (or popup results are ignored) and your API base URL. API keys, webhook secrets, app ids, registered origins and webhook signatures did not change.',
      },
    ],
  },
  {
    date: '2026-12-05',
    items: [
      {
        kind: 'breaking',
        title: "Klyro's 0.5% payment fee moved into the payment",
        body: "Earlier on 5 December, Klyro's 0.5% on payment requests stopped being charged to the developer's prepaid balance and started being taken from the payment itself: the payer still paid the requested amount, and the app received 99.5% of it. This shipped without notice and broke checks that expect the exact requested amount to arrive. We're sorry. Requests now choose who pays it with feePaidBy (below); set 'payer' to receive the exact amount again.",
      },
      {
        kind: 'added',
        title: 'feePaidBy on payment requests',
        body: "'merchant': the fee comes out of the payment (you receive the amount less 0.5%). 'payer': the fee is added on top (the payer pays the amount plus 0.5%, and you receive exactly the amount). Set a default per app in the console; a request can override it. The fee falls back to your prepaid balance only when a payer's wallet can't carry it (their allowlist is on without Klyro on it, or they pay with a wallet PIN); then you receive the full amount and fee is \"0\".",
      },
      {
        kind: 'changed',
        title: 'One set of amount fields in the API and webhooks',
        body: 'Payment requests and payment.confirmed now both use requestedAmount (what you asked), paidAmount (what the payer paid in total), fee (Klyro\'s fee taken in the payment) and receivedAmount (what reached you = paidAmount − fee), plus feePaidBy, refundedAmount and metadata.',
      },
      {
        kind: 'deprecated',
        title: 'amount, klyroFee and received',
        body: "In the API, amount (= requestedAmount) and klyroFee (= fee). In the payment.confirmed webhook, amount (= paidAmount: note it meant what was paid there, not what was asked) and received (= receivedAmount). They keep working until at least 2027-03-05.",
      },
      { kind: 'added', title: 'idempotencyKey and metadata on POST /payment-requests', body: 'A retry with the same idempotencyKey returns the same request (replayed: true) instead of a new one. metadata is your JSON (up to 2,000 characters), returned by the API and in every webhook for the request.' },
      { kind: 'added', title: 'Refunds', body: 'POST /payment-requests/:id/refunds { amount?, idempotencyKey } refunds a paid request to the payer\'s wallet, in parts if you like, up to what was paid. You fund it like a payout; each delivered refund sends payment.refunded, and the request becomes refunded once it is all back. Klyro\'s fee is not returned.' },
      { kind: 'added', title: 'cashOut() in the popup, with webhooks', body: "{ action: 'cashout', amount? } opens the user's own cash-out screen. Cash-outs opened this way send your app cashout.<status> webhooks, and GET /v1/connect/cashouts/:id reads one (never the bank account's name or number)." },
      { kind: 'added', title: 'Paying Klyro users, and checking addresses', body: 'POST /v1/connect/payouts/klyro pays a Klyro wallet or username from any Stellar account, with klyro.payout.<status> webhooks. GET /v1/connect/accounts/:address says whether an address is a Klyro wallet and whether it can receive USDC and XLM.' },
      { kind: 'added', title: 'Read-only API keys', body: 'Each app can have a second key that can only make GET calls (lookups, status reads). Anything else answers 403 read_only_key.' },
      { kind: 'added', title: 'Matching payments without an on-chain memo', body: 'Payments from Klyro wallets are Soroban transactions, which carry no memo. GET /payment-requests?paidTx=<hash> finds the request a transaction paid, the popup\'s pay() returns requestId, and a request can pay a muxed M address (or a G address plus memoId) so an ID is recorded on-chain.' },
      { kind: 'added', title: 'Retry-After on 429', body: 'Rate-limited responses (code veil_rate_limited, kept for compatibility) now send the Retry-After header as well as retryAfterSeconds in the body.' },
      { kind: 'changed', title: 'Webhook secrets can be shown again and rotated', body: 'In the console. Rotating re-signs webhooks still waiting to go out with the new secret.' },
      { kind: 'fixed', title: 'Requests with no fixed amount', body: 'The payment.confirmed webhook sent amount: null for them, and the fee was worked out on 0. It now reports what was paid.' },
    ],
  },
]
