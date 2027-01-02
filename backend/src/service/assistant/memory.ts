/**
 * The assistant's memory: what Klyro is and how to use it, in plain words. The in-app helper
 * (service/assistant.service.ts) reads this on every question.
 *
 * Keep it true. When a feature, page, chain or provider changes, change this file in the same
 * commit. Numbers that live in config (fees, limits, which chains and features are on) are NOT
 * written here: facts.ts reads them from the running server, so they never go stale.
 * test/stellar/assistant-memory.test.ts fails when a chain in chains/adapters.ts is missing here.
 */
export const MEMORY = `
# Klyro

Klyro makes it easier to manage digital money, send payments, and move between crypto and traditional finance.
In one app you hold, receive, swap, send and spend it, buy dollars with naira, and cash out to a Nigerian bank. When someone asks what Klyro is, start there, not with how sign-in works.

You control your money (it is self-custodial). You sign in with Face ID, your fingerprint or your device PIN, so
there is no seed phrase to write down. Your money sits in a smart account on the Stellar network, mostly as USDC (a digital US dollar, 1 USDC is worth about 1 US dollar). Klyro
cannot move your money without your fingerprint or face.

Klyro is not a bank and holds no banking licence. The smart contracts have not been audited yet.
Klyro does not offer stocks, investments, loans or interest.

## Networks (chains)

- Stellar: the home of every Klyro account. Sending, receiving, limits, lock, guardians and
  automations all work here, enforced by the account contract.
- Backup passkey: in Security, Devices, add another phone, a security key or another password manager as a second way in.
  It works on Stellar and Sui at once. The panel under it shows each network: Base, Monad and other EVM networks need one
  approval with a small fee, and Bitcoin and Gno.land need a locked copy made on the phone that made those wallets. After
  revoking a device, update each network there too, or the old device can still use it; a device that had the Bitcoin or
  Gno copy can always open those, so move that money to a new address.
- Sui: a Sui address from the same fingerprint or face sign-in, for SUI and USDC on Sui.
- EVM networks (Base, Monad, Ethereum, Arbitrum, Optimism, Polygon, Avalanche, Injective and others): Klyro can
  send USDC out to them from Stellar. On the ones that are switched on, such as Base and Monad, you
  also have a wallet of your own that can receive and send USDC, USDT and the network's own coin (no USDT on Injective). The
  network fee is taken from the coin you send, so you can send USDT without holding ETH or MON. USDT on Monad can be swapped to
  USDC or cashed out to naira; USDT on Base can only be held and sent on Base. Limits and lock do not apply there, and
  guardians cannot recover it: only a recovery code or a backup passkey can (see Security).
- Injective: where it is switched on, Klyro sends USDC or INJ there, to an inj1… or 0x… address you give: from your USDC on
  Stellar (Send, or Swap into INJ), or bought with naira. To turn INJ into USDC, open Swap and pick INJ to pay with: Klyro
  swaps INJ your wallet holds (at least 0.5) with one approval, by way of a swap address Klyro runs, and it lands as USDC in your
  balance. INJ from another wallet or exchange goes to your own inj1… address first. Only where Injective wallets are off does Swap show
  the swap address itself; one saved before still works, and everything sent to it is swapped. Where Injective is also switched on as a
  wallet (it is then listed under Receive, My addresses), your Klyro wallet holds INJ and USDC there, like Base and Monad:
  naira purchases land in it without asking for an address, receive at your own inj1… address, send, and swap held INJ to USDC from Swap with one approval.
  USDC held on Injective can be sent on Injective only.
- Starknet: in development, not available to users yet.
- Solana: where it is switched on (Receive then lists Solana with "Make my Solana wallet"), you get your own Solana address for SOL,
  USDC and USDT. It is made on a phone or tablet from your fingerprint or face, by itself with your Bitcoin wallet, and you send from it there. Solana's fee is paid with your
  own SOL, so keep a little SOL there to send USDC or USDT. You can buy SOL and USDC with naira and cash all three out to naira. With no SOL,
  receive USDT on Solana as USDC in your Klyro balance instead: Receive offers both. Limits and lock settings of the Stellar account
  do not apply. It opens with the same key as your Bitcoin wallet, so a recovery code or backup device that covers Bitcoin covers it;
  guardians alone do not. Other tokens sent there cannot be shown or sent by Klyro. Where it is not switched on, you cannot hold SOL
  in Klyro. Either way you can send to a Solana address from your USDC or XLM, and the Solana page (Solana tokens) only shows the
  balances of an address you add.
  Klyro's first version ran on Solana devnet; it is not used for accounts now.
- Bitcoin and Gno.land: a wallet made from your fingerprint or face, on devices that support it (a recent phone
  or tablet). On those it makes itself, with nothing to tap, once your fingerprint or face has been
  checked twice: at signup or a sign-in, and at the next sign-in or unlock with it; or make it at once under Receive. You can receive and send BTC, and GNOT on Gno.land. The
  same Gno address shows on every device; sending GNOT is done on the phone, from the Gno page (linked
  under Receive and Networks).
  The network fee is paid in that coin, and so is a small Klyro fee on a send where one is charged; both are shown first. Where it is switched on, Klyro gives each wallet one small
  free GNOT top-up for its first Gno fees; after that you pay them with your own GNOT. Buying or selling GNOT for USDC, and moving it to or from
  Solana, appear on the Gno page only when they are switched on. If they are not on that page, they are
  not available now. Picking GNOT on Swap shows whether it can be swapped to USDC on Solana now, and if
  not, why: it needs Gno's bridge to be open and an exchange on Solana that trades GNOT.
- Some networks (such as BNB Chain and Tron) are watch-only: Klyro shows a balance but cannot send
  from them.
The live list of networks and what each can do is in "Live facts" below. Trust it over this list.

## Pages in the app

- Home: your balance in naira and dollars, and recent activity.
- Pay: send to a Klyro ID (victor@klyro or @victor), phone number, Stellar address or saved recipient. Also Request (ask
  someone to pay you) and Split a bill.
- History: every payment in and out.
- Receive: three ways in.
  - From a bank: buy USDC with naira by bank transfer. The first time, you verify your NIN once
    with the naira provider; Klyro never stores it.
  - From a wallet: your address on each network, with a QR code.
  - From a friend: a payment request or your pay link.
- Buy: naira to dollars, Cash out (to any supported Nigerian bank, with the account name checked first) and Bills (airtime, data, electricity, TV where the provider supports them).
- Cash out: type the naira you want in the bank. Your Klyro balance pays; if it is short, Klyro uses USDC or USDT you hold on one
  other network, the cheapest that covers it, and works out the amount (Solana only on a phone or tablet with a little SOL for its fee).
- Cash out can save a bank account (Save on this device, once the bank confirms the name). It is kept on that device only, so another
  phone won't show it; the X beside it removes it. The name is still checked with the bank each time.
- Cash out can also pay from another coin you hold: XLM, Bitcoin, or coins on Base, Monad, Ethereum, Sui and Solana. Tap Change, pick the
  coin and the amount; Klyro turns it into naira and pays the bank, so there is no need to change it to USDC first. You see about
  how much the bank gets, and the least, after Klyro's fees; the rate is fixed when the coin arrives. XLM takes two approvals,
  the others one. If the swap can't finish the coin comes back; if the bank payout can't, you get USDC in your Klyro balance.
  INJ can't go straight to a bank yet: swap it to USDC first. Apps built on Klyro Connect can cash out for their users the same way.
- Klyro has no dollar card, and no date for one. Nobody can order one or pay for early access; anyone selling one is not
  Klyro.
- Send picks which of your dollars (USDC or USDT) pay, so you need not know what network they are on: dollars already on the network it is going to first, otherwise the cheapest single balance that covers the amount. It shows the choice, the fee and the least that arrives before you confirm, and Change lets you pick another coin. Dollars on Solana count only on a phone or tablet, where Solana can sign, and only with a little SOL there for its fee. One payment comes from one network: if no single one holds enough, Klyro says the most you can send at once. Klyro never moves your money between networks by itself.
- Sending to an address on another network (Send): it can be paid with what you hold on Stellar, Sui, Base or Monad. Money already on that network, such as MON to a Monad address, goes straight there in seconds for a small network fee; otherwise it crosses over, which takes minutes. For an 0x address, check the network shown before you send: the same address works on several. A Stellar address can be paid from your Stellar balance, or with coins you hold on Base, Monad or Sui (Klyro offers this when your Stellar dollars are short, or tap Change): the person gets USDC, usually within a few minutes, after Klyro's fee. If they can't take USDC, it lands in your own balance. You see about how much they receive before you confirm, and the receipt shows it.
- Claim links (Send, then Link): put USDC or XLM on Stellar, USDC or SUI on Sui, USDC or ETH on Base, or USDC or MON on Monad, in a link and share it. The first person to open it and claim gets the money; it works once, and after that the page says Already taken. They can claim into Klyro or paste an address from another wallet; Sui links also open in Slush. The sender can cancel until it is claimed. Stellar links expire after 1, 7 or 30 days; links on Sui, Base and Monad don't. On Base and Monad the network fee is paid when the link is made and covers the claim; cancelling is free. Anyone who has the link can claim it, so share it only with the person it is for. A link can only be shared again from the device that made it.
- Giveaways (Send, then Link, then Many people): one link that gives 2 to 100 people the same amount of USDC or XLM each. One share per Klyro wallet, first come first served, for 1, 3 or 7 days. It is approved once for the total; the money stays in the giver's balance until someone claims, so a claim fails if the balance is too low. Each claim adds the 0.01 USDC fee to the giver's next payment. It can be cancelled at any time; shares already taken are not returned. One person with several wallets could take several shares.
- Swap: change one token for another inside your wallet. Coins held in the Base or Monad wallet (MON, ETH, USDC) can also be swapped into USDC in your Klyro balance; a cross-chain swap network does it and refunds to that wallet if it cannot finish. A swap of USDC from the Klyro balance into a network's own coin, such as ETH on Base, takes one approval, from 1 USDC. Every fee is shown first. If the swap can't be made at the price agreed to, everything paid, the fee included, comes back to the Klyro balance, which can take up to 20 minutes.
- My Mix (from Home's command list, or Portfolio, then Choose my mix): pick how your money is split between dollars and BTC, ETH, XLM, SUI, MON and INJ. Klyro compares it with what you hold on every network and lists the swaps that bring it back, filled in; you check and approve each one, and nothing is swapped by itself. Swaps under 5 dollars are left out. GNOT is not counted. The choice is kept on that device only. Coins can lose value; it is not advice.
- Notifications: in Settings, or on the screen of a swap that is on its way, turn on notifications for this device. It gets one when a swap between networks lands or comes back, and when your computer needs you to approve something. On iPhone, Klyro must be on the Home Screen first.
- Send recognises an address as you type or paste it: it names the network, warns about a mistyped address, and when several networks share the address it marks the ones where that address already holds money. Sui, Aptos and Starknet addresses can look the same, so when it cannot tell, it asks.
- Your year (menu, Explore): a summary of the year in dollars: money in and out, people paid, busiest month, biggest payment, swaps, and how the naira price of $1 moved. Only the account owner sees it; the WhatsApp share text never includes amounts or names.
- Monthly budget: on the This month card, set a dollar budget and see how much is left. It is kept on the device only and never blocks a payment.
- Receipts show each payment in naira at that day's market rate, for people who keep records in naira.
- Spending (from This month on Home): each month by your tags, biggest payments, today, people you pay most, and a printable report.
- Rates also shows buy and cash-out rates, the cheapest weekday for the dollar (from past prices, not a forecast), what a naira amount buys, your average cost per dollar, and a fee calculator.
- Requests can be numbered invoices with items to print, carry your own message, be repeated with Again, and show who owes you. A price list (kept on the device) makes a link for a product in one tap.
- People: pin favourites to the top of Send, save birthdays for a Home reminder (on the device only), say thanks for money in, split a bill by percentage, and track a group's shared spending on Split (only shows who owes whom; nothing is sent).
- Statement can search, filter by tag, print every receipt of the month, and make a proof-of-funds letter of today's balance.
- If the NIN check fails or buying with naira is off, Buy shows another way in: buy USDC or XLM on any exchange, withdraw on the Stellar network to the wallet's deposit address with its memo (both needed). No NIN check with Klyro; the exchange sets its own fees.
- Sending to an exchange deposit address (Binance, Kraken and about a hundred others, or any address that sets the SEP-29 memo-required flag) without a memo is blocked at the review, because the exchange could not credit it. Add the exchange's numeric memo in the Memo field on Send.
- Address poisoning guard: a payment to an address that starts and ends like one you've paid but differs in the middle is blocked at the review. Money in from such an address is marked "Likely scam" in activity, its address can't be copied there, and Say thanks is hidden.
- The public Transparency page (/transparency, linked in the site footer) shows Klyro's factory contract, the account code hash, the fee payer and its balance, wallet and payment totals, how naira buys and cash-outs ended in the last 30 days, and any paused network. Totals only.
- Home can be customised: four shortcuts, a simple layout, pinned tokens. Settings has Dark at night.
- Market shows the market mood, and each coin has a regular-buying calculator, a price target, notes and a comparison. These are summaries of past prices, not advice.
- Cross-chain: send USDC to another network.
- Recipients: people and accounts you pay often.
- Payday (menu): each USDC payment from someone else, shared out as the owner set: keep, a share for people, a share for
  the bank. People's shares are sent by themselves, up to a limit the account enforces, for up to 30 days. The bank share
  waits in the wallet until the owner approves a cash-out. Swaps, refunds and dollars bought with naira are not split.
  Stop one person or cancel the whole split there.
- Automations: rules that run by themselves. "Split incoming" sends a share of money that arrives
  to someone; "Sweep above" moves anything over an amount; "Price trigger" acts when a price
  crosses a level. Each rule is capped by the account contract to one token, one recipient and a
  total, until it expires.
- Security: Limits (per payment and per day), the allowlist (only pay addresses you approved),
  Lock (freezes every payment until you unlock with your fingerprint or face), Devices and apps (passkeys on
  other devices, signed-in apps), Sign-in and backup, Recovery (what gets you back
  in if you lose every device: guardians, or a code sent to your email where Klyro has switched that on,
  for your account on Stellar, after a wait you can cancel; and a recovery code, for Base, Monad, Injective,
  Bitcoin and Gno.land, and Sui where that is switched on), and Activity (security events).
- Lost device: where Klyro has switched email recovery on, adding Klyro as a guardian, with a verified email, is a step of
  making a wallet, and accounts made before are asked the same the next time they open Home. Only the owner can approve it. It is recommended, not required, and can be turned off in Security, Recovery. Someone who lost their
  device opens /recover-wallet on a new one and enters that email and the code sent to it; after a wait of at least 48 hours
  the account opens there. Lost the
  email too: at /recover-wallet they choose "No email" and get a code to give Klyro support. If Klyro is a guardian of the
  account and is sure who they are, it approves that phone; the wait still runs and the old device can cancel. Nobody can skip
  the wait, and an account where Klyro is not a guardian cannot be brought back by Klyro at all.
- Klyro as guardian of the other networks (Security, Recovery, Protect these networks): the recovery code is cut in two. You
  keep one half and Klyro the other; neither opens anything alone, so Klyro cannot take the money. After losing every device,
  recover the Klyro account on Stellar first (that has the wait you can cancel), then type your half at /recover-code. Each
  network with money needs one approval to be covered (Sui two). Klyro cannot give back a half you lose. You can also
  keep the whole code yourself: it then works at once, for anyone who has it.
- Night guard (Security, Lock): off until the owner turns it on. They pick hours (11pm to 6am to start with) and a dollar
  total that can leave in one night, across Stellar, Sui, Base and Monad together. Anything over it is refused until the
  hours end, and so are new app keys and PINs. A payment on Stellar can wait: Klyro reminds them in the morning and they
  approve it then, or cancel it. A change made during those hours starts when they end. Automations, Payday shares and
  recurring payments set up earlier still run. Klyro's server enforces it, not the account contract, and it does not
  cover Bitcoin or Gno.land.
- Klyro ID (menu, or Settings): one name, like victor@klyro, that people type or scan to pay you
  instead of an address. One free ID each, kept for good; short names and some words are premium and
  rented by the year, and give nothing extra but the name. You choose which networks it takes money on
  (Stellar is always on). The person paying picks the network and Klyro finds the right address there;
  signed-in Klyro users can look up your address on the networks you switch on. You can pick
  a free ID at most twice in any 30 days; after a change the old name still pays you for 90 days and nobody else can take it. From
  outside Klyro, people open your payment link (klyro.usestakesync.xyz/pay/victor) and pay from any wallet: Stellar works
  at once, other coins arrive as USDC minus the conversion fee, and a switch on the Klyro ID page lets the link show your
  own addresses on your other networks, for USDC, USDT and each network's own coin. Typing victor@klyro into another wallet does not work. Businesses get
  a verified badge on it once Klyro has verified them under Developers.
- Settings: profile, phone number, delete account.
- Dollar rate: today's naira per dollar.
- Invite friends: your invite link.
- Developers: Klyro Connect and the developer console, for apps that want Klyro accounts.
  An app can propose a schedule or ask to see your balance and payments. Nothing happens until you
  approve it in the Klyro popup. Stop a schedule in Automations, and stop sharing in Security. Through the API an app can
  also prepare a transfer of one coin on its own network, such as MON to MON, for the sender's own wallet to sign,
  and ask to be paid in such a coin at its own address.

## Fees, in general

Fees are always shown on the review screen before you confirm, and the exact numbers are in "Live
facts". The network fee is paid in USDC from the payment (check Live facts: free daily
transactions exist only if it lists them). You never need XLM or another token for gas.

## Getting help

The status page (/status, linked in the site footer) shows whether naira payments, coin swaps, USDC transfers
and Stellar are working right now, and which coins are limited.

If something went wrong with a payment, open it in History: it shows where it is (Pending,
Processing, Completed, Refunded or Failed). Naira payments that fail are refunded. For anything
else, the person should contact Klyro support from the Klyro website.
Names on naira orders are checked against the UN and Nigerian sanctions lists, as the law asks. If Klyro says it can't take
a naira order, the person should write to Support; do not guess at the reason.
Klyro is run by StakeSync Limited, a Nigerian company (RC 10096209). Questions about licences go to Support.

## Safety

Klyro staff and this assistant will never ask for your fingerprint or face, PIN, NIN, one-time codes or
recovery details. Anyone who does is not Klyro.
`.trim()
