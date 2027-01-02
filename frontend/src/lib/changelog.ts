/**
 * The Klyro changelog, newest first: the wallet app and the Klyro Connect API. Shown at /changelog;
 * the Connect items are summarised in llms.txt. Every Connect change to amounts, fees, field names or
 * meanings goes here, dated, before or as it ships.
 */
export type Kind = 'breaking' | 'added' | 'changed' | 'deprecated' | 'fixed'
/** 'connect' (the default) is the developer API, webhooks and popup; 'app' is the wallet people use. */
export type Area = 'app' | 'connect'
export interface Entry {
  date: string
  items: { kind: Kind; title: string; body: string; area?: Area; brief?: Brief }[]
}
/** Shows an item in the app's What's new sheet: one short line, and the page it opens. The first of a date leads; three at most. */
export interface Brief {
  line: string
  to: string
}

const app = (kind: Kind, title: string, body: string, brief?: Brief) => ({ kind, title, body, area: 'app' as const, brief })

export const POLICY = [
  'Changes to amounts, fees or what a field means are announced here at least 30 days before they take effect.',
  'A renamed or replaced field keeps working, marked deprecated, for at least 90 days after its replacement ships.',
  'Error codes are never renamed. New fields and new webhook events can appear at any time: ignore what you don\'t know.',
]

