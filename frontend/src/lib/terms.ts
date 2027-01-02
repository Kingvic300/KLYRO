/** The terms' words, shown at /terms. They must match what the app does: change them in the same commit as the code. */
import { COMPANY, companyRows } from './company'
import type { LegalDoc } from './legal'

export const TERMS: LegalDoc = {
  title: 'Terms and conditions',
  updated: '2027-01-02',
  intro: 'The agreement between you and Klyro. It says what Klyro does, what stays in your hands, what happens when a payment goes wrong, and what each of us is responsible for.',
  short: [
    ['You control the money', 'Only your passkey can approve a payment. Klyro cannot spend for you, and cannot get you back in without a recovery method you set up.'],
    ['Payments are final', 'A blockchain payment cannot be called back. Check the person, network and amount before you confirm.'],
    ['Fees come first', 'You see Klyro’s fee and what will arrive before you approve.'],
    ['Not a bank, not audited', 'Klyro is not a bank, balances are not insured, and its contracts have had no outside audit. Keep amounts small.'],
  ],
  sections: [
    { id: 'agree', title: 'Agreeing to these terms', body: [
      `“Klyro”, “we” and “us” mean ${COMPANY.name} (RC ${COMPANY.rc}), the Nigerian company that runs klyro.usestakesync.xyz and the services on it. By making an account, paying through a Klyro page, claiming a link or using the API, you accept these terms and confirm you have read the privacy policy.`,
      'If you use Klyro for a business, you confirm you are allowed to accept for it, and “you” includes that business. If you do not agree, do not use Klyro. You can move money out of an existing account and close it.',
    ] },
    { id: 'what', title: 'What Klyro is', body: [
      'Klyro is software for holding, receiving, swapping and sending digital money, buying it with naira, cashing out to Nigerian banks and paying bills. Your main account is a smart contract on the Stellar network. The same passkey also gives you wallets on some other networks.',
      'Klyro prepares a payment and shows it to you. Your passkey approves it. The network carries it out. We may refuse to pass on a payment, but we cannot change one you signed or create one you did not.',
      'Klyro is not a bank, broker, investment adviser or insurer. It pays no interest and offers no loans, shares or investment products. Digital money held through it is not a bank deposit and is not covered by the Nigeria Deposit Insurance Corporation or any similar scheme.',
    ] },
    { id: 'eligible', title: 'Who can use it', body: [
      { list: [
        'You must be at least 18 and able to enter a contract.',
        'You must not be on a sanctions list that applies to Klyro or its providers, or act for someone who is.',
        'Using digital money must be legal where you are.',
        'Naira services need a Nigerian phone number, a NIN, and a bank account in your own name.',
      ] },
      'Names on naira orders are checked against the United Nations and Nigerian sanctions lists. We refuse an order when a name closely matches, until a person has looked at it, and we may not be allowed to say why. Write to Support if an order is refused.',
      'One NIN verifies one Klyro account. Using somebody else’s identity, even with their permission, ends your access to naira services.',
    ] },
    { id: 'passkey', title: 'Your passkey', body: [
      'Anyone who can unlock your device and use its passkey can approve payments, and the network will treat them as yours. Keep a screen lock on, do not add another person’s face or fingerprint, and remove lost devices under Security.',
      'Klyro does not hold a spare key. If you lose every device and set up no recovery, your money may be out of reach for good. We cannot reset a passkey, however well you prove who you are.',
      'If you think someone has access, use Lock at once from any signed-in device, then remove the unknown device and write to Support.',
    ] },
    { id: 'recovery', title: 'Getting back in', body: [
      { rows: [
        ['Guardians', 'People or devices you choose to help move your Stellar account to a new passkey. A waiting period runs first, during which you can cancel. Choose guardians who would not act together against you.'],
        ['Klyro as a guardian', 'If you add Klyro, it can approve a new device for your Stellar account after a code sent to your email, or, if you lost that email too, after Klyro support checks who you are. The same wait runs, you are told at once, and you can cancel. Klyro may refuse if it is not sure it is you. You can remove Klyro at any time in Security.'],
        ['Email recovery', 'A code sent to a confirmed address, where Klyro has switched this on. It covers only the Stellar account and has a waiting period too.'],
        ['Recovery code', 'Opens Base, Monad, Injective, Bitcoin and Gno.land, and Sui where we have switched that on. Kept whole, it works immediately for anyone who has it, so keep it on paper, offline. Kept in two halves, you hold one and Klyro the other: neither works alone, and Klyro gives its half only to a device that already opens your Klyro account. Klyro cannot replace a code or a half you lose.'],
        ['Sui', 'Tied to the passkey that made it. No recovery method covers it today.'],
      ] },
      'Recovery is optional and never set up for you. Choosing to go without it is your risk to take.',
    ] },
    { id: 'networks', title: 'Networks do not all work alike', body: [
      'Spending limits, the approved-recipient list and the account lock are enforced by the contract on Stellar. They do not protect wallets on Sui, Base, Monad, Bitcoin or Gno.land. Keep larger amounts on Stellar if you depend on those protections.',
      'Night guard, when you turn it on, is enforced by Klyro’s server on Stellar, Sui, Base and Monad. Payments you scheduled earlier still run during those hours.',
      'The same 0x address exists on many networks. Sending to the right address on the wrong network may lose the money. Coins Klyro does not support, sent to one of your addresses, may not show in the app, and we do not promise to recover them.',
      'We do not run these networks. They can slow down, change their rules, split or stop, and we may pause one when it looks unsafe.',
    ] },
    { id: 'paying', title: 'Sending money', body: [
      'Before you approve, a review screen shows the recipient, amount, network and fees. That screen is what you are agreeing to. Read it even when you have paid the person before.',
      'Once a network accepts a payment, it is final. We cannot reverse it, freeze it at the other end or make a stranger return it. We can help you find out where it went.',
      'Klyro blocks some payments that look like a mistake, such as an exchange deposit without its memo or an address made to resemble one you know. This catches common errors, not all of them, and the absence of a warning is not an approval.',
      'A payment marked pending has not failed. Do not send it again until its status changes.',
    ] },
    { id: 'receive', title: 'Receiving money and your Klyro ID', body: [
      'Give people the address for the network they are sending on. When a payment page lets someone pay with another coin, that coin is converted and you receive USDC, less the fee shown to the payer.',
      'A Klyro ID points to your account. Most names are free. Short names and listed words cost a yearly price, shown when you choose; paying buys the name and nothing else. An unpaid premium name ends when its term does.',
      { list: [
        'You may pick a new free name at most twice in 30 days. An old name keeps paying you for 90 days after a change.',
        'You may not take a name to pose as a person, brand or public body, or to resell it.',
        'We may take back a name that misleads people or breaks someone’s rights. If you paid for it and did nothing wrong, we return the unused part.',
        'A verified badge says Klyro checked a business’s identity. It does not vouch for what the business sells.',
      ] },
    ] },
    { id: 'links', title: 'Claim links, giveaways and requests', body: [
      'A claim link is cash in the form of a web address. The first person to open it and claim gets the money. If it reaches the wrong person, that claim stands.',
      { rows: [
        ['Cancelling', 'You can cancel a link until it is claimed. Links on Stellar also end after the number of days you chose, and the money can then be taken back. Links on Sui, Base and Monad have no end date.'],
        ['Giveaways', 'The money stays in your balance until each person claims, so a claim fails if you have spent it. The limit is one share per account, not per human being: one person with several accounts may take several shares.'],
        ['Requests and invoices', 'A request asks for money; it is not proof of a debt. Klyro does not check that an invoice is honest or collect it for you.'],
      ] },
      'You are responsible for the rules of any promotion you run with a giveaway, including laws on prizes and advertising.',
    ] },
    { id: 'swaps', title: 'Swaps and moving between networks', body: [
      'A swap shows an estimate and a minimum. Prices move while it runs, so you may receive anything from the minimum upwards. Approving means you accept that range.',
      'Moving between networks relies on outside systems and commonly takes minutes. If a swap cannot be completed, the money goes back without your having to ask. Depending on the route it returns to the wallet it came from or to your Klyro balance, as the review screen says.',
      'In a swap from your Klyro balance into another network’s own coin, a failure returns Klyro’s fee as well. On other routes the network’s cost of the attempt may be lost. You carry any change in market price while money is on its way or being returned.',
    ] },
    { id: 'buy', title: 'Buying with naira', body: [
      { list: [
        'Pay the exact amount, from a bank account in your own name, to the account number shown for that order, before it expires.',
        'Every order has its own account number. Never reuse an old one or pass it to someone else.',
        'The price is set by the live rate and includes the provider’s charge. Your bank may add its own transfer fee.',
        'Delivery follows once the provider confirms your transfer. A bank delay is outside our control.',
      ] },
      'If an order cannot be delivered after your naira arrives, it is refunded. A payment that is late, for the wrong amount or from another person’s account may be held while the provider checks it, and may be returned to where it came from.',
      'Do not buy for a stranger who promises you something in return. That is a common way of using your name to move stolen money.',
    ] },
    { id: 'cashout', title: 'Cashing out to a bank', body: [
      'We show the account holder’s name before you confirm. Check it. A cash-out to the account you approved is complete when that bank is credited, even if you chose the wrong account.',
      'The rate for cashing out differs from the rate for buying. If the bank payment fails, your digital money comes back to your account, with Klyro’s fee. Limits per cash-out are shown on the page and may be lower while we check something unusual.',
    ] },
    { id: 'bills', title: 'Bills', body: [
      'Airtime, data, electricity and TV are supplied by the companies named on the bill, not by Klyro. Check the phone, meter or smartcard number: a top-up delivered to the number you entered cannot be undone.',
      'Failed bills are refunded. For a delivered bill that does not work, such as an electricity token the meter rejects, the supplier must put it right; we will give you the reference you need.',
    ] },
    { id: 'automatic', title: 'Payments that run by themselves', body: [
      'Recurring payments, automations, Payday shares and app schedules act without asking each time. You approve them once, with one coin, a set recipient, a total limit and an end date, and the account contract holds them to that.',
      'They run only while there is enough money and the network is working. A missed run does not make Klyro responsible for what you owed. Check them now and then, and cancel any you no longer want; cancelling does not recall what was already sent.',
    ] },
    { id: 'fees', title: 'Fees', body: [
      { rows: [
        ['Klyro’s fee', 'Charged on swaps, naira purchases, cash-outs and moves between networks, and on some payments to businesses. Shown as its own line before you approve.'],
        ['Network fee', 'The cost of using a blockchain. Klyro may pay it first and take it from your balance in USDC or that network’s coin.'],
        ['Provider’s fee or rate', 'What an outside company charges, included in the amount you will send or receive.'],
        ['Small amounts owed', 'Where a network cost could not be taken at the time, such as a giveaway claim, it is added to your next payment.'],
      ] },
      'We may change our fees for future payments. A payment you have already approved keeps the fee you saw. Except where these terms promise a refund, a fee pays for work done and is not returned.',
    ] },
    { id: 'refunds', title: 'When something goes wrong', body: [
      'Money that cannot be delivered is sent back automatically wherever the system allows it. History shows each stage, and an item marked Refunded carries the transaction that returned it.',
      'If we find that a fault in Klyro caused a wrong charge or stopped a refund, we will correct it. If money reaches your account by our error or a provider’s, it is not yours: tell us, and do not spend it. We may ask for it back or set it against a refund we owe you.',
      'Write to Support as soon as you can, with the transaction number. The older a problem is, the less a bank or provider can do.',
    ] },
    { id: 'money', title: 'Prices and digital money', body: [
      'USDC is issued by Circle, not Klyro, and is meant to be worth one US dollar. That could fail, and Circle can freeze USDC at an address. XLM, ETH, MON, SUI, BTC, GNOT and other coins can lose most of their value quickly.',
      'Balances shown in naira or dollars are estimates from market prices. Charts, calculators and “cheapest day” figures describe the past. None is a prediction or advice.',
      'Seeing a coin listed does not mean we recommend it. Decide for yourself, and do not put in money you cannot afford to lose.',
    ] },
    { id: 'risks', title: 'Risks you accept', body: [
      { list: [
        'Klyro’s contracts and code could contain a fault that causes loss. They have not been audited by an outside firm.',
        'Networks, bridges, trading pools and coin issuers can fail or be attacked.',
        'A provider can stop a service, freeze an order for checks or close.',
        'Law on digital money may change and limit what we can offer or what you can do with your coins.',
        'Fraudsters may copy our name. The only address for the app is klyro.usestakesync.xyz.',
      ] },
      'These risks exist even when everyone does their job properly. Start small, and learn how a payment works before sending one that matters.',
    ] },
    { id: 'rules', title: 'What you must not do', body: [
      { list: [
        'Launder money, pay for crime or terrorism, or get around sanctions.',
        'Deceive people, run a pyramid or “double your money” scheme, or collect money under a false name.',
        'Buy or cash out for others as a business without the licence that needs.',
        'Pay for the sexual exploitation of anyone, illegal weapons or drugs, or stolen goods or data.',
        'Lie in an identity check, lend or sell your account, or open several to dodge a limit.',
        'Attack Klyro, overload it, look for other people’s data or bypass a security control.',
        'Copy Klyro’s name or screens in a way that makes people think you are us.',
      ] },
      'Looking for security faults in good faith is welcome. Use only your own accounts, take no one’s money or data, and report privately through Support before telling others.',
    ] },
    { id: 'stop', title: 'When we can limit or stop service', body: [
      'We may refuse a payment, pause a feature, lock an account inside Klyro or end access if we reasonably believe there is fraud, a security danger, a broken rule in these terms, or a legal order. We will tell you why unless the law or an investigation prevents it, and Support will review it if you object.',
      'A lock applied by Klyro stops our service from passing on your payments. It does not transfer your money to us or change who owns it. An order already with the naira provider may be held under that provider’s own legal duties.',
      'We may also withdraw a feature or close Klyro altogether. If we close by choice, we will give notice that leaves reasonable time to move your money.',
    ] },
    { id: 'close', title: 'Closing your account', body: [
      'You can delete your account in Settings once it is empty and nothing is in progress. The empty contract stays on the blockchain. Do not send money to the old addresses afterwards.',
      'Parts of these terms that need to continue, such as money owed, responsibility and disputes, still apply after closing. The privacy policy explains which records remain.',
    ] },
    { id: 'providers', title: 'Companies behind the service', providers: true, body: [
      'Klyro keeps its screens simple and does not always name who carries out each step. This list does. Their own terms may apply to their part.',
    ] },
    { id: 'outside', title: 'Our part and theirs', body: [
      'We choose providers with care, pass on your instructions correctly and help when one of them fails you. We do not control their systems, and we are not responsible for a loss caused only by a provider, bank, network or coin issuer acting on its own.',
      'Links to explorers, wallets and other sites are for convenience. We do not run them. Pasting an address or signing in elsewhere is between you and that site.',
    ] },
    { id: 'helper', title: 'The in-app helper', body: [
      'The helper is an AI and can be wrong. It explains how Klyro works. It cannot act on your account, and what it says does not change these terms or the figures on a review screen. When the two disagree, trust the review screen.',
    ] },
    { id: 'connected', title: 'Apps you connect', body: [
      'Independent businesses build on Klyro. Connecting to one is your choice, and what you buy there is a contract with that business. Klyro does not judge its goods, deliver them or settle a quarrel about quality.',
      'An app can ask for a payment, a schedule or a view of your account. Each needs your approval on a Klyro screen, at Klyro’s own web address. Never approve a request you did not start.',
    ] },
    { id: 'developers', title: 'Developers and the API', body: [
      'Access to Klyro Connect is by approval and can be withdrawn for misuse. There is no test mode: calls move real money.',
      { list: [
        'Keep API keys and webhook secrets on your server. You answer for anything done with them until you replace them.',
        'Check every webhook’s signature and credit a customer once, only when the order is delivered.',
        'Tell your customers who handles their identity details, get any consent the law needs, and do not store their NIN.',
        'Show the full price, including your own fee, before a customer pays.',
        'If an order is delivered to your settlement address in place of your customer’s, pass the money on or credit the customer.',
        'Do not say Klyro endorses, audits, insures or licenses your product.',
      ] },
      'Changes to API amounts, fees or the meaning of a field are announced in the changelog at least 30 days ahead. Replaced fields keep working for at least 90 days. We may act sooner when safety or the law demands it.',
      'Tools for AI agents return information and unsigned transactions. Whoever signs one is responsible for reading it.',
    ] },
    { id: 'content', title: 'Ownership', body: [
      'Klyro’s source code is public under the MIT licence, which governs copying and changing it. That licence does not cover the Klyro name, logo or mascot, or give any right to another company’s marks shown in the app.',
      'Notes, invoices, names and messages you write stay yours. You allow us to store and show them as needed to run the service. If you send an idea for improving Klyro, we may use it without paying.',
    ] },
    { id: 'tax', title: 'Tax and records', body: [
      'Working out and paying tax on what you earn, swap or sell is up to you. Statements, receipts and naira values in the app are there to help. They are not tax advice or audited accounts, and a proof-of-funds letter shows a balance at one moment only.',
    ] },
    { id: 'availability', title: 'No promise of perfection', body: [
      'We work to keep Klyro running and correct, but provide it as it is and as available. As far as the law allows, we make no promise that it will always be up, free of faults or fit for a particular purpose. If a payment is urgent, have another way to make it.',
    ] },
    { id: 'liability', title: 'Limits on responsibility', body: [
      'We are not responsible for losses caused by a payment you approved in error, a lost or shared passkey or code, a market price, or events we could not reasonably control, such as a network failure, a bank outage, war or a change in law. Nor do we answer for lost profit, lost opportunity or other indirect loss.',
      'If we are found responsible for a loss, the most we owe is the larger of the amount of the payment concerned and the Klyro fees you paid in the 12 months before it.',
      'Nothing here removes responsibility for our own fraud or serious wrongdoing, or takes away a consumer right that cannot be given up by contract, including rights under the Federal Competition and Consumer Protection Act.',
      'If you use Klyro to break the law, or misuse the API, and someone makes a claim against us because of it, you agree to cover the reasonable cost of that claim.',
    ] },
    { id: 'disputes', title: 'Settling a dispute', body: [
      'Write to Support first. Say what happened and what you want done. Most problems are a payment that can be traced, and we would rather fix it than argue.',
      'These terms follow the law of the Federal Republic of Nigeria, and its courts can hear a dispute we fail to settle. If you live elsewhere and your local law gives you protections as a consumer, you keep them. You may also take a complaint to a regulator without writing to us first.',
    ] },
    { id: 'changes', title: 'Changes to these terms', body: [
      'We may update these terms as Klyro changes. The date above shows the latest version. For a change that takes something away from you, we will give notice in the app before it applies. Continuing to use Klyro after that means you accept it; if you do not, move your money out and close the account.',
      'A change never alters a payment you approved earlier.',
    ] },
    { id: 'general', title: 'How to read this agreement', body: [
      'If a court finds one part invalid, the rest stands. If we do not enforce a part once, we may still do so later. You may not hand your agreement to someone else without our consent. We may pass ours to a company that takes over Klyro, and it must honour these terms.',
      'If this text is translated, the English version decides. Notices to you appear in the app or go to your confirmed email.',
    ] },
    { id: 'contact', title: 'Contact', body: [
      { rows: companyRows },
      'Open Support in the Klyro app. For a payment, include its transaction number. We will never ask for your passkey, PIN, NIN, one-time code or recovery code, and never start a call or chat asking you to move money “to keep it safe”.',
    ] },
  ],
}
