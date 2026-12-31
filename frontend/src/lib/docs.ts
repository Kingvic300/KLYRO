/**
 * The developer docs as data. The screen (pages/Docs.tsx), the Copy page button and the text files made at build
 * time (/docs-text/*.txt, /llms-full.txt and the page HTML for readers without scripts) all read this, so they always say the same thing. Text may hold `code`, **bold** and
 * [links](/path). The full reference is public/llms.txt: change both together.
 */
export type Block =
  | { h: string }
  | { p: string }
  | { note: string; tone?: 'warn' }
  | { tabs: { label: string; code: string }[] }
  | { cards: { title: string; body: string; to: string }[] }
  | { head: [string, string, string]; rows: [string, string, string][]; /** The middle column is text, not code. */ prose?: boolean; /** The first column names networks. */ networks?: boolean }
  | { code: string; file: string }
  | { live: true }

export type Tab = 'docs' | 'api' | 'sdk' | 'help'

export interface DocPage {
  slug: string
  /** Which tab of the docs it is under. Guides when left out. */
  tab?: Tab
  group: string
  title: string
  /** One line under the title. */
  intro: string
  blocks: Block[]
}

const GUIDES: DocPage[] = [
  {
    slug: '',
    group: 'Start',
    title: 'Get started',
    intro: 'Let people pay from the network they already use, take naira by bank transfer, and pay out to a Nigerian bank. You receive USDC on Stellar, through one HTTP API.',
    blocks: [
    { h: 'What do you want to do?' },
    { cards: [
      { title: 'Take naira', body: 'Your user sends a bank transfer. You receive USDC, on the network you choose.', to: 'naira-in' },
      { title: 'Ask for a payment', body: 'Request USDC or XLM from someone with a Klyro account.', to: 'payment-requests' },
      { title: 'Get paid from other chains', body: 'One Klyro ID takes coins from any wallet.', to: 'klyro-id' },
      { title: 'Pay out in naira', body: 'Send to any Nigerian bank account, funded with USDC.', to: 'naira-out' },
      { title: 'Get paid in crypto', body: 'MON, SOL, USDT and more, straight to your own wallet, with a webhook.', to: 'receives' },
      { title: 'Send a coin as it is', body: 'MON to MON, USDT to USDT, from the sender’s own wallet. No naira.', to: 'transfers' },
      { title: 'Swap coins', body: 'Any coin to any coin, across networks.', to: 'swaps' },
    ] },
    { h: 'Get a key' },
    { p: 'Access is by invitation. [Request it](/developers/apply), then make an app and copy its API key in the [console](/console). The key is shown once.' },
    { h: 'Make a call' },
    { p: 'Every route is under `https://api.klyro.usestakesync.xyz/v1/connect`, with the key in the `x-klyro-key` header.' },
    { code: `curl https://api.klyro.usestakesync.xyz/v1/connect/naira/rate \\
  -H "x-klyro-key: $KLYRO_API_KEY"`, file: 'shell' },
    { tone: 'warn', note: 'There is no sandbox. Every call that pays moves real money, so start small. Keep the key on your server, never in a browser or a mobile app.' },
    { h: 'A small helper' },
    { p: 'The examples in these docs use this function.' },
    { code: `const API = 'https://api.klyro.usestakesync.xyz/v1/connect'

export async function klyro(method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-klyro-key': process.env.KLYRO_API_KEY },
    body: body && JSON.stringify(body),
  })
  const j = await r.json()
  if (!r.ok) throw Object.assign(new Error(j.error), { code: j.code })
  return j
}`, file: 'klyro.ts' },
    { h: 'Use an AI assistant' },
    { p: 'Point it at [llms.txt](/llms.txt), the full reference in one file, or [llms-full.txt](/llms-full.txt), which adds every page of these docs. These pages work for it too: at the same address where you see this page, an AI assistant gets plain text. To see that yourself, add `.md`, like `/docs/naira-in.md`.' },
    { h: 'What to read next' },
    { cards: [
      { title: 'Webhooks', body: 'Hear about every payment on your server.', to: 'webhooks' },
      { title: 'API reference', body: 'Every route on one page.', to: 'api' },
    ] },
    ],
  },
  {
    slug: 'networks',
    group: 'Start',
    title: 'Networks',
    intro: 'People hold and move money on several chains in one Klyro account. Your app settles in USDC or XLM on Stellar, whichever chain the payer uses. Transfers, swaps and naira orders reach the other networks.',
    blocks: [
    { h: 'What works where' },
    { networks: true, prose: true, head: ['Network', 'What people have there', 'What your app can do'], rows: [
      ['Stellar', 'Their main account, with spending limits, a lock and guardians.', 'Everything in these docs: requests, payouts, the popup and webhooks.'],
      ['Base, Monad', 'A wallet for USDC, USDT and the network’s own coin.', 'Read their balance, swap to or from it, or take a payment through a Klyro ID.'],
      ['Sui', 'A wallet for USDC and SUI.', 'Read their balance, swap to or from it, or take a payment through a Klyro ID.'],
      ['Bitcoin', 'A wallet, on phones that support it.', 'Read their balance, swap to or from it, or take a payment through a Klyro ID.'],
      ['Gno.land', 'A GNOT wallet, on phones that support it.', 'Read their balance. GNOT can’t be converted.'],
      ['Ethereum, Solana, Tron', 'No Klyro wallet of their own.', 'Take a payment through a Klyro ID. It is converted to USDC on Stellar.'],
    ] },
    { p: 'A [transfer](/docs/transfers) sends a coin as it is, wallet to wallet, on 12 networks. No Klyro account is needed.' },
    { h: 'Check what is on now' },
    { p: 'Networks are switched on and off. `GET /networks` lists every network Klyro runs, its coins, and what works there now. `GET /v1/ids/:name/pay` lists what a name takes right now, and [Try it live](/docs/try) shows every network Klyro runs on.' },
    ],
  },
  {
    slug: 'naira-in',
    group: 'Take payments',
    title: 'Naira by bank transfer',
    intro: 'Your user pays naira into a bank account, and the USDC goes to them or to you: each order says which. They stay in your app and never see Klyro.',
    blocks: [
    { h: 'How it goes' },
    { p: 'Verify the person once. Open an order. Show them the bank account and the exact amount. Wait for the webhook, then credit them.' },
    { code: `const { order } = await klyro('POST', '/naira/orders', {
  customerRef: user.id,
  amountNgn: 5000,
  idempotencyKey: \`buy-\${purchase.id}\`,
  settle: { chain: 'sui', asset: 'USDC', address: user.suiAddress },
})

order.payTo.bank           // show these three
order.payTo.accountNumber
order.amountNgn            // the exact amount to send`, file: 'buy.ts' },
    { note: 'Credit your user on the `naira.order.delivered` [webhook](/docs/webhooks), not when the order opens or when they say they paid.' },
    { h: 'Who gets the USDC' },
    { p: 'Every order must say, with `settle`. Give `{ chain, asset, address }` to pay an address, such as your user’s wallet. Give `{ to: "app" }` when the money is yours, such as for credits you sell: it goes to your own settlement address, and your user gets nothing from Klyro.' },
    { note: 'Without `settle` the order is refused with `settle_required`, and no bank account is shown.' },
    { p: 'Check that `order.settle.to`, `chain` and `address` are what you asked for before you show the bank account.' },
    { h: 'Receive it on another network' },
    { p: '`GET /naira/networks` lists what is on offer, such as USDC on Sui, Base or Solana, USDT on Tron, or BTC.' },
    { code: `const { order } = await klyro('POST', '/naira/orders', {
  customerRef: user.id,
  amountNgn: 5000,
  idempotencyKey: \`buy-\${purchase.id}\`,
  settle: { chain: 'base', asset: 'USDC', address: '0x…' },
})`, file: 'buy-on-base.ts' },
    { p: 'USDC on Sui is sent directly, with only the usual fee. Other networks cross a bridge: Klyro adds 0.3%, at least 0.06 USDC, and the bridge takes its own cut. `GET /naira/quote` shows both and what arrives.' },
    { note: '`received` means the money is still crossing. Credit your user at `delivered`, which is sent when it has arrived.' },
    { p: 'Check `settle.asRequested` too. If there is no route when the naira arrives, or the bridge sends the money back, you get USDC at your Stellar settlement address instead and `asRequested` is false.' },
    { p: 'The address can be yours or your user’s. A mistyped one is refused, but money sent to somebody else’s address can’t be brought back. One order can carry up to 1,000 USDC.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /naira/rate', '', 'Naira for each USDC (about 30 seconds old at most), Klyro’s fee, and the smallest and largest order. An order uses the live rate.'],
      ['GET /naira/networks', '', 'Every network and coin an order can be delivered as right now.'],
      ['GET /naira/quote', '?amountNgn, chain, asset, address', 'What would arrive there, and the fees. Nothing is opened.'],
      ['POST /naira/customers', '{ customerRef, firstName, lastName, email, phone, nin }', 'Verifies a person once. Don’t store their NIN.'],
      ['POST /naira/orders', '{ customerRef, amountNgn, idempotencyKey, settle, metadata? }', 'Opens an order. Show payTo and amountNgn exactly as returned.'],
      ['GET /naira/orders/:id', '', 'The order and its status.'],
    ] },
    { h: 'Order status' },
    { p: '`awaiting_payment`, `processing`, `received`, `delivered`, `expired`, `failed`, `refunding`, `refunded`. The USDC has reached you at `delivered`.' },
    { p: 'An `expired` order can still move: a bank transfer sometimes lands late. Klyro keeps checking for 3 days, and you get the usual webhook if it becomes `processing`, `received`, `delivered`, `refunding` or `refunded`.' },
    ],
  },
  {
    slug: 'payment-requests',
    group: 'Take payments',
    title: 'Payment requests',
    intro: 'Ask a Klyro user for USDC or XLM. They confirm with their fingerprint or face.',
    blocks: [
    { h: 'Make a request' },
    { p: 'Send the person to the request’s `url`, or open it in the [popup](/docs/popup).' },
    { code: `const request = await klyro('POST', '/payment-requests', {
  to: 'G…',               // your Stellar address
  asset: 'USDC',
  amount: '12.50',
  memo: 'Order 1042',
  idempotencyKey: 'order-1042',
})

redirect(request.url)     // or open it in the popup`, file: 'checkout.ts' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['POST /payment-requests', '{ to, asset, amount?, memo?, feePaidBy?, idempotencyKey?, metadata? }', 'Makes a request. to is your Stellar address. feePaidBy "payer" adds Klyro’s 0.5% on top; "merchant" takes it from the payment.'],
      ['GET /payment-requests/:id', '', 'The request: status, paidAmount, fee and receivedAmount.'],
      ['GET /payment-requests?paidTx=', '', 'The request a transaction paid, if it was yours.'],
      ['POST /payment-requests/:id/refunds', '{ amount?, idempotencyKey }', 'Pays it back, all or part. You fund the refund.'],
    ] },
    { h: 'Amounts and the fee' },
    { p: '`paidAmount` is what the payer paid, `fee` is Klyro’s 0.5%, and `receivedAmount` is what reached you. Book `receivedAmount`; don’t work out the fee yourself.' },
    { h: 'Match a payment' },
    { p: 'Use the request’s `id` or `paidTx`. Payments from Klyro accounts carry no on-chain memo. Need an ID on the chain? Use a G address in `to` and set a numeric `memoId`.' },
    ],
  },
  {
    slug: 'schedules',
    group: 'Take payments',
    title: 'Schedules',
    intro: 'Take the same payment every week, day or hour. The person approves once.',
    blocks: [
    { h: 'How it works' },
    { p: 'Your server proposes a schedule. The person sees the amount, how often and the total in the Klyro popup, and approves. Klyro then sends each payment on time and tells you.' },
    { code: `// Your server
const { schedule } = await klyro('POST', '/schedules', {
  to: yourStellarAddress,
  asset: 'USDC',
  amount: '5',
  everySecs: 7 * 86400,
  payments: 4,
  label: 'Gym, weekly',
  idempotencyKey: \`plan-\${plan.id}\`,
})

// In the browser
await klyro.approveSchedule(schedule.id)`, file: 'schedule.ts' },
    { note: 'It can only pay `to`, and never more than `schedule.total`. The account’s contract holds it to that.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['POST /schedules', '{ to, asset, amount, everySecs, payments, label, idempotencyKey, customerRef?, metadata? }', 'Proposes one. It waits a day for approval.'],
      ['GET /schedules/:id', '', 'Its status, and what it has paid.'],
      ['GET /schedules', '?customerRef=&before=&limit=', 'Newest first, 100 at a time.'],
      ['POST /schedules/:id/cancel', '', 'Stops it. No more payments go out.'],
    ] },
    { h: 'Limits' },
    { p: 'At most 29 days from the first payment to the last, and at least an hour apart. For longer, propose a new one when this ends.' },
    { h: 'When a payment fails' },
    { p: 'Usually there isn’t enough money in the account. You get `schedule.failed`, and Klyro tries again every hour until it goes through or the approval ends. The next payment keeps its own day. If Stellar doesn’t answer, Klyro checks whether the payment went out before trying again, so `schedule.paid` can come some minutes late. The person can stop a schedule in Klyro at any time; you then get `schedule.cancelled`.' },
    { h: 'Fees' },
    { p: 'You receive the full amount. The person pays 0.01 USDC for each payment, added to the next thing they approve. The popup says so.' },
    { h: 'Status' },
    { p: '`awaiting_approval`, `active`, `completed`, `cancelled`, `expired`.' },
    ],
  },
  {
    slug: 'receives',
    group: 'Take payments',
    title: 'Any coin, to your wallet',
    intro: 'Ask for MON, SOL, USDT or another listed coin. It goes straight to your own address, and you hear when it is final.',
    blocks: [
    { h: 'How it works' },
    { p: 'Open a request. The person pays from their own wallet. You tell Klyro which transaction it was, and Klyro checks it on the chain. Klyro never holds the money and takes no fee.' },
    { code: `const { receive } = await klyro('POST', '/receives', {
  chain: 'monad',
  asset: 'MON',
  amount: '1.5',
  address: yourMonadAddress,
  payer: theirMonadAddress,        // when you know it
  idempotencyKey: \`order-\${order.id}\`,
})

// They pay. If their wallet is connected to your app, POST /transfers gives them the transaction to sign.
await klyro('POST', \`/receives/\${receive.id}/paid\`, { txHash })

// Then wait for the receive.paid webhook, and fulfil the order`, file: 'receive.ts' },
    { tone: 'warn', note: 'Name `payer` whenever you can, or use a new address for each order. Anyone can copy a hash from the chain and claim it as theirs.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['POST /receives', '{ chain, asset, amount, address, payer?, expiresInSecs?, idempotencyKey, customerRef?, metadata? }', 'Opens a request. It lasts a day unless you say.'],
      ['POST /receives/:id/paid', '{ txHash }', 'Names the transaction that paid.'],
      ['GET /receives/:id', '', 'The request and its status.'],
      ['GET /receives', '?customerRef=&before=&limit=', 'Newest first, 100 at a time.'],
      ['POST /receives/:id/cancel', '', 'Stops one nobody has paid.'],
    ] },
    { h: 'What counts as paid' },
    { p: 'One final transaction, made after you opened the request, that brought at least `amount` to `address`, from `payer` if you named one. Each payment counts for one request. If it doesn’t match, you get `receive.rejected` with the reason in `error`, and can name another.' },
    { h: 'Status and time' },
    { p: '`awaiting_payment`, `confirming`, `paid`, `expired`, `cancelled`. Most networks are final in seconds. Ethereum and the networks that settle on it take about 15 to 20 minutes.' },
    { h: 'Paid late' },
    { p: 'An expired request can still become `paid`, because the money has reached you. Compare `paidAt` with `expiresAt`. A cancelled one can’t.' },
    { h: 'What it can’t see' },
    { p: 'Klyro doesn’t look for payments by itself: you need the hash. On EVM networks, a network’s own coin sent through a contract, as some exchanges and smart wallets do, can’t be matched. Tokens such as USDC can.' },
    { h: 'Refunds' },
    { p: 'The money is in your wallet, so you send it back, with a [transfer](/docs/transfers) if you like.' },
    ],
  },
  {
    slug: 'klyro-id',
    group: 'Take payments',
    title: 'From other chains, by Klyro ID',
    intro: 'A Klyro ID, like victor@klyro, takes payments from any wallet, with no Klyro account.',
    blocks: [
    { h: 'Link to the payment page' },
    { p: 'Send people to `https://klyro.usestakesync.xyz/pay/victor`. They pick a coin and network and get an address. When the name has exactly 12 characters, write `/pay/@name`.' },
    { h: 'Build your own screen' },
    { p: 'These routes need no key and work from any website.' },
    { code: `const API = 'https://api.klyro.usestakesync.xyz'

const id = await fetch(API + '/v1/ids/victor/pay').then((r) => r.json())
id.networks   // where victor@klyro takes payments now

// Or link to the ready-made page
'https://klyro.usestakesync.xyz/pay/victor'`, file: 'pay-id.ts' },
    { head: ['Route', 'Returns', 'What it does'], rows: [
      ['GET /v1/ids/:name/pay', '{ id, name, networks, convert }', 'Where the ID takes money now.'],
      ['GET /v1/ids/:name/pay/:network', '{ address, networkName, assets, deposit }', 'The address to pay. Ask again for each payment: it can change.'],
      ['GET /v1/federation', '{ account_id, memo_type, memo }', 'Stellar federation, for name*klyro.usestakesync.xyz.'],
    ] },
    { note: 'Ask for the address again for each payment. It can change.' },
    { h: 'Coins that get converted' },
    { p: 'Coins on networks the person has no Klyro wallet on are converted on the payment page. They arrive as USDC on Stellar, minus a fee the payer sees first.' },
    ],
  },
  {
    slug: 'naira-out',
    group: 'Send money',
    title: 'Naira to a bank account',
    intro: 'Pay naira into a Nigerian bank account, from USDC on Stellar or from any supported coin on any supported network.',
    blocks: [
    { h: 'Make a payout' },
    { p: 'Check the account holder’s name first and show it. Then open the payout and fund it.' },
    { code: `const { payout, deposit } = await klyro('POST', '/naira/payouts', {
  bankCode, accountNumber,
  amountNgn: 20000,
  idempotencyKey: \`withdrawal-\${w.id}\`,
})

// Send USDC on Stellar to fund it
deposit.address
deposit.memo      // as an ID memo
deposit.amount`, file: 'payout.ts' },
    { note: 'Send exactly `deposit.amount`, with `deposit.memo`, before `deposit.expiresAt`. If a funded payout fails, you get it all back, fee included.' },
    { h: 'Cash out any coin' },
    { p: 'Your user picks the chain, the coin and the amount. Send them as `from` instead of `amountNgn`. Klyro swaps the coin and pays the bank.' },
    { code: `const from = { chain: 'base', asset: 'USDC', amount: '20', refundTo: '0x…' }

// Show this first: quote.expectedNgn, quote.minNgn
const { quote } = await klyro('POST', '/naira/payouts/quote', { from })

const { payout, deposit } = await klyro('POST', '/naira/payouts', {
  bankCode, accountNumber, from,
  idempotencyKey: \`withdrawal-\${w.id}\`,
})

// One payment, on deposit.chain
deposit.address
deposit.memo      // only when it is not null
deposit.amount`, file: 'cash-out.ts' },
    { p: 'The naira is fixed when the swap finishes, at the rate of that moment. Until then the amounts are estimates. Read the coins you can offer from `GET /naira/payouts/networks`; any other answers `400 unsupported_asset`, with what is supported.' },
    { note: 'If the swap fails, the coin goes back to `refundTo`. If the bank payout fails after that, its USDC goes to your settlement address: pass it on to your user.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /naira/banks', '', 'Banks and their codes.'],
      ['POST /naira/verify-bank', '{ bankCode, accountNumber }', 'The account holder’s name. Show it before you pay.'],
      ['POST /naira/payouts', '{ bankCode, accountNumber, amountNgn or from, idempotencyKey }', 'Returns the payout, and the deposit that funds it.'],
      ['GET /naira/payouts/networks', '', 'Every coin a payout can be paid with.'],
      ['POST /naira/payouts/quote', '{ from }', 'What a coin would pay into the bank. Opens nothing.'],
      ['POST /naira/payouts/:id/cancel', '', 'Calls off a payout whose coin was not sent. Only with from.'],
      ['GET /naira/payouts/:id', '', 'The payout and its status.'],
    ] },
    { h: 'Payout status' },
    { p: '`awaiting_deposit`, `converting` (the coin is being swapped), `deposited`, `processing`, `success`, `refund_due`, `refunding`, `refunded`, `failed`, `expired`. The naira is in the bank at `success`.' },
    { note: 'Opening a payout does not pay it: send the deposit before `deposit.expiresAt`. Once a payout has expired, its `idempotencyKey` answers `409 payout_expired`. Try again with a new key, and never pay the old address.' },
    ],
  },
  {
    slug: 'klyro-payouts',
    group: 'Send money',
    title: 'Pay a Klyro user',
    intro: 'Send winnings, withdrawals or refunds to someone’s Klyro account, by address or name.',
    blocks: [
    { h: 'Make a payout' },
    { code: `const { payout, deposit } = await klyro('POST', '/payouts/klyro', {
  to: 'victor@klyro',
  asset: 'USDC',
  amount: '10',
  idempotencyKey: \`prize-\${game.id}\`,
})`, file: 'winnings.ts' },
    { p: 'Send `deposit.amount` to `deposit.address` with `deposit.memo` within 24 hours. Klyro then delivers it, usually within a minute.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /accounts/:addressOrUsername', '', 'Whether it is a Klyro account, and if it can receive USDC and XLM.'],
      ['POST /payouts/klyro', '{ to, asset, amount, idempotencyKey }', 'Returns the payout, and the deposit that funds it.'],
      ['GET /payouts/klyro/:id', '', 'The payout and its status.'],
    ] },
    { h: 'Payout status' },
    { p: '`awaiting_deposit`, `delivering`, `delivered`, `failed`, `expired`. A deposit that is too small, late or the wrong coin is sent back.' },
    ],
  },
  {
    slug: 'transfers',
    group: 'Send money',
    title: 'Transfers',
    intro: 'Send one coin on its own network, such as MON to MON.',
    blocks: [
    { h: 'How it works' },
    { p: 'You say which coin, how much, who sends and who receives. Klyro checks it and returns an unsigned transaction. The sender’s own wallet signs it and pays the network fee. Klyro never holds the money and adds no fee.' },
    { code: `const { transfer } = await klyro('POST', '/transfers', {
  chain: 'monad',
  asset: 'MON',
  amount: '1.5',
  sender: theirMonadAddress,
  recipient: yourMonadAddress,
})

// In the browser, for an EVM network
const { to, data, value, chainId } = transfer.tx   // switch the wallet to chainId first
const hash = await ethereum.request({
  method: 'eth_sendTransaction',
  params: [{ from: transfer.sender, to, data, value: '0x' + BigInt(value).toString(16) }],
})`, file: 'transfer.ts' },
    { tone: 'warn', note: 'A transfer can’t be undone. Show the full recipient address and get a yes before anyone signs.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /transfers/assets', '', 'Every coin and network.'],
      ['POST /transfers', '{ chain, asset, amount, sender, recipient }', 'The unsigned transaction.'],
      ['GET /transfers/:chain/:txHash', '', 'What a transaction did, and who received what.'],
    ] },
    { h: 'Check what it did' },
    { p: '`GET /transfers/:chain/:txHash` gives its `state`, whether it is `final`, and who `received` and `sent` what. To be paid for an order, open a [receive request](/docs/receives): it checks all of that and tells you.' },
    { p: 'There are no webhooks for transfers: keep the hash and ask again. `waiting` means the network does not show it yet. It is never proof that nothing was sent, so don’t send again because of it.' },
    { h: 'Networks' },
    { p: 'Monad, Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche, BNB Chain, Injective, Solana, Sui and Stellar. Each has its own coin and USDC, and most have USDT.' },
    { h: 'From a Klyro account' },
    { p: 'A Klyro account can receive, but sends from the Klyro app or popup. A Klyro ID works as `recipient` if its owner takes payments on that network.' },
    { h: 'Prepare it just before signing' },
    { p: 'A Solana transfer must be signed within about a minute, a Stellar one within 10. Don’t send an `Idempotency-Key` header here: it would give back an old transaction. Two signed transfers are two payments.' },
    { h: 'Another coin or network' },
    { p: 'Use a [swap](/docs/swaps).' },
    ],
  },
  {
    slug: 'swaps',
    group: 'Send money',
    title: 'Swaps',
    intro: 'Turn one coin into another, on the same network or a different one.',
    blocks: [
    { h: 'How it works' },
    { p: 'You open a swap. Your user pays its deposit address from any wallet. The coin they want arrives at the address you gave.' },
    { code: `const { swap } = await klyro('POST', '/swaps', {
  from: { chain: 'monad', asset: 'MON' },
  to: { chain: 'sol', asset: 'SOL', address: theirSolanaAddress },
  amount: '1000',
  refundTo: theirMonadAddress,
  idempotencyKey: \`swap-\${s.id}\`,
})

// Show these. The user pays from their own wallet
swap.deposit.address
swap.deposit.memo     // always set on Stellar; null on most networks
swap.deposit.amount`, file: 'swap.ts' },
    { note: 'When `deposit.memo` is set, the payment must include it. Without it the money can be lost.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /networks', '', 'Every network, its coins and contracts, and what works there now.'],
      ['GET /swaps/assets', '', 'Every coin and network. Any can be either side.'],
      ['POST /swaps/quote', '{ from, to, amount, refundTo, slippageBps? }', 'The price. Opens nothing.'],
      ['POST /swaps', 'The same, plus { idempotencyKey, customerRef?, metadata? }', 'Opens the swap and returns the deposit address.'],
      ['GET /swaps/:id', '', 'The swap and its status.'],
      ['GET /swaps', '?customerRef=&before=&limit=', 'Newest first, 100 at a time.'],
      ['POST /swaps/:id/deposit', '{ txHash }', 'Optional. Names the payment, so it need not be looked for.'],
      ['POST /swaps/:id/cancel', '', 'Stops a swap nobody has paid.'],
    ] },
    { h: 'If it can’t finish' },
    { p: 'The coins go back to `refundTo`, less the network’s fee. Use the person’s own address, never an exchange’s. A payment sent after a swap expired or was cancelled is still swapped or refunded, and you hear about it.' },
    { h: 'Into a Klyro account' },
    { p: 'Your user has a Klyro account? Send any coin from another network and it lands as USDC in their balance. They need no trustline. To pay them on another network, put their Klyro ID there: it works if they let anyone pay them on it.' },
    { code: `to: { chain: 'stellar', asset: 'USDC', address: 'ada' }   // a Klyro ID, or their C… address`, file: 'swap.ts' },
    { h: 'Out of a Klyro account' },
    { p: 'Your user can also pay from their Klyro balance. Put their account in `refundTo`. There is no deposit address: they approve `swap.pay` in the popup, and Klyro does the rest.' },
    { code: `const { swap } = await klyro('POST', '/swaps', {
  from: { chain: 'stellar', asset: 'USDC' },
  to: { chain: 'monad', asset: 'MON', address: theirMonadAddress },
  amount: '25',
  refundTo: 'ada',              // their Klyro ID, or their C… address
  idempotencyKey: \`swap-\${s.id}\`,
})

// In the browser. They see swap.pay.amount, with the fee in it
await klyro.pay(swap.pay.requestId)`, file: 'swap.ts' },
    { h: 'Other Stellar accounts' },
    { p: 'They must start with G and already exist. To receive USDC, they need the USDC trustline.' },
    { h: 'Status and time' },
    { p: '`awaiting_deposit`, `processing`, `incomplete`, `completed`, `refunded`, `failed`, `expired`, `cancelled`. The coin has arrived at `completed`. Show people `likelySecs` from the quote: most swaps take 2 to 4 minutes, and 20 to 60 with Bitcoin. `timeEstimateSecs` is the network’s own figure, and it leaves out most of the wait.' },
    { h: 'Fees' },
    { p: 'The swap network’s cost is already in the quote: compare `from.usd` with `to.usd`. Klyro takes nothing, except a small fee into or out of a Klyro account. Into one, it is `klyroFeeUsdc`, already taken off the amounts you see. Out of one, it is `pay.fee`, added to what they pay.' },
    ],
  },
  {
    slug: 'bills',
    group: 'Send money',
    title: 'Bills',
    intro: 'Sell airtime and other bills in your app. You pay in USDC, and the person gets their top-up.',
    blocks: [
    { h: 'How it works' },
    { p: 'You open a bill. It comes back with two ways to pay it, and the first one paid counts. Then Klyro buys it.' },
    { code: `const { bill, pay, deposit } = await klyro('POST', '/bills', {
  productId: 'mtn',            // from GET /bills/products
  customerId: '08031234567',
  amountNgn: 1000,
  customerRef: user.id,
  idempotencyKey: \`bill-\${order.id}\`,
})`, file: 'bill.ts' },
    { h: 'Ways to pay' },
    { prose: true, head: ['Way', 'Who pays', 'How'], rows: [
      ['pay', 'Your user, from their Klyro account', 'Open klyro.pay(pay.requestId), or send them to pay.url. Klyro adds no fee.'],
      ['deposit', 'You, from your own Stellar wallet', 'Send deposit.amount in USDC to deposit.address with deposit.memo. Klyro’s 0.5% is in it.'],
    ] },
    { note: 'Send the memo with a deposit. Without it, nothing links the money to the bill.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /bills/products', '?category=', 'What can be bought, and the naira rate.'],
      ['POST /bills/verify', '{ productId, customerId }', 'The name on a meter or smartcard. Show it first.'],
      ['POST /bills', '{ productId, customerId, amountNgn?, idempotencyKey, customerRef?, metadata? }', 'Opens the bill for 30 minutes.'],
      ['GET /bills/:id', '', 'The bill and its status.'],
      ['GET /bills', '?customerRef=&before=&limit=', 'Newest first, 100 at a time.'],
      ['POST /bills/:id/cancel', '', 'Stops a bill nobody has paid.'],
    ] },
    { h: 'What you can sell' },
    { p: 'The categories are `airtime`, `data`, `electricity` and `cable`. Today only airtime has products: ₦100 to ₦50,000 on MTN, Airtel, Glo and 9mobile. An empty list means a category isn’t on yet.' },
    { p: 'When `needsCustomer` is true, `customerRef` must be a person you verified with [POST /naira/customers](/docs/naira-in).' },
    { h: 'Status' },
    { p: '`awaiting_payment`, `processing`, `delivered`, `refunding`, `refunded`, `expired`, `cancelled`. If the provider fails, all of it goes back: to the account that paid, or for a deposit to your settlement address, fee included.' },
    ],
  },
  {
    slug: 'bridge',
    group: 'Send money',
    title: 'Move USDC between chains',
    intro: 'From any wallet to any other, on 30 networks. No API key.',
    blocks: [
    { h: 'How it works' },
    { p: 'Klyro prices the transfer and hands you unsigned transactions. The person’s own wallet signs them. Klyro never holds the money and adds no fee.' },
    { code: `import { KlyroBridge } from '@klyro/sdk/bridge'

const bridge = new KlyroBridge()
const ask = { from: 'base', to: 'solana', amount: '25', recipient }

const quote = await bridge.quote(ask)
quote.fees.total      // show this
quote.recipientGets   // and this

const transfer = await bridge.prepare({ ...ask, sender, maxFee: quote.fees.total })
for (const step of transfer.steps) await sendWithTheirWallet(step.tx)`, file: 'bridge.ts' },
    { tone: 'warn', note: 'A transfer can’t be undone. Show the full recipient address and get a yes before anyone signs.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /v1/bridge/routes', '', 'Every pair of networks, live.'],
      ['POST /v1/bridge/quote', '{ from, to, amount, speed?, recipient?, sender? }', 'The price. Opens nothing.'],
      ['POST /v1/bridge/transfers', '{ from, to, amount, sender, recipient, speed?, maxFee? }', 'The unsigned transactions, in order.'],
      ['GET /v1/bridge/transfers/:from/:id', '', 'Where it is.'],
      ['POST /v1/bridge/transfers/:from/:id/claim', '{ payer? }', 'The last step, when one is needed.'],
    ] },
    { h: 'Which networks' },
    { p: 'Ethereum, Base, Arbitrum, Optimism, Polygon, Avalanche, Monad and 18 more EVM networks, plus Stellar, Solana, Sui, Aptos and BNB Chain. Circle moves native USDC where it can. NEAR Intents covers BNB Chain and transfers into Aptos.' },
    { h: 'Follow it' },
    { p: 'Use the network it left and the hash of the `burn` transaction. When `follow.id` is set, use `follow.from` and `follow.id` instead. It has arrived at `delivered`.' },
    { h: 'When there is a last step' },
    { p: 'Nobody delivers into Stellar, Sui, Injective and two other networks for you. Those transfers stop at `claimable`. Call `claim`, and anyone can sign that step: the money only goes to the recipient. Prefer another network if your user can’t pay a network fee there.' },
    { h: 'From Stellar' },
    { p: 'The first transfer has `again: true`. Send the approval, wait for it to land, then prepare again. A Klyro account can receive, but sends from the Klyro app.' },
    { h: 'Fees' },
    { p: 'The delivery cost comes out of the amount and is in the quote. It was about 0.05 to 0.12 USDC to most networks in December 2026. The sender also pays their own network’s fee.' },
    ],
  },
  {
    slug: 'popup',
    group: 'In your app',
    title: 'The Klyro popup',
    intro: 'Open Klyro in a popup and the person confirms there. Your page never sees a key.',
    blocks: [
    { h: 'Open it' },
    { p: 'It only answers websites you register for your app in the console. Someone with no account can make one in the popup.' },
    { code: `const KLYRO = 'https://klyro.usestakesync.xyz'

function klyroPopup(appId, request) {
  const popup = window.open(KLYRO + '/connect?app=' + appId, 'klyro', 'popup,width=440,height=680')
  if (!popup) return Promise.reject(new Error('popup_blocked'))
  return new Promise((resolve, reject) => {
    const done = (f) => {
      window.removeEventListener('message', onMessage)
      clearInterval(watch)
      f()
    }
    const onMessage = (e) => {
      if (e.origin !== KLYRO || e.source !== popup) return
      if (e.data?.type === 'klyro:ready') popup.postMessage({ type: 'klyro:request', ...request }, KLYRO)
      if (e.data?.type === 'klyro:result') done(() => (e.data.error ? reject(e.data.error) : resolve(e.data.result)))
    }
    // Closed without an answer
    const watch = setInterval(() => popup.closed && done(() => reject(new Error('cancelled'))), 500)
    window.addEventListener('message', onMessage)
  })
}

const { hash } = await klyroPopup('app_…', { action: 'pay', requestId })`, file: 'popup.ts' },
    { note: 'Open it straight from a click, before any `await`, or the browser blocks it.' },
    { h: 'Actions' },
    { head: ['Action', 'Result', 'What it does'], rows: [
      ['connect', '{ address, network }', 'Asks to share their account address.'],
      ['pay', '{ hash, address, requestId }', 'Pays a payment request your server made.'],
      ['sign', '{ address, message, publicKey, assertion }', 'Signs a message, such as a login.'],
      ['session', '{ address, expiresAt }', 'Lets a key your app holds spend up to a limit, for some hours.'],
      ['cashout', '{ status, orderId }', 'Opens their own cash-out to a bank.'],
      ['schedule', '{ address, scheduleId }', 'Approves a schedule your server proposed.'],
      ['share', '{ address }', 'Lets your server see their Stellar balance and payments. With networks: true, every network.'],
    ] },
    { h: 'Errors' },
    { p: '`declined`: the person said no. `cancelled`: they closed the window. `popup_blocked`: it was not opened from a click.' },
    ],
  },
  {
    slug: 'accounts',
    group: 'In your app',
    title: 'Balance and history',
    intro: 'See a person’s Klyro balance and payments, once they agree.',
    blocks: [
    { h: 'Ask first' },
    { p: 'Open the popup. The person agrees with their fingerprint or face, and can take it back in Klyro at any time. Until they agree, the calls answer `403 not_shared`.' },
    { code: `// In the browser
const { address } = await klyro.shareAccount()

// Your server
await klyro('GET', \`/accounts/\${address}/balance\`)
// { address, balances: { USDC: '12.5', XLM: '3' } }`, file: 'account.ts' },
    { h: 'Every network' },
    { p: 'Agreeing covers Stellar. To see a person’s address and balance on Bitcoin, Solana, Base and the rest, ask for that: the popup says so in plain words. Until they agree, the call answers `403 networks_not_shared`.' },
    { code: `await klyro.shareAccount({ networks: true })

// Your server
await klyro('GET', \`/accounts/\${address}/networks\`)
// { address, items: [{ id: 'base', name: 'Base', address: '0x…', balances: { USDC: '5' } }, …] }`, file: 'networks.ts' },
    { p: '`balances` is null when they have no account there yet or the network did not answer. Don’t show that as zero.' },
    { h: 'Routes' },
    { head: ['Route', 'Send', 'What it does'], rows: [
      ['GET /accounts/:address/balance', '', 'USDC and XLM. Takes an address or a Klyro ID.'],
      ['GET /accounts/:address/networks', '', 'Address and balance on every network. Needs shareAccount({ networks: true }).'],
      ['GET /accounts/:address/history', '?before=&limit=', 'Payments in and out, newest first, up to 100 at a time.'],
    ] },
    { h: 'What you see' },
    { p: 'Each payment has `hash`, `direction`, `asset`, `amount`, `counterparty` and `at`. You never see names, notes, bills or bank details. For the next page, send back the `before` you were given; null means there is no more.' },
    ],
  },
  {
    slug: 'webhooks',
    group: 'Run it',
    title: 'Webhooks',
    intro: 'Klyro calls your server when money moves.',
    blocks: [
    { h: 'Set it up' },
    { p: 'Add an https address for your app in the console. Each call holds `{ event, data, sentAt }`. Answer with a 2xx within 10 seconds.' },
    { p: 'If your server doesn’t, Klyro keeps trying for about three days and emails you. The console shows what was sent and why it failed, and can send it again. A webhook can come twice, late or out of order: handle each status of an order once, and never move an order back.' },
    { h: 'Events' },
    { prose: true, head: ['Event', 'When', 'What to do'], rows: [
      ['naira.order.delivered', 'The USDC has reached you', 'Credit the user, once for each data.id.'],
      ['payment.confirmed', 'A payment request was paid', 'Fulfil the order. Book receivedAmount.'],
      ['payment.refunded', 'A refund was delivered', 'Update the order.'],
      ['naira.payout.<status>', 'A bank payout changed', 'success means the naira is in the bank.'],
      ['klyro.payout.<status>', 'A payout to a Klyro user changed', 'delivered means done.'],
      ['cashout.<status>', 'A cash-out from your popup changed', 'Tell the user when it lands.'],
      ['swap.<status>', 'A swap changed', 'completed means the coin has arrived. refunded means it went back.'],
      ['bill.<status>', 'A bill changed', 'delivered means done, with the meter token if there is one.'],
      ['receive.<event>', 'paid, rejected, expired or cancelled', 'Fulfil the order on paid, once for each data.id.'],
      ['schedule.<event>', 'approved, paid, failed, completed, cancelled or expired', 'Book each paid by its lastTx.'],
    ] },
    { h: 'Check the signature' },
    { p: 'Do this against the raw body, before you parse it. The secret is in the console.' },
    { code: `import { createHmac, timingSafeEqual } from 'node:crypto'

// header: X-Klyro-Signature, "t=<seconds>,v1=<hex>"
export function verify(rawBody, header, secret) {
  if (!header) return false
  const p = Object.fromEntries(header.split(',').map((x) => x.split('=')))
  const t = Number(p.t)
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false
  const want = Buffer.from(createHmac('sha256', secret).update(t + '.' + rawBody).digest('hex'))
  const got = Buffer.from(p.v1 ?? '')
  return want.length === got.length && timingSafeEqual(want, got)
}`, file: 'webhook.ts' },
    ],
  },
  {
    slug: 'errors',
    tab: 'api',
    group: 'API reference',
    title: 'Errors, limits and fees',
    intro: 'What comes back when a call fails, how often you can call, and what it costs.',
    blocks: [
    { h: 'Errors' },
    { p: 'Every error is `{ error, code }`. Show `error` to people and branch on `code`, which never changes.' },
    { head: ['Code', 'Status', 'Means'], rows: [
      ['invalid_request', '400', 'The body or query is wrong. error says which field.'],
      ['customer_not_verified', '400', 'Verify the person first.'],
      ['bad_address', '400', 'An address is wrong, or can’t be paid there. error says which.'],
      ['unsupported_asset', '400', 'That coin isn’t available on that network right now.'],
      ['insufficient_balance', '400', 'The sender has too little of the coin, or of the network’s own for its fee.'],
      ['transaction_rejected', '400', 'The network would refuse the transaction. error says why.'],
      ['unauthorized', '401', 'The API key is missing, unknown or revoked.'],
      ['not_shared', '403', 'The owner hasn’t shared that account with your app.'],
      ['networks_not_shared', '403', 'The owner shared Stellar only. Ask again with networks: true.'],
      ['not_cancellable', '409', 'It was already paid or closed.'],
      ['payment_used', '409', 'That transaction already counts for another request.'],
      ['not_klyro', '404', 'That address or name isn’t a Klyro account.'],
      ['veil_rate_limited', '429', 'Too many calls. Wait for Retry-After.'],
      ['chain_paused', '503', 'Klyro has paused that network for now.'],
      ['naira_off', '503', 'Naira is off right now.'],
    ] },
    { h: 'Retry safely' },
    { p: 'Retry with the same `idempotencyKey` and you get the same order back, not a second one.' },
    { h: 'Lists' },
    { p: 'Lists come newest first with a `before`. Send it back as `before` for the next page; null means there is no more. `limit` is 1 to 100.' },
    { h: 'Limits' },
    { p: '600 calls a minute for each app. Naira payouts are ₦1,000 to ₦500,000 each. For naira orders, read `minNgn` and `maxNgn` from `/naira/rate`; the naira provider also refuses an order above 1,000 USDC. [llms.txt](/llms.txt) lists the limit on each route.' },
    { h: 'Fees' },
    { p: 'Klyro takes 0.5%, from inside each payment: payment requests, naira in, and naira out (at most 5 USDC). Transfers and receive requests have no Klyro fee. Calls are free, and there is nothing to top up. Read the naira fee from `feeBps` on `/naira/rate`: it can change.' },
    ],
  },
  {
    slug: 'try',
    tab: 'api',
    group: 'API reference',
    title: 'Try it live',
    intro: 'Each button reads from the live API. None needs a key, and none moves money.',
    blocks: [
    { live: true },
    ],
  },
]