export const CHANGELOG: Entry[] = [
  {
    date: '2027-01-02',
    items: [
      app('changed', 'The company behind Klyro, by name', 'The terms and the privacy policy now name StakeSync Limited (RC 10096209), which runs Klyro.'),
      app('changed', 'Name checks on naira orders', 'Nigerian law asks for names on naira orders to be checked against the United Nations and Nigerian sanctions lists. If an order is refused, write to Support. Money already in your account is not affected.'),
      app('changed', 'What is kept when you close an account', 'If you used naira, a sealed record of who you are is kept for five years, as the law requires, then erased. The privacy policy says what is in it.'),
      { kind: 'changed', title: 'Name checks on naira customers and payouts', body: 'Names are checked against the UN and Nigerian sanctions lists. A close match answers 403 order_refused on POST /naira/customers, /naira/orders and /naira/payouts. Don’t retry it: the person can write to Klyro Support. Nothing else changes.' },
    ],
  },
  {
    date: '2027-01-01',
    items: [
      app('changed', 'ETH is on Base, and says so', 'ETH on Ethereum is no longer offered in Receive, Send and Swap, and ETH can no longer be bought with naira. ETH you hold is on Base: Home now shows that, and you can still send and swap it. USDC and USDT on Ethereum still work. Orders already under way finish as normal.'),
    ],
  },
  {
    date: '2026-12-31',
    items: [
      { kind: 'added', title: 'Get paid in any listed coin', body: 'POST /receives asks for MON, SOL, USDT or another listed coin, straight to your own wallet. Send the payer’s transaction to /receives/:id/paid, and you get receive.paid once it is final. One payment counts for one request only. If it doesn’t match, receive.rejected says why. You can list and cancel requests, and Klyro takes no fee. GET /transfers/:chain/:txHash now also says when a transaction was made and who sent.' },
      { kind: 'added', title: 'Send a coin on its own network', body: 'POST /transfers sends one coin from wallet to wallet, such as MON to MON or USDT to USDT, on 12 networks. Klyro checks it and returns an unsigned transaction; the sender’s own wallet signs, sends and pays the network fee. Klyro adds no fee. GET /transfers/:chain/:txHash says who received what, so you can also check that you were paid. GET /transfers/assets lists the coins.' },
      app('fixed', 'Scheduled payments keep their day', 'A scheduled payment that goes out late no longer moves the ones after it. If Stellar does not answer, Klyro checks whether the payment went out before it tries again, so it can’t be paid twice. A schedule that made its last payment now says Finished.'),
    ],
  },
  {
    date: '2026-12-30',
    items: [
      app('added', 'Send picks where the money comes from', 'Type an amount and Klyro pays it from the right place: dollars already on that network first, or the cheapest single balance that covers it. You see which one, the fee and the least that arrives before you approve, and Change lets you pick another. On a phone, that includes your USDC and USDT on Solana. If your dollars are spread out and no one network has enough, it says the most you can send at once.', { line: 'Send now picks where the money comes from', to: '/app/pay' }),
      app('changed', 'Airtime goes to the right number', 'Klyro checks the number before you pay, takes it written any way, including +234, and tells you when the network you picked does not match it. Numbers you bought for lately are one tap away, and you see your balance before you start.'),
      app('added', 'Save the bank accounts you cash out to', 'Tap Save on this device once the bank confirms the name. Next time, one tap fills in the bank and the number. Klyro still checks the name every time, and warns you if it changed. Saved accounts stay on your device; Klyro\'s server never keeps the full number.'),
      app('added', 'Cash out picks the dollars too', 'Type the naira you want in the bank. If your Klyro balance is short, Klyro pays it from your USDC or USDT on another network, works out the amount, and shows the least your bank gets before you approve. Change still lets you pick any coin yourself.', { line: 'Cash out from all your dollars', to: '/app/cash-out' }),
      app('added', 'Get paid in USDT with your Klyro ID', 'Your Klyro ID now takes USDT on Base, Monad and the other networks where your wallet holds it. People can pay it from Klyro, or from any wallet with your payment link once you let the link show your other networks.'),
      { kind: 'added', title: 'Every Klyro network in the API', body: 'GET /networks lists each network, its coins and contracts, and what works there now: swaps, naira in, naira out. GET /accounts/:address/networks gives a person’s address and balance on all of them, once they agree in the popup with shareAccount({ networks: true }). People who agreed before shared Stellar only, and must agree again for the rest.' },
      { kind: 'added', title: 'Swap to a Klyro ID on any network', body: 'to.address of a swap takes a Klyro ID on networks other than Stellar too, when its owner lets anyone pay them there.' },
      app('changed', 'Only coins that work right now', 'Klyro checks every few minutes which coins can be swapped, and leaves out any that can\'t until they can again. When a network asks for a minimum, such as $100 on Tron, you see it before you send.'),
      app('changed', 'The coins on Home move like real coins', 'They roll, spin and knock into each other, swing from where you hold them, and go where you throw them. Swing the mouse into them to scatter them.'),
      app('added', 'A status page', 'See at klyro.usestakesync.xyz/status whether naira payments, coin swaps, USDC transfers and Stellar are working. If one is not, Klyro also says so on the screens that need it, before you start.'),
    ],
  },
  {
    date: '2026-12-28',
    items: [
      app('added', 'Cash out any coin', 'Cash out now pays your bank from XLM, Bitcoin, or coins on Base, Monad, Ethereum and Sui, as well as from USDC. Pick the coin and the amount: Klyro turns it into naira for you. You see about how much the bank gets, and the least, before you approve.', { line: 'Cash out any coin to your bank', to: '/app/cash-out' }),
      app('changed', 'Move all to USDC is gone', 'You no longer need to change your coins to USDC before cashing out. To hold USDC instead of another coin, use Swap.'),
      app('fixed', 'INJ bought with naira arrives as INJ', 'A purchase could come back as USDC because one check ran a moment too early. Klyro now tries again, for a few minutes if it must, before giving you USDC instead. If that ever happens, the receipt says so plainly. Purchases on Injective also finish sooner.'),
      app('added', 'Klyro can guard your other networks', 'Protect Base, Monad, Injective, Bitcoin and Gno.land with a recovery code in two halves: you keep one, Klyro keeps the other, and neither works alone. Lose every device, recover your Klyro account, then type your half. You can still keep the whole code yourself. Find it in Security, Recovery.', { line: 'Klyro can now guard your other networks', to: '/app/security/recovery' }),
      app('added', 'Lost your phone and your email', 'If Klyro is your guardian, support can now approve your new phone after checking it is you. Start at Recover your wallet, No email. The wait still runs, and your old device can cancel it.'),
      app('changed', 'Klyro guards new wallets from the start', 'Adding Klyro as a guardian is now part of making a wallet: your email, a code, one approval. Accounts made before are asked once. You can still say no, and turn it off in Security.'),
      app('changed', 'A simpler menu on phones', 'Receive and Cash out come first, then Buy, Swap, Bills and Payday, then everything else in one list.'),
      app('added', 'Coins to toss on Home', 'On a computer, when Home has room to spare, the coins you hold drop into it. Pick one up and throw it.'),
      app('added', 'INJ on the Rates page', 'See what INJ is worth in naira, its chart, and set an alert for it.'),
      app('fixed', 'Clear steps when a send needs a swap first', 'Sending more XLM than you hold takes two approvals: one to swap USDC, one to send. Each now says which step it is, and that nothing is sent until the second.'),
      app('changed', 'One tap for the smallest amount', 'When what you type is too little for the coin you picked, a button enters the least that works.'),
      app('fixed', 'The menu stays put behind a pop-up', 'On a computer, opening a pop-up on a scrolled page could push the side menu out of place.'),
      app('added', 'My Mix', 'Choose how your money is split between dollars, Bitcoin and other coins, across every network. When prices move it, Klyro shows the swaps that bring it back, filled in for you to check and approve. Your choice is kept on this device.', { line: 'Choose how your money is split', to: '/app/mix' }),
      app('added', 'Home shows money that is not protected', 'If you would lose money along with your devices, Home now says how much, on which networks, and takes you to protect it.'),
      { kind: 'changed', title: 'An expired payout is an error, not an address to pay', body: 'POST /naira/payouts with the idempotencyKey (or Idempotency-Key header) of a payout that closed unpaid now answers 409 payout_expired, with payoutId. Before, it returned the old payout and its dead deposit address as if it were ready. Open a new payout with a new key. GET /naira/payouts/:id still reads the old one.' },
      { kind: 'added', title: 'Problems, in the console', body: 'Each app has a Problems tab: the calls Klyro refused this week and why. If your last three payouts all expired unpaid, it says so with the fix, and Klyro emails you, at most once every three days.' },
      { kind: 'changed', title: 'Webhooks are tried for three days', body: 'Before, Klyro stopped after about two hours. Now it keeps trying for about three days and emails you when your server isn’t answering. The console shows every webhook, why it failed, and can send it again. A new webhook URL also applies to payment requests that are already open.' },
      { kind: 'fixed', title: 'Some webhooks were never sent', body: 'When Stellar was slow to confirm, a naira order paid on Stellar, or a refunded payout, could finish without telling your app. It now always does. If an order of yours looks stuck, read it with GET /naira/orders/:id.' },
      { kind: 'changed', title: 'Naira orders refuse addresses that would lose the money', body: 'settle on Stellar no longer takes an exchange address that needs a memo, or a contract that is not a Klyro account: 400 bad_address. The payout address in the console is checked the same way for exchanges, needs your passkey to change, and we email you when it does.' },
      { kind: 'added', title: 'Pages for every list', body: 'Naira orders and payouts, payouts to Klyro users, swaps, bills and schedules take before and limit, and return before for the next page.' },
      { kind: 'changed', title: 'Deleting an app, and higher limits', body: 'An app with open orders can’t be deleted until they finish. You can now register 300 naira customers, and open 600 naira orders and 600 naira payouts, an hour.' },
      { kind: 'breaking', title: 'A naira order must say who gets the USDC', body: 'POST /naira/orders now needs settle. Send settle: { chain, asset, address } to pay an address, such as your customer’s wallet, or settle: { to: "app" } when the money is your own. Before, an order without it paid your own account without a word, and a customer could pay and receive nothing. From today every app gets 400 settle_required without it, and no bank account to show. This took effect without the usual 30 days’ notice, because customers’ money was going to the wrong place.' },
      { kind: 'added', title: 'Naira orders can pay an address on Stellar', body: 'settle now takes chain: "stellar" with any G address that has a USDC trustline, or a C address. order.settle.to says app or address, so you can check who is paid before you show the bank account.' },
      { kind: 'added', title: 'Naira payouts from any coin, on any supported network', body: 'POST /naira/payouts takes from: { chain, asset, amount, refundTo } instead of amountNgn. Klyro swaps the coin and pays the bank. GET /naira/payouts/networks lists the coins, POST /naira/payouts/quote prices one, and POST /naira/payouts/:id/cancel calls off a payout whose coin was not sent. New status converting and webhook naira.payout.converting. A coin Klyro cannot take answers unsupported_asset and says what it can; one worth more than a payout can carry answers payout_limit. Payouts with amountNgn work as before.' },
    ],
  },
  {
    date: '2026-12-27',
    items: [
      app('changed', 'Amounts in naira, on every screen', 'Every place you type an amount now starts in naira and shows the coin that is really sent under it: sends on every network, links, giveaways, requests, splits, schedules, rules and limits. Sends on Base, Monad, Sui, Bitcoin and Gno.land have the same big amount, quick amounts and Max as Stellar. Tap Type in USDC to use the coin instead; your choice is remembered. Swaps are still typed in the coin, with the naira under it.', { line: 'Type any amount in naira', to: '/app/pay' }),
      app('added', 'Open a new Stellar address in one tap', 'Sending USDC to a Stellar address nobody has used yet is still stopped, but the review now offers to open it with 2 XLM instead. Klyro creates the account with all of it. Send also asks plainly what they receive, USDC or XLM. Short of XLM? Klyro swaps just enough of your USDC first, then sends it: you approve each step.'),
      app('added', 'All your addresses in one list', 'Receive now starts with My addresses: your address on every network you have, each copied with one tap.', { line: 'Copy your address on any network', to: '/app/receive' }),
      app('changed', 'Send INJ from 1.1 USDC', 'The smallest amount you can send as INJ or swap into it was 2 USDC.'),
      app('changed', 'Send looks the same on every network', 'From, the amount, then what they receive: the Stellar send now has the same layout as the others. If you send XLM and hold USDC, the review now reads as the send it is, with its two steps.'),
      app('changed', 'Buttons show when they are working', 'A button that is busy keeps its colour, with a turning ring and a soft sheen, instead of fading out.'),
      app('added', 'Klyro can guard your account', 'Where email recovery is switched on, Home now asks you to add Klyro as a guardian. Lose your device, and a code sent to your email starts moving your Klyro account on Stellar to a new one, after at least 48 hours in which you can cancel. It is recommended, not required.'),
      app('added', 'Send knows the network', 'Paste an address and Klyro names its network, catches a mistyped one, and marks where an 0x address already holds money. An Aptos address is no longer taken for a Sui one.'),
      app('added', 'Hold INJ in Klyro', 'Your wallet now has its own address on Injective for INJ and USDC, beside Base and Monad. Receive, send, and swap INJ to USDC with one approval. Swapping into INJ goes to it by itself.', { line: 'Hold INJ in your wallet', to: '/app/receive' }),
      app('changed', 'A shorter menu', 'Dollar card is gone from the menu: there is still no card partner, so there was nothing to open. Solana tokens is now reached from the Tokens page.'),
      app('changed', 'Move all to USDC is easier to find', 'It is on Home under your tokens and at the top of Swap, as well as on Tokens. It asks you to confirm it is you when it needs to, so coins on other networks are no longer left out without a word.'),
      app('changed', 'Move all to USDC takes everything', 'It now covers ETH, MON, SUI and Bitcoin as well as XLM, puts the USDC in your Klyro balance, and keeps nothing back. Coins worth less than their fees say so.'),
      app('added', 'A backup passkey for every network', 'Add another phone, a security key or another password manager as a second way in, and see on each network whether all your devices can use it. Base and Monad take one approval, and Bitcoin and Gno a locked copy that only that device opens. Your addresses there stay the same.', { line: 'Add a backup passkey in case you lose this device', to: '/app/security/devices' }),
      app('changed', 'Your PIN opens Klyro faster', 'Checking a PIN takes about a seventh of the time it did, and is just as hard to guess. The PIN you have keeps working.'),
      app('changed', 'Networks show their logos', 'Picking a network to send to now shows each one with its logo and the coins they can receive there.'),
      app('fixed', 'A Sui swap too small to trade is refused', 'DeepBook could accept a swap under its smallest size and trade nothing. A swap now fails, and costs nothing, unless you get at least the amount shown.'),
      app('added', 'INJ, in and out', 'Send now delivers INJ as well as USDC to an inj1… or 0x… address. Swap goes from USDC to INJ, and from INJ to USDC through your own Injective address. Buy with naira delivers either one to the address you give. Every fee is shown first, and what can\'t be delivered comes back as USDC.', { line: 'Send, swap and buy INJ', to: '/app/swap' }),
      app('changed', 'Small changes to some fees', 'A cash-out now costs at least 0.02 USDC. Changing a setting, such as a limit or a device, adds its network fee to your next payment; lock and unlock stay free. Sending from Sui to another network now has the same 0.3% fee as from Stellar. Bitcoin and GNOT sends may carry a small Klyro fee. Each one is shown before you approve.'),
      { kind: 'changed', title: 'Verified once, verified everywhere', body: 'POST /naira/customers now recognises someone already verified in a Klyro wallet or another app, by their NIN and name, even with another email. They pass at once instead of being refused. Nothing changes in your code. Sending a verified customer again with a different NIN now answers nin_not_verified.' },
      { kind: 'changed', title: 'A clear answer when an email is already registered', body: 'POST /naira/customers now answers 409 email_in_use when the naira provider already has that email. It used to be 422 cashout_refused. If the email belongs to one of your own customers, the message gives the customerRef to use.' },
    ],
  },
  {
    date: '2026-12-26',
    items: [
      app('added', 'A privacy policy, and fuller terms', 'The new Privacy page says what Klyro knows about you, who else sees it, how long it stays and how to have it erased. The terms now cover every part of the app. Both are linked at the foot of the site.'),
      app('added', 'Claim links on Base and Monad', 'A link can now also hold USDC or ETH on Base, or USDC or MON on Monad. The first person to open it gets the money, into Klyro, MetaMask, Rabby, Phantom or any wallet on that network. The fee is shown first and covers the claim. Cancel until it is claimed and all of it comes back, with no fee.', { line: 'Send ETH or MON as a link', to: '/app/pay?mode=link' }),
      app('changed', 'Recent payments have their own place on Home', 'On a computer they are back in their own block under your balance, as on a phone.'),
      app('changed', 'Roomier payment details', 'Payment details are wider on a computer and show the whole address, ready to copy.'),
      app('added', 'Giveaways', 'One link for a whole group: choose how much each person gets and how many people, from 2 to 100. Each Klyro wallet gets one share. The money stays in your balance until someone claims, you approve once, and you can cancel at any time.', { line: 'Give money to a whole group with one link', to: '/app/pay?mode=link&for=many' }),
      app('added', 'Choose what your link gives', 'A claim link can now hold USDC or XLM on Stellar, or USDC or SUI on Sui. Links on Sui don\'t expire, and you can cancel one until it is claimed. The fee is shown first.', { line: 'Send USDC, XLM or SUI as a link', to: '/app/pay?mode=link' }),
      app('changed', 'A new page for opening a claim link', 'It shows who sent the money, how much and their message. Money on Sui can be claimed into Klyro, Slush, Phantom, OKX or any other Sui wallet. A link works once: anyone who opens it later sees Already taken.'),
      app('fixed', 'Sends on Monad, Base and Sui show up', 'Sending from your Monad, Base, Ethereum or Sui balance now ends on a clear success screen, and is in your history with its transaction ID and a link to check it. Earlier sends are there too.'),
      app('fixed', 'Refunds say they are refunds', 'Money Klyro sends back is now marked Refund in your history, and the payment it gives back is marked Refunded. Before, a refund could read "Bought with naira". Payment details also show the whole transaction ID, with a link to check it.'),
      app('fixed', 'Late bank transfers still count', 'If your bank transfer lands after a naira purchase has expired, Klyro now finds it and delivers your money, or shows the refund if it goes back to your bank. It keeps checking for 3 days.'),
      { kind: 'fixed', title: 'Naira orders paid late', body: 'A bank transfer that lands after an order expired is now delivered, or its refund followed, for at least 3 days. You get the usual webhook, so an expired order can still become processing, received, delivered, refunding or refunded.' },
      app('fixed', 'Fewer payments sent back', 'Two payments a few seconds apart could make a send to another network fail and come back to you. Klyro now tries again by itself.'),
      app('changed', 'Your balance updates by itself', 'While Klyro is open, it is told when money moves on Stellar, Sui, Base, Monad or Solana, and your balance changes a few seconds later, instead of checking on a timer. Other networks are still checked about once a minute.'),
      app('changed', 'Faster balances, payments and naira screens', 'Money arriving on Base, Monad or Solana shows within about 10 to 20 seconds, down from a minute or more. Payment reviews and confirmations are quicker, naira rates open at once, and naira orders are checked twice as often.'),
      { kind: 'added', title: 'Swaps by API', body: 'POST /swaps turns any supported coin into any other, across networks. Your user pays a deposit address from their own wallet, and the coin arrives at the address you give, or goes back to them. New routes: /swaps/assets, /swaps/quote, /swaps, and swap.<status> webhooks. It can land as USDC in a Klyro account too. Klyro adds no fee, except into a Klyro account, where the quote shows it.' },
      { kind: 'added', title: 'Bills by API', body: 'POST /bills buys airtime for your user, from \u20a6100 to \u20a650,000. They pay from their Klyro account with no added fee, or you pay with USDC from your own wallet, with 0.5% added. If it fails, all of it goes back. New bill.<status> webhooks.' },
      { kind: 'added', title: 'Swaps out of a Klyro account', body: 'Your user can swap USDC or XLM in their Klyro account into a coin on another network. Open the swap with their account as refundTo, and they approve it in the popup. The fee is shown first, as pay.fee. In these swaps deposit is null and pay holds the payment request; other swaps are as before, with pay null. Quotes also have likelySecs, the wait to show people.' },
      { kind: 'added', title: 'Schedules by API', body: 'POST /schedules proposes a payment that repeats, for up to 29 days. The person approves it once in the popup, and you get a webhook for each payment. You or they can stop it at any time. It can only pay the address you named, up to the total they saw.' },
      { kind: 'added', title: 'Balance and history by API', body: 'When a person agrees in the popup, your server can read their USDC and XLM balance and their payments. You never see names, notes or bank details, and they can take it back in Security.' },
      { kind: 'added', title: 'Move USDC between chains', body: 'POST /v1/bridge/transfers returns unsigned transactions that move USDC between 25 EVM chains, Stellar, Solana, Sui, Aptos and BNB Chain, from any wallet. Klyro never holds the money and adds no fee. Fees are shown first. It needs no API key.' },
      { kind: 'added', title: 'Klyro for AI agents', body: 'An MCP server at https://api.klyro.usestakesync.xyz/mcp lets an AI agent price and prepare USDC transfers, follow them, look up a Klyro ID, get the naira rate and read the docs. It can\u2019t sign, send or spend anything.' },
      { kind: 'added', title: 'Naira orders can be delivered on other networks', body: 'Add settle: { chain, asset, address } to POST /naira/orders to receive USDC on Sui, Base, Solana and more, USDT on Tron, BTC and others, up to 1,000 USDC an order. GET /naira/networks lists them and GET /naira/quote shows the fees and what arrives. USDC on Sui is sent directly; the rest cross a bridge, for 0.3% (at least 0.06 USDC) plus the bridge\u2019s own cut. delivered is sent when the money has arrived. Orders now carry a settle object. Without settle, nothing changes.' },
      { kind: 'changed', title: 'GET /naira/rate answers at once', body: 'The rate it returns is now up to about 30 seconds old instead of being fetched on each call. An order is still priced at the live rate when you open it. The fields are the same.' },
      { kind: 'added', title: 'Every public page can be read by AI assistants', body: 'The docs and every other public page, such as https://klyro.usestakesync.xyz/docs, give browsers the page and AI assistants the same words as plain text, at the same address. Add .md to an address for plain text, or read all the docs in one file at /llms-full.txt.' },
      app('added', 'Send from the network your money is on', 'Paste an address in Send and pay it with what you hold on Base, Monad, Sui or Stellar. Money already on the right network, such as MON to a Monad address, goes straight there in seconds. It works for a Stellar address too: they get USDC. You see how much they receive before you send, and on the receipt. For an 0x address, Send starts on the network where you hold the most.', { line: 'Send MON, ETH or USDC straight from Base or Monad', to: '/app/pay' }),
      app('added', 'Quicker swaps into MON, ETH and more', 'Swapping USDC into the coin of a network where you have a Klyro wallet can now go through Circle and KyberSwap, from 1 USDC, on the networks where that is switched on. You approve once and see every fee first. If the swap can\u2019t be made at the price you agreed to, everything you paid comes back to your balance.'),
      app('changed', 'Swaps between networks show their steps', 'You see each step and the usual wait: 2 to 4 minutes, or 20 to 60 with Bitcoin. For coins coming into your balance, Klyro now tells the bridge about your payment at once, and adds the USDC when it lands instead of waiting for the bridge to report it.'),
      app('added', 'A notification when your swap lands', 'Tap Tell me when it lands while a swap between networks is on its way, or turn notifications on in Settings. Your phone tells you when the money arrives, or if it is coming back.'),
    ],
  },
  {
    date: '2026-12-25',
    items: [
      app('changed', 'Buying USDC on Sui with naira', 'It now arrives on Sui directly instead of crossing from Stellar, so it is quicker and has no bridge fee (up to $1,000 an order). The 0.2% buy fee is the same. SUI and other tokens still cross a bridge.'),
      app('fixed', 'Sui and Base addresses for new accounts', 'A new account had no Sui, Base or Monad address until its first payment on Stellar. It has them from the start now.'),
      app('fixed', 'Swapping and sending on Monad', 'Monad refused these with "Nothing was sent". They go through now, and Max leaves enough MON for the fee.'),
      app('changed', 'Your phone keyboard on Send', 'On a phone, typing an amount uses the phone\'s own number keyboard. On a computer the page shows a number pad, and the number keys work too.'),
      app('fixed', 'A way back after sending', 'The Sent screen for a Sui payment had no way back. It now has Back to Home.'),
      app('added', 'Night guard', 'Choose the hours you sleep and how much can leave your wallet in them, across Stellar, Sui, Base and Monad together. Anything over that is refused until the hours end, and so are new app keys and PINs. A payment on Stellar can wait: Klyro reminds you in the morning and you approve or cancel it. A change made during those hours starts when they end. Klyro checks this, not the account contract. It is off until you turn it on in Security, under Lock.', { line: 'Limit what can leave your wallet while you sleep.', to: '/app/security/lock' }),
      app('added', 'Dollar card, coming soon', 'The menu now shows a page for a dollar card. It is not available and has no date yet: Klyro needs a card partner first.'),
    ],
  },
  {
    date: '2026-12-24',
    items: [
      app('added', 'A recovery code for Base, Monad, Bitcoin and Gno.land', 'Guardians only ever covered your account on Stellar. Now you can make one code, write it down, and use it to open your money on the other four if you lose every device. Klyro never sees the code. Anyone who has it can take that money, so keep it private. Replace it or turn it off at any time. Find it in Security, under Recovery.', { line: 'One code that opens Base, Monad, Bitcoin and Gno if you lose every device.', to: '/app/security/recovery' }),
      app('added', 'Recover with your email', 'Where it is switched on, a code sent to your email can start moving your Stellar account to a new device. You are alerted at once and can cancel until the wait ends, at least 48 hours when the email alone is enough.'),
      app('fixed', 'Finishing a recovery', 'The recovery page did not recognise its own approvals, so Finish stayed greyed out after guardians approved. It works now.'),
      app('added', 'Pages for payment links, security and proof', 'Each has its own page now, linked at the top of the site. Security says what protects your money on each network and what does not. Proof says what each check does not prove.', { line: 'What protects your money on each network, and what does not.', to: '/security' }),
      app('changed', 'Public pages move with you', 'The orange stroke crosses the one name you are reading and leaves it as you move on. Scrolling is smoother. The payment link, security, proof and developer pages each open with their own drawing, and on a large screen you scroll through it.'),
      { area: 'connect', kind: 'changed', title: 'No balance to top up', body: 'The prepaid developer balance is gone, and so is the $0.01 for each transaction. Klyro takes only its percentage, from inside each payment: 0.5% on payment requests, naira in and naira out (at most 5 USDC on naira out). Those are unchanged; the docs wrongly said 0.2% for naira. An app is no longer paused for its balance, so 402 balance_required is not sent any more. When a payer\'s wallet can\'t carry the 0.5%, you receive the full amount and no fee is taken.' },
      { area: 'connect', kind: 'changed', title: 'New developer page and docs', body: 'The developer page shows what the API does and leads to a key. The docs moved to /docs, with their own search, tabs, a Copy page button, every route on one page and examples in four languages. Old links still work. No route changed.' },
      { area: 'connect', kind: 'changed', title: 'New developer console', body: 'You sign in and unlock on the console itself. Each app has its own page for keys, usage, webhooks, popup websites, payments and settings. Replacing a key now asks first. No route changed.' },
      { area: 'connect', kind: 'fixed', title: 'Daily chart in the console', body: 'It counted some API calls twice. It no longer does.' },
      app('changed', 'New unlock screen', 'On a computer, unlocking shows a wallet holding a coin from each network. A coin rises for each PIN digit. On a phone the keypad still has the whole screen.'),
      app('fixed', 'What guardians cover', 'The guardians screen said they could move your whole wallet. They move your account on Stellar, and it now says so.'),
    ],
  },
  {
    date: '2026-12-22',
    items: [
      app('added', 'Payday', 'Choose once how each payment is shared: keep some, send some to people, set some aside for your bank. People are paid by themselves up to a limit your account enforces. The bank share waits until you approve a cash-out. Stop one person or cancel the whole split at any time.', { line: 'Share out each payment the moment it lands', to: '/app/payday' }),
      app('changed', 'Split income shares only what people pay you', 'Swaps, refunds and dollars you bought with naira now stay whole. A share goes out about 30 seconds after the payment arrives, and new splits cannot add up to more than 100%.'),
      app('changed', 'A new home page', 'Scroll to follow one payment through the Klyro keyhole: another coin in, USDC in your account, a split, naira in your bank. It also links to the live contract, the totals, the code and the test results.'),
      app('added', 'Klyro ID', 'Your @username is now a Klyro ID, like victor@klyro. One name people can pay on every network your wallet runs on: they pick the network and Klyro finds your address there. You choose which networks it takes. Find it in the menu.', { line: 'One name people can pay you by, on any network you choose. Free for most names.', to: '/app/id' }),
      app('changed', 'New Receive screen', 'Three ways to be paid: your Klyro ID, an address for any coin and network, or a code for a set amount.', { line: 'Your ID, an address or a set amount, in one place.', to: '/app/receive' }),
      app('changed', 'Names are free', 'A name of five characters or more is free and yours for good, including the ones people were renting. Three and four letter names and a list of words are premium, rented by the year. A premium name you already had keeps its yearly price.'),
      app('fixed', 'Renting a name for two or three years', 'It failed before any payment. It works now.'),
      app('changed', 'Receive opens on your address', 'Your address is the first thing on Receive again. Your Klyro ID is the next tab.'),
      app('added', 'Get paid from any wallet', 'Your Klyro ID now has a payment link, like klyro.usestakesync.xyz/pay/victor. Anyone can open it and pay from Phantom, MetaMask, Slush, an exchange or another wallet, without Klyro. Stellar works at once, and coins from other networks arrive as USDC, minus the conversion fee. On the Klyro ID page you can also let the link show your own addresses on Sui, Base and your other networks.'),
      { kind: 'added', title: 'Look up a Klyro ID', body: 'GET /v1/ids/:name/pay and /v1/ids/:name/pay/:network return where a Klyro ID takes payments, from any website and without a key. Stellar wallets can also use the federation address name*klyro.usestakesync.xyz.' },
      app('changed', 'Refusals say why', 'When your account refuses a payment, Klyro now names the rule: over the daily limit, not on your allowlist, or locked. Before, it listed all three.'),
      app('fixed', 'Busy network', 'When the Stellar server is busy for a moment, Klyro tries again by itself instead of showing an error.'),
      app('added', 'Success sound', 'A short chime when a payment, swap or naira purchase goes through. Turn it off in Settings, under Preferences.', { line: 'A short chime when money goes through.', to: '/app/settings' }),
      { kind: 'added', title: 'Klyro IDs in full', body: 'Wherever Connect takes a username, it now also takes the full ID: name@klyro.' },
    ],
  },
  {
    date: '2026-12-21',
    items: [
      app('added', 'Look-alike address guard', 'If an address starts and ends like one you’ve paid but differs in the middle, Klyro refuses to send to it, and marks money from it in your activity as a likely scam so you don’t copy it.'),
      app('added', 'Exchange memo check', 'Sending to an exchange deposit address without its memo is now stopped before you approve, with the exchange’s name. Add the memo from the exchange’s deposit page and send again.'),
      app('added', 'Buy on an exchange instead', 'If the NIN check fails or buying with naira is off, Buy shows how to fund your wallet from an exchange: buy USDC or XLM there and withdraw on Stellar to your address and memo.'),
      app('added', 'Transparency page', 'klyro.usestakesync.xyz/transparency shows the contracts that run every wallet, the fee payer’s balance, how many wallets and payments there are, how naira orders ended, and anything paused. Each address links to a Stellar explorer.'),
      app('added', 'Your year', 'A summary of your year in dollars: money in and out, people paid, your busiest month and what the naira did. Save it as a PDF for your records.'),
      app('added', 'Spending', 'Where your money went each month, by your tags, with the biggest payments, today’s totals, people you pay most and a printable report.'),
      app('added', 'Rate tools', 'Buy and cash-out rates side by side, the cheapest weekday for the dollar, what your naira buys, your average cost per dollar and a fee calculator.'),
      app('added', 'Invoices and a price list', 'Numbered invoices with items you can print, your own message with a link, request the same again, who owes you, and products you can charge with one tap.'),
      app('added', 'People', 'Pin favourites to the top of Send, save birthdays for a reminder, say thanks for money in, split by percentage, and track a group’s shared spending.'),
      app('added', 'Receipts and records', 'Receipts in naira, dollars or both, copied as text, paid again, with a note on the image. Statements search and filter by tag, print every receipt of a month, and make a proof-of-funds letter.'),
      app('added', 'Home your way', 'Pick your four shortcuts, a simple layout, pinned tokens with 7-day lines, recently used pages, a monthly budget and dark mode at night.'),
      app('added', 'Market tools', 'Market mood, a regular-buying calculator, price targets, notes and comparisons on each coin, and top movers on Home.'),
      app('added', 'Move all to USDC', 'One button on Tokens swaps your XLM and SUI into USDC, each approved with your fingerprint or face after its review.'),
    ],
  },
  {
    date: '2026-12-19',
    items: [
      app('added', 'References and tags on payments', 'Give any payment your own reference, which shows on the payment like a bank reference, and a tag. Activity totals each tag by month, and saved searches stay on the device.'),
      app('added', 'Money on its way stays on Home', 'A bridge or naira purchase that has not landed yet stays pinned on Home until it arrives.'),
      app('changed', 'Honest unknown status', 'When the network has not said yet whether a payment went through, it shows as unknown, not failed, with a button to check again.'),
      app('added', 'A check before the first send to a new chain', 'The first time you send to a network, Klyro asks you to confirm it before the fingerprint or face check.'),
      app('added', 'Swap coins from Base and Monad into USDC', 'Coins held in your Base and Monad wallet can be swapped into USDC in your Klyro account. Receiving from another chain no longer needs the amount up front.'),
      app('added', 'Undo, and back closes sheets', 'Some actions can be undone from the toast, and the back button closes an open sheet instead of leaving the page.'),
    ],
  },
  {
    date: '2026-12-16',
    items: [
      app('added', 'Market page', 'Prices from CoinGecko: the biggest coins with a live range bar, a table with 1h, 24h and 7d changes, and a page for each coin with a chart. Swap shows the market rate next to its quote.'),
      app('added', 'Send USDC from Base or Monad to another network', 'The fee and the minimum are shown before you approve, and a refund goes back to the same wallet. The send starts from the network that holds enough USDC.'),
      app('added', 'Swap tokens on other chains', 'Swap stays on its page for tokens on any chain, fills in your own address, and shows the bridge price as you type, without creating an order.'),
      app('added', 'Link previews', 'Shared payment requests, receipts, claim links, invites and pay-me links show a preview card in chats.'),
      app('changed', 'Phone sign-in first on computers', 'On a laptop or desktop, signing in with your phone by QR code is the default. Fingerprint or face on the computer is still an option.'),
      { kind: 'fixed', title: 'Duplicate payment reports charged once', body: 'A payment reported twice is now charged and announced (payment.confirmed) once, and a repeated idempotencyKey on POST /v1/connect/payouts/klyro is no longer charged a second time.' },
    ],
  },
  {
    date: '2026-12-15',
    items: [
      app('changed', 'Buy and Cash out are separate pages', 'Each has its own rate card, fee and activity. Cash out shows real bank logos, your recent banks, popular banks and a search over every Nigerian bank.'),
      app('added', 'Buy XLM with naira', 'The USDC is swapped to XLM on Soroswap and sent to your account, with USDC as the fallback. Buying ETH, MON or USDC can deliver to your Base and Monad wallet.'),
      app('added', 'One USDC total', 'Portfolio shows your USDC in one panel with how much sits on each network.'),
      app('added', 'PIN wallet when a fingerprint or face sign-in fails', 'If a fingerprint or face sign-in cannot be created, onboarding offers a PIN wallet, with its lower limits and the warning about clearing browser data shown first.'),
    ],
  },
  {
    date: '2026-12-14',
    items: [
      app('added', 'Naira rates and alerts for every coin', 'See any coin in naira and get told when it crosses a price you set.'),
      app('added', 'Solana tokens', 'Your Solana tokens show on the Tokens page, priced by CoinGecko and counted in your net worth, with a check of what selling a token would really fetch.'),
      app('added', 'Cancel what you set up', 'Bills, requests, cash-outs, splits and automations each have a cancel screen.'),
      app('fixed', 'Stuck payments heal themselves', 'A payout whose answer timed out is checked on the chain before anything is retried or refunded, so a send is never refunded and delivered at once.'),
    ],
  },
  {
    date: '2026-12-13',
    items: [
      app('added', 'Report a transaction', 'Report a problem with a payment from the app. If the money was already sent back you get the answer at once; otherwise it goes to our support inbox.'),
      app('added', 'Swap SUI and USDC', 'On DeepBook, from the same Swap screen.'),
      app('added', 'Cancel a naira purchase', 'Cancel an order before paying. A transfer made anyway is still delivered.'),
      app('changed', 'Refunds are labelled', 'Money sent back shows as a Klyro refund, and the original payment as Refunded.'),
    ],
  },
  {
    date: '2026-12-12',
    items: [
      app('changed', 'Pay is now Send', 'Paste an address on any chain into Send and it routes itself: other chains go through the bridge with the address filled in. You can also send from Sui to any chain.'),
      app('added', 'Ask Klyro', 'A help panel that answers questions about the app and your account settings.'),
      app('changed', 'Usernames cost $0.99 a year', 'Paid one to three years at a time.'),
      { kind: 'added', title: 'Check a Klyro login on your server', body: 'The SDK can verify a Klyro sign-in on your own server, with a worked example in sdk/examples/login-server.ts.' },
    ],
  },
  {
    date: '2026-12-11',
    items: [
      {
        kind: 'changed',
        title: 'API calls are free; each transaction costs $0.01',
        body: "The 500 free calls a month and $0.002 per call after them were replaced by free calls and $0.01 for each payment, naira order, naira payout and Klyro payout made through the app, paid from the prepaid balance. Klyro's 0.5% on payments is unchanged. With the balance below zero, GET calls still work but anything that starts something answers 402 balance_required. This shipped without the 30 days' notice our policy promises, and is recorded here late. We're sorry.",
      },
      app('added', 'Sui, Base and Monad in the wallet', 'The same fingerprint or face sign-ins own a Sui account (shared across your devices) and a smart wallet on Base and Monad. One balance adds up every chain you hold.'),
      app('added', 'Buy any token with naira', 'Pick a token on Buy and it is delivered to your own account on its chain. Klyro follows it until it lands and tells you when it arrives.'),
      app('changed', 'Network fees', 'Every send pays its network fee plus 50% (at least $0.01), shown before you approve. Cash-out is 0.5%, at most $5.'),
      app('changed', 'Unlock PIN for new wallets', 'New wallets set an unlock PIN right after sign-up.'),
      app('changed', 'Savings pots removed', 'The pots card, bill round-ups and pot insights are gone.'),
    ],
  },
  {
    date: '2026-12-09',
    items: [
      { kind: 'added', title: 'Idempotency-Key header on every POST', body: 'Send an Idempotency-Key header (8 to 128 letters, digits, dots, colons, dashes or underscores) on any Connect POST. The response is stored and replayed for 24 hours; the same key with a different body answers 422 idempotency_conflict, and 409 idempotency_in_progress while the first is still running. A failed request frees its key.' },
      { kind: 'added', title: 'GET /v1/connect/payments', body: 'One record per payment with one status (created to completed, refunded, failed, expired or requires_attention) and a leg for each money movement. GET /v1/connect/payments/:id reads one.' },
      app('added', 'USDC to other chains by Circle CCTP', 'Send native USDC from Stellar to Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche, Unichain, Linea and Sonic, for a flat 0.09 USDC Klyro fee. BTC and USDT go through NEAR Intents.'),
      app('added', 'Automations', 'Rules your account runs for you: split income, cap a balance, or pay when a price is reached.'),
      app('added', 'Email receipts', 'An email when money arrives.'),
      app('changed', 'New look', 'New fonts, navigation, a Security section and a light and dark switch in the header.'),
    ],
  },
  {
    date: '2026-12-08',
    items: [
      app('changed', 'Swap fee taken on the spot', "Klyro's 0.2% swap fee is taken in the swap itself, not added to your next payment."),
      app('added', 'Name check on naira accounts', 'The name on your NIN is checked against your bank account name; a mismatch goes to review.'),
      app('changed', 'Redesigned Home, Receive and Security', 'The month summary and tokens sit inside the balance card, Receive shows recent money in beside the deposit details, and Security is split into tabs.'),
    ],
  },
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
      { kind: 'added', title: 'Sign up and top up inside the pay popup', body: 'Someone without a Klyro wallet can create one, sign in and add money without leaving the popup, and it can swap the other asset to cover a payment.' },
      app('changed', 'Account tiers and transfer limits removed', 'There are no tiers to climb. Your own limits, set on your account contract, still apply.'),
      app('added', 'Send XLM to new accounts', 'XLM can go to a Stellar address that does not exist yet; the payment creates it.'),
      app('added', 'Approve on your phone', 'When a computer asks your phone to approve something, the phone gets a notification.'),
    ],
  },
  {
    date: '2026-12-03',
    items: [
      app('added', '@usernames and claim links', 'Get paid at a @username, send money to anyone with a claim link, and pay a bank account straight from Send.'),
      app('added', 'Pay by phone number, split bills and requests', 'Request money in the app, split a bill, and share a receipt as an image.'),
      app('added', 'Notifications, statements and rate alerts', 'Payment alerts, a page for each person you pay, dollar rate alerts, statements and invites.'),
      app('changed', 'A banking-style wallet', 'New Home, a history page with search, a transaction sheet, a keypad and a setup checklist.'),
    ],
  },
  {
    date: '2026-12-02',
    items: [
      { kind: 'added', title: 'Naira collections and payouts for apps', body: 'Apps can take naira by bank transfer and pay out to Nigerian bank accounts, funded from a prepaid developer balance. Developer access is by invitation.' },
      app('added', 'Buy USDC with naira, and cash out', 'Pay by bank transfer to get USDC, and send USDC to a Nigerian bank account.'),
      app('added', 'Sign in from your phone', 'A computer without a fingerprint or face sign-in shows a QR code; scan it and approve on your phone. Payments from a computer are approved on the phone too.'),
      app('added', 'Deposit address with a memo', 'Receive from an exchange at one address and memo; Klyro forwards it to your account.'),
      app('changed', 'Stellar mainnet', 'The wallet runs on Stellar mainnet.'),
    ],
  },
  {
    date: '2026-11-30',
    items: [
      { kind: 'added', title: 'Klyro Connect', body: 'The developer dashboard, API keys, the Connect popup, payment requests with webhooks, and the SDK.' },
      app('added', 'Stellar smart accounts', 'Each account is a Soroban contract with spending limits, an allowlist, an emergency lock, guardian recovery and batching, signed with a fingerprint or face sign-in.'),
      app('added', 'Swap, bridge and bills', 'Swap XLM and USDC on Soroswap, send USDC and XLM to other chains through NEAR Intents, and pay airtime, data, electricity and TV in USDC.'),
    ],
  },
  {
    date: '2026-11-27',
    items: [app('added', 'Klyro opens', 'The first public version of the site, with the Klyro logo and app icon.')],
  },
]