const REQUEST = 'https://api.klyro.usestakesync.xyz/v1/connect/payment-requests'

const SDKS: DocPage = {
  slug: 'sdks',
  tab: 'sdk',
  group: 'SDKs',
  title: 'Use any language',
  intro: 'The API is plain HTTP with JSON, so any language can call it today. SDKs for seven are ready to read.',
  blocks: [
    { tone: 'warn', note: 'The SDKs are not on npm, PyPI or any other registry yet. Don’t install one that says it is official. This page will say when they are.' },
    { p: 'Read the source on GitHub: [TypeScript](https://github.com/Kingvic300/KLYRO/tree/main/sdk), and [Python, Java, Go, PHP, Ruby and .NET](https://github.com/Kingvic300/KLYRO/tree/main/sdks).' },
    { h: 'Call it directly' },
    { p: 'The same payment request in four languages. Run it on your server, where your key is.' },
    { tabs: [
      { label: 'cURL', code: `curl -X POST ${REQUEST} \\
  -H "x-klyro-key: $KLYRO_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{ "to": "G...", "asset": "USDC", "amount": "12.50", "idempotencyKey": "order-1042" }'` },
      { label: 'TypeScript', code: `const r = await fetch('${REQUEST}', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-klyro-key': process.env.KLYRO_API_KEY! },
  body: JSON.stringify({ to: 'G...', asset: 'USDC', amount: '12.50', idempotencyKey: 'order-1042' }),
})
const request = await r.json()
request.url // send the payer here` },
      { label: 'Python', code: `import os, requests

r = requests.post(
    "${REQUEST}",
    headers={"x-klyro-key": os.environ["KLYRO_API_KEY"]},
    json={"to": "G...", "asset": "USDC", "amount": "12.50", "idempotencyKey": "order-1042"},
    timeout=30,
)
r.raise_for_status()
print(r.json()["url"])` },
      { label: 'Go', code: `body := strings.NewReader(\`{"to":"G...","asset":"USDC","amount":"12.50","idempotencyKey":"order-1042"}\`)
req, err := http.NewRequest("POST", "${REQUEST}", body)
if err != nil {
	return err
}
req.Header.Set("content-type", "application/json")
req.Header.Set("x-klyro-key", os.Getenv("KLYRO_API_KEY"))
res, err := http.DefaultClient.Do(req)` },
    ] },
    { h: 'Let an AI assistant write it' },
    { p: 'Give your assistant this prompt. [llms.txt](/llms.txt) holds every route, status and error code.' },
    { code: `Read https://klyro.usestakesync.xyz/llms.txt.
Add Klyro payment requests to my checkout, and a webhook that
checks the signature before it marks an order as paid.
Read the API key from KLYRO_API_KEY. Never put it in the browser.`, file: 'prompt' },
    { p: 'Not sure what you need? Let it ask you first.' },
    { code: `Read https://klyro.usestakesync.xyz/llms.txt.
Ask me what I want to integrate, then tell me what you will build
before you write any code.`, file: 'prompt' },
    { h: 'If a call times out' },
    { p: 'Send it again with the same `idempotencyKey`. You get the first result back, not a second payment.' },
  ],
}

const MCP: DocPage = {
  slug: 'mcp',
  tab: 'sdk',
  group: 'SDKs',
  title: 'AI agents (MCP)',
  intro: 'Give an AI agent Klyro’s prices, transfers and docs. It can’t sign or spend.',
  blocks: [
    { h: 'Connect' },
    { p: 'Add this address to any agent that speaks MCP over HTTP. There is no key.' },
    { code: `https://api.klyro.usestakesync.xyz/mcp`, file: 'address' },
    { code: `claude mcp add --transport http klyro https://api.klyro.usestakesync.xyz/mcp`, file: 'Claude Code' },
    { h: 'What it can do' },
    { head: ['Tool', 'Give it', 'What it does'], rows: [
      ['list_bridge_routes', 'from?, to?', 'Which networks USDC can move between.'],
      ['quote_bridge', 'from, to, amount', 'The price, and what arrives.'],
      ['prepare_bridge_transfer', 'from, to, amount, sender, recipient', 'Unsigned transactions for the person’s own wallet.'],
      ['get_bridge_status', 'from, txHash', 'Where a transfer is.'],
      ['get_bridge_claim', 'from, txHash, payer?', 'The unsigned last step, when one is needed.'],
      ['get_naira_rate', '', 'Naira for one USDC, now.'],
      ['lookup_klyro_id', 'name', 'Who holds a Klyro ID.'],
      ['list_swap_assets', 'chain?', 'Coins that can be swapped.'],
      ['read_docs', 'page', 'One page of these docs.'],
    ] },
    { h: 'What it can’t do' },
    { p: 'It can’t sign, send or spend. A prepared transfer does nothing until the owner of the wallet approves it.' },
    { tone: 'warn', note: 'Agents can be fooled by text on a page. Check the recipient address yourself before you sign.' },
  ],
}

const HELP: DocPage = {
  slug: 'help',
  tab: 'help',
  group: 'Help',
  title: 'Get help',
  intro: 'Where to look when something fails, and how to reach us.',
  blocks: [
    { h: 'Look here first' },
    { cards: [
      { title: 'Error codes', body: 'What each code means and what to do.', to: 'errors' },
      { title: 'Try it live', body: 'See if the API answers, and which networks are on.', to: 'try' },
      { title: 'Changelog', body: 'What changed, and when.', to: '/changelog' },
      { title: 'Request access', body: 'You need an invite before you can make a key.', to: '/developers/apply' },
    ] },
    { h: 'Report a problem' },
    { p: 'Open an issue on [GitHub](https://github.com/Kingvic300/KLYRO/issues). Say which route you called, the time, and the `code` you got back.' },
    { tone: 'warn', note: 'Issues are public. Never post an API key, a webhook secret, or anything about your users.' },
    { h: 'If a payment looks stuck' },
    { p: 'Read its status first: `GET /payment-requests/:id`, `/naira/orders/:id`, `/naira/payouts/:id` or `/payouts/klyro/:id`. A payment that failed after you funded it is sent back.' },
  ],
}

/** Every route, taken from the guides so the two cannot disagree. */
const API: DocPage = {
  slug: 'api',
  tab: 'api',
  group: 'API reference',
  title: 'All routes',
  intro: 'Every route in the API, with a link to the guide that explains it.',
  blocks: [
    { p: 'Routes are under `https://api.klyro.usestakesync.xyz/v1/connect`, with your key in `x-klyro-key`. Routes that start with `/v1` are under `https://api.klyro.usestakesync.xyz`, and need no key.' },
    ...GUIDES.flatMap((d): Block[] => {
      const table = d.blocks.find((b) => 'rows' in b && b.head[0] === 'Route')
      return table ? [{ h: d.title }, { p: `Guide: [${d.title}](/docs/${d.slug}).` }, table] : []
    }),
  ],
}

export const TABS: { id: Tab; label: string }[] = [
  { id: 'docs', label: 'Docs' },
  { id: 'api', label: 'API reference' },
  { id: 'sdk', label: 'SDKs' },
  { id: 'help', label: 'Help' },
]
const inTab = (t: Tab) => (d: DocPage) => (d.tab ?? 'docs') === t
/** In reading order: the guides, then each other tab. */
export const DOCS: DocPage[] = [...GUIDES.filter(inTab('docs')), API, ...GUIDES.filter(inTab('api')), SDKS, MCP, HELP]

/** Where a card points: a page of the docs by its slug, or a path on the site. */
export const cardPath = (to: string) => (to.startsWith('/') ? to : `/docs/${to}`)

export const docPath = (d: DocPage) => (d.slug ? `/docs/${d.slug}` : '/docs')
export const docText = (d: DocPage) => `/docs-text/${d.slug || 'get-started'}.txt`

/** The calls on Try it live. */
export const LIVE_CALLS = [
  { path: '/v1/chains', label: 'Networks and what each can do' },
  { path: '/v1/stellar/bridge/options', label: 'Networks money can be sent to' },
  { path: '/v1/evm/wallet/config', label: 'EVM networks with a Klyro wallet' },
  { path: '/v1/stellar/config', label: 'Stellar contracts and tokens' },
]

const SITE = 'https://klyro.usestakesync.xyz'
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const inlineHtml = (s: string) =>
  esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
/** A page as plain HTML with links to every other page, for readers that don't run scripts (vite.config.ts puts it in the page). */
export function docHtml(d: DocPage): string {
  const body = d.blocks.map((b) => {
    if ('h' in b) return `<h2>${esc(b.h)}</h2>`
    if ('p' in b) return `<p>${inlineHtml(b.p)}</p>`
    if ('note' in b) return `<p><strong>Note:</strong> ${inlineHtml(b.note)}</p>`
    if ('code' in b) return `<pre><code>${esc(b.code)}</code></pre>`
    if ('tabs' in b) return b.tabs.map((t) => `<h3>${esc(t.label)}</h3><pre><code>${esc(t.code)}</code></pre>`).join('')
    if ('cards' in b) return `<ul>${b.cards.map((c) => `<li><a href="${cardPath(c.to)}">${esc(c.title)}</a>: ${esc(c.body)}</li>`).join('')}</ul>`
    if ('live' in b) return `<ul>${LIVE_CALLS.map((c) => `<li>${esc(c.label)}: <a href="https://api.klyro.usestakesync.xyz${c.path}">${c.path}</a></li>`).join('')}</ul>`
    const code = (x: string) => (x ? `<code>${esc(x)}</code>` : '')
    return `<table><thead><tr>${b.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map(([x, y, z]) => `<tr><td>${b.networks ? esc(x) : code(x)}</td><td>${b.prose ? esc(y) : code(y)}</td><td>${esc(z)}</td></tr>`).join('')}</tbody></table>`
  })
  const pages = DOCS.map((x) => `<li><a href="${docPath(x)}">${esc(x.title)}</a> (<a href="${docText(x)}">plain text</a>): ${esc(x.intro)}</li>`).join('')
  return [
    `<h1>${esc(d.title)}</h1>`, `<p>${esc(d.intro)}</p>`, ...body,
    `<h2>All developer docs</h2><ul>${pages}</ul>`,
    '<p>For AI assistants: <a href="/llms.txt">llms.txt</a> is the full API reference, and <a href="/llms-full.txt">llms-full.txt</a> is that and every page here in one file.</p>',
  ].join('\n')
}

const cell = (s: string) => s.replace(/\|/g, '\\|')
/** A page as Markdown, for Copy page and the text files. */
export function docMarkdown(d: DocPage): string {
  const body = d.blocks.map((b) => {
    if ('h' in b) return `## ${b.h}`
    if ('p' in b) return b.p
    if ('note' in b) return `> ${b.note}`
    if ('code' in b) return `\`\`\`${b.file.endsWith('.ts') ? 'ts' : 'sh'}\n${b.code}\n\`\`\``
    if ('tabs' in b) return b.tabs.map((t) => `${t.label}:\n\n\`\`\`\n${t.code}\n\`\`\``).join('\n\n')
    if ('cards' in b) return b.cards.map((c) => `- [${c.title}](${cardPath(c.to)}): ${c.body}`).join('\n')
    if ('live' in b) return LIVE_CALLS.map((c) => `- ${c.label}: https://api.klyro.usestakesync.xyz${c.path}`).join('\n')
    const code = (s: string) => (s ? `\`${cell(s)}\`` : '')
    return [`| ${b.head.join(' | ')} |`, '| --- | --- | --- |', ...b.rows.map(([x, y, z]) => `| ${b.networks ? cell(x) : code(x)} | ${b.prose ? cell(y) : code(y)} | ${cell(z)} |`)].join('\n')
  })
  return [`# ${d.title}`, d.intro, ...body, `Source: ${SITE}${docPath(d)}`].join('\n\n').replace(/\]\(\//g, `](${SITE}/`) + '\n'
}
