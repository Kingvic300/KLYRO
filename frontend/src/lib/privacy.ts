/** The privacy policy's words, shown at /privacy. Every line describes what the code does: change it in the same commit as the code. */
import { COMPANY, companyRows } from './company'
import type { LegalDoc } from './legal'

export const PRIVACY: LegalDoc = {
  title: 'Privacy policy',
  updated: '2027-01-02',
  intro: 'What Klyro knows about you, where it came from, who else sees it, how long it stays and how to get rid of it. It covers the Klyro app, website, payment pages, developer console and API.',
  short: [
    ['Making an account takes no name', 'You can open an account, receive and send without giving a name, email or phone number.'],
    ['Naira needs an identity check', 'Buying with naira asks for your name, phone, email, NIN and date of birth. Your full NIN and date of birth are not kept by Klyro.'],
    ['Blockchains are public', 'Anyone can see the payments of an address, for good. Klyro cannot hide or erase them.'],
    ['No ads, no trackers', 'Klyro has no advertising or analytics scripts, sets no tracking cookies and does not sell your data.'],
  ],
  sections: [
    { id: 'who', title: 'Who this policy is about', body: [
      `“Klyro”, “we” and “us” mean ${COMPANY.name} (RC ${COMPANY.rc}), the Nigerian company that runs klyro.usestakesync.xyz. We decide why and how the data described here is used, which makes us its data controller under the Nigeria Data Protection Act 2023.`,
      '“You” may be someone with a Klyro account, someone paying a Klyro user from another wallet, someone opening a claim link, a developer, or a customer of an app that uses Klyro. Where the answer differs between them, the section says so.',
      'Some companies that help with a payment also decide for themselves how they use what they receive, usually because the law tells them to keep it. The naira provider is the main one. Their own policies apply to that part.',
    ] },
    { id: 'signin', title: 'Your account and how you sign in', body: [
      'Klyro uses passkeys. Your phone or computer checks your face, fingerprint or PIN by itself and then signs a message. Klyro receives the signature. It never receives your fingerprint, a picture of your face, or your device PIN.',
      { list: [
        'The public half of each passkey, and its credential number. These prove a signature is yours and cannot be used to sign.',
        'A label for each device, the date it was added, when it was last used and when it was removed.',
        'Your account address on Stellar, and the addresses made from the same passkey on Sui, Base, Monad and other networks.',
        'If you make a Bitcoin or Gno.land wallet, its address. The private key is worked out on your device and is not sent to us.',
        'The app you came through, if you made your account inside another business’s app.',
      ] },
      'A passkey may be copied between your own devices by Apple, Google, Microsoft or a password manager. That happens in your account with them, under their terms.',
    ] },
    { id: 'profile', title: 'Things you choose to add', body: [
      { rows: [
        ['Klyro ID', 'The name you pick, such as ada@klyro, the networks you accept money on, and the history of the name. People can look it up to pay you.'],
        ['Email', 'Used for security alerts, recovery notices and payment messages once you confirm it with a code. Codes are short-lived.'],
        ['Phone number', 'Where linking is switched on, a Nigerian mobile number you prove is yours with an SMS code, so people can pay you by number. The code is stored only in scrambled form.'],
        ['Avatar', 'The number of the drawing you picked. We do not ask for a photo.'],
        ['Notes and tags', 'Words you attach to a payment to remember what it was for.'],
        ['Notifications', 'The address your browser gives us for delivering notifications, its public keys and a device label. We keep the newest ten per account.'],
      ] },
      'None of these is needed to hold, send or receive money. Do not put anything in a note, payment message or support chat that you would not want our staff to read.',
    ] },
    { id: 'identity', title: 'Identity checks for naira', body: [
      'Before your first naira purchase we ask for your first and last name, email, Nigerian mobile number, NIN, date of birth, and a bank account in your own name. The naira provider needs most of these to meet Nigerian rules on knowing its customers; the table says what goes where.',
      { rows: [
        ['Your NIN', 'Sent once to the naira provider. Klyro keeps the last four digits and a one-way code made from the number with a secret key. The code lets us notice when the same NIN is used on a second account, and recognise you if you pay naira in an app that uses Klyro, so you are not checked twice. The number cannot be read back from it.'],
        ['Your date of birth', 'Used at that moment to check you are 18 or older. Not stored by Klyro.'],
        ['Your bank account', 'The bank tells us the holder’s name. Klyro keeps the bank, that name and the last four digits.'],
        ['Sanctions check', 'Your name, and the year you were born, are compared on our own server with the United Nations and Nigerian sanctions lists. Your details are not sent to either.'],
        ['Your name, email and phone', 'Kept with your account and shared with the naira provider.'],
      ] },
      'We compare the name you typed with the name your bank holds. A difference does not refuse you automatically; it marks the check for a person to review.',
      'Records made under an earlier naira provider may include a full name, the type and last four digits of an ID, a refund bank with the last four digits of its account, and an encrypted copy of the details that provider required.',
    ] },
    { id: 'payments', title: 'Payments and orders', body: [
      'To carry out a payment, show it in your history and put it right when it fails, we record the addresses on each side, the coin, amount, fee, time, network, transaction number and status. What else we keep depends on the kind of payment:',
      { rows: [
        ['Buying with naira', 'The naira amount, rate, the bank account you were told to pay into, and the provider’s order number.'],
        ['Cashing out', 'The bank, account holder’s name and last four digits, a one-way code made from the account number, the rate and the result. The holder’s name is compared with the sanctions lists. The full account number goes to the naira provider so it can pay.'],
        ['Bills', 'The product, amount, and the phone, meter or smartcard number being paid for. For electricity, also the token you buy.'],
        ['Requests and invoices', 'Who is asking, the amount, message, any items and due date, and who paid.'],
        ['Claim links and giveaways', 'The amount, coin, expiry, and which account or address claimed. For giveaways, one share per account.'],
        ['Automatic payments', 'The rule, who it pays, its limit and end date, and an encrypted key that can do only that.'],
        ['Swaps and other networks', 'What went in, what should come out, the least you agreed to, and where a refund goes.'],
      ] },
    ] },
    { id: 'technical', title: 'Technical records', body: [
      'Each request to our server leaves a log line: the time, the page or route, whether it worked, how long it took and a request number. Sign-in keys, codes and long private links are removed before a line is saved. Our searchable copy of these logs is deleted after 14 days.',
      'We turn your IP address into a scrambled code with a secret key, and use that code to slow down abuse and to note where security events such as sign-ins came from. We do not work out your location from it. The hosting network carries your real IP address, as every website’s must.',
      'Error reports hold the technical fault and the route it happened on, grouped by kind. They are not used to profile you.',
    ] },
    { id: 'device', title: 'What stays on your device', body: [
      'Klyro does not set cookies. It uses your browser’s own storage for things the app needs to work:',
      { list: [
        'which account this device opens, and your theme, layout and shortcuts',
        'saved recipients, birthdays, your monthly budget, a price list, and coins you watch',
        'bank accounts you chose to save for cash-outs, with the full account number and the holder’s name',
        'the secret part of claim links you made, which is why only the same device can share one again',
        'recent balances, so the screen is not empty while it loads',
      ] },
      'Erasing the browser in Settings, or clearing site data, removes these. Your account and money are not affected, but an unclaimed link or a list that existed only there is lost.',
    ] },
    { id: 'public', title: 'What the public can see', body: [
      'Stellar, Sui, Base, Monad, Bitcoin and the other networks are public records copied across the world. An address, its balance and each payment can be read by anyone, now and in the future. Your name is not written there by Klyro, but once someone knows an address is yours they can follow it.',
      'Sharing a Klyro ID ties a name to your address. Opening klyro.usestakesync.xyz/pay/ followed by a name shows where to pay that person. A switch on the Klyro ID page decides whether your addresses on other networks are shown there.',
      'Anyone holding the link to a receipt, invoice, request or giveaway can open it. A claim link is different: whoever has it can take the money, so treat it like cash.',
      'The Transparency page publishes totals, such as how many accounts exist and how many cash-outs ended well. It names nobody.',
    ] },
    { id: 'why', title: 'Why we may use your data', body: [
      { rows: [
        ['To do what you asked', 'Opening your account, moving money, finding who a Klyro ID belongs to, showing history, answering support. We could not provide the service without this.'],
        ['Because the law requires it', 'Identity and sanctions checks for naira, looking over naira orders for signs of money laundering, keeping identity and payment records, reporting to the Nigerian Financial Intelligence Unit, and answering a valid order from a court or regulator.'],
        ['For a legitimate interest', 'Keeping accounts safe, stopping fraud and repeated abuse, fixing faults, and knowing whether the service works. We use the least detail that does the job.'],
        ['With your consent', 'Notifications, a linked phone number, and letting another app see your account. You can take each of these back in the app.'],
      ] },
      'We do not use your payments to advertise to you, build a credit score, or train an AI model.',
    ] },
    { id: 'share', title: 'Who else receives data', body: [
      'A company gets data only when you use the feature it runs, and only what that feature needs.',
      { rows: [
        ['Linq', 'Naira purchases, cash-outs, bills. Receives your name, email, phone and NIN for the check, bank details for a payout, and the order.'],
        ['NEAR Intents (1Click)', 'Swaps between networks. Receives the sending, receiving and refund addresses, the coins and the amounts.'],
        ['Circle', 'Moves USDC between networks. Sees the addresses and amount, which are public.'],
        ['Soroswap, KyberSwap, LI.FI and AVNU', 'Trading pools and price routes. Receive the coins, the amount and an address.'],
        ['Brevo', 'Delivers email. Receives your email address and the message.'],
        ['Termii', 'Delivers SMS codes where phone linking is on. Receives your number and the code.'],
        ['Apple, Google, Mozilla and Microsoft', 'Deliver notifications to your browser, if you turned them on.'],
        ['Groq', 'Runs the in-app helper. Receives the questions you type and earlier messages in that chat.'],
        ['Blockchain node operators', 'Read balances and pass on signed payments. They receive addresses and transactions.'],
        ['CoinGecko and other price sources', 'Supply market prices. Our server asks for prices, not for anything about you.'],
        ['Our hosting provider', 'Runs the server and database that hold everything described as stored by Klyro.'],
      ] },
      'Money laundering law can require us to report a payment to the Nigerian Financial Intelligence Unit or the Nigeria Sanctions Committee. That law forbids us to tell the person concerned.',
      'For Gno.land, Solana lookups and some explorer links, your browser talks to the outside service directly, so that service can see your IP address.',
      'We may also hand over data when a law or valid order compels it, or when it is needed to stop a crime in progress. If Klyro were ever taken over by another company, your data would stay covered by this policy until you were told of a new one.',
    ] },
    { id: 'helper', title: 'The in-app helper', body: [
      'The helper answers general questions with an AI model run by Groq. It cannot see your balance or payments and cannot move money. Klyro does not add your name or address to a question, and does not save the chat on its server.',
      'Whatever you type is still sent out to be answered. Never type a NIN, one-time code, recovery code or bank PIN into it.',
    ] },
    { id: 'apps', title: 'Other apps that use Klyro', body: [
      'A business can add Klyro to its own app. When you connect, it learns your account address and Klyro ID. It cannot see your email, phone, notes, bills, bank details or limits through Klyro.',
      'If it asks to view your account, a Klyro screen says so first. Agreeing shows it your balance and payments: amounts, addresses and times. You can stop this under Security, and its next request is refused.',
      'Klyro notes which app an account was first made in. That business can be shown totals, and Klyro staff can see which accounts came from it.',
      'If you pay naira inside a business’s own app, that business collects your details and sends them to Klyro to be checked. It must tell you about this in its own policy. We keep the name, email and phone it sends, the result of the check, a one-way code made from your NIN, and the orders. We do not keep the NIN. If Klyro already verified you, in your own account or another app, the same check counts here. The business is told only that you are verified.',
      'A connected app controls what it does with anything it already received. Ask the app itself to delete it.',
    ] },
    { id: 'developers', title: 'If you are a developer', body: [
      'An access request holds your name, email, company, website and what you plan to build. An approved account adds your apps, their web addresses, settlement address, usage counts, prepaid balance and delivery records for webhooks.',
      'API keys are shown once. What you attach as metadata to an order is stored and sent back to you unchanged, so leave personal details out of it.',
    ] },
    { id: 'staff', title: 'What Klyro staff can see', body: [
      'Staff work in a separate, protected console. To fix a payment or answer you, they can see your addresses, Klyro ID, name, email, phone, orders, last-four digits, connected app and support messages. They cannot see your passkey, a full NIN, or the code that opens a recovery backup.',
      'Only the owner and compliance staff can open the results of sanctions checks and money laundering checks, or the sealed record of a closed account. Each opening is logged.',
      'Staff can lock an account or pause a network in an emergency. They cannot sign a payment for you. Sign-ins and sensitive actions in the console are recorded in a log that is only ever added to.',
    ] },
    { id: 'recovery', title: 'Recovery backups', body: [
      'A recovery code protects your wallets on Base, Monad, Injective, Bitcoin and Gno.land, and on Sui where we have switched that on. Your device encrypts the needed keys with that code before sending us the result. We hold the locked copy and addresses made from the code; we never see the whole code, so we cannot open the copy or replace a code you lost. If you choose two halves, we also keep one of them, which opens nothing without yours.',
      'Guardians you name are recorded on the public Stellar network by address. Someone looking at your account there can see that it has guardians.',
    ] },
    { id: 'automatic', title: 'Decisions made by software', body: [
      'Some checks run with no person involved. A payment may be stopped because the address imitates one you have paid, an exchange address is missing its memo, a limit you set is reached, or a network is paused. The screen gives the reason. These protect a single payment and do not label you.',
      'If a name on a naira order closely matches one on a sanctions list, the order is refused until a person has looked. Software also looks for unusual patterns in naira orders, such as many just under a limit, and points them out to staff; it does not stop a payment by itself. Neither check touches money already in your account.',
      'An identity check may fail because the provider cannot match your details. If you think it is wrong, write to Support and ask for a person to look.',
    ] },
    { id: 'keep', title: 'How long we keep things', body: [
      { rows: [
        ['Sign-in challenges and email codes', 'About a day after they expire.'],
        ['Server logs', '14 days.'],
        ['Repeat-request protection', '24 hours.'],
        ['Account, profile and identity record', 'While your account is open, unless the next section says longer.'],
        ['Naira identity record after you close your account', 'Five years, sealed and apart from everything the app uses, because the Money Laundering (Prevention and Prohibition) Act 2022 asks for it. Then erased.'],
        ['Finished naira, bill and bridge orders', 'After the account closes, for as long as financial record rules require.'],
        ['Security and ledger records', 'Kept permanently in a form that cannot be edited, so that money can always be accounted for.'],
        ['A released Klyro ID', 'Held back so nobody can pose as you.'],
        ['Anything on a blockchain', 'For as long as that network exists.'],
      ] },
    ] },
    { id: 'delete', title: 'Deleting your account', body: [
      'Go to Settings, then Delete account. Move your money out first: the app will not delete an account that still holds money, has an order in progress, or owns a developer app.',
      { rows: [
        ['Erased at once', 'Activity, devices, linked phone number, avatar, automatic payments and their keys, Payday and Night guard settings, deposit memo, and access given to apps. If a business’s app also has you as a verified naira customer, the one-way code of your NIN stays for that app.'],
        ['Taken out of the app, then kept five years', 'If you used naira: your name, email, phone, bank name, last-four digits and the one-way code of your NIN. They are sealed and used only if the law calls for them. Your NIN can verify another Klyro account straight away.'],
        ['Kept', 'Finished orders, the ledger, security records, claim links and requests you created, and support conversations.'],
        ['Removed separately', 'Your confirmed email, notifications and recovery backup have their own controls. Remove them in the app before deleting, or ask Support to. Payment notes are cleared by emptying them.'],
      ] },
      'The naira provider keeps its own copy of your identity check for as long as its rules demand. Deleting at Klyro does not reach it.',
      'The account contract remains on Stellar, empty. No one can remove it.',
    ] },
    { id: 'rights', title: 'Your rights', body: [
      'Under Nigerian data protection law, and similar laws elsewhere, you can ask us to:',
      { list: [
        'confirm what we hold about you and give you a copy',
        'correct something wrong or incomplete',
        'erase data we no longer have a reason to keep',
        'pause a use while a dispute about it is settled, or stop one based on our legitimate interest',
        'give you your data in a form another service can read',
        'have a person review a decision made only by software',
      ] },
      'Taking back consent does not undo what was done before. We may refuse a request in part when the law requires us to keep a record, or when it would reveal someone else’s data, and we will say which.',
      'To protect you, we act on a request only after you prove the account is yours, normally by writing from inside it. We will never ask for your NIN or a code to do so.',
      'You may complain to the Nigeria Data Protection Commission at any time, whether or not you have written to us.',
    ] },
    { id: 'abroad', title: 'Where data goes', body: [
      'Klyro’s server and several of the companies above are outside Nigeria, and blockchains have no single country. Using Klyro therefore means some data crosses borders. For identity details, this is limited to our server and the naira provider.',
      'Where the law asks for a safeguard, such as a contract that holds the receiver to a similar standard, that is what we rely on; otherwise we send only what is needed to complete the payment you asked for.',
    ] },
    { id: 'security', title: 'How data is protected', body: [
      { list: [
        'Traffic between you and Klyro is encrypted.',
        'There is no password to steal. A passkey works only on Klyro’s real web address, which defeats copycat sites.',
        'Secrets used by the server are kept apart from the code. Keys for automatic payments are encrypted.',
        'Numbers that must be compared but never read, such as a NIN, are kept as one-way codes.',
        'Adding a device, changing limits and starting recovery create a security record, and an alert if you have an email set.',
      ] },
      'Klyro’s contracts and systems have not been audited by an outside firm, and no system is perfectly safe. If a breach puts you at high risk, we will tell you what happened and what to do, and will inform the regulator within the time the law sets.',
    ] },
    { id: 'children', title: 'Children', body: [
      'Klyro is for people aged 18 and over. We do not knowingly collect a child’s data. If you believe a child has an account, tell Support, and we will help move any money out and erase what can be erased.',
    ] },
    { id: 'others', title: 'Details about other people', body: [
      'You give us someone else’s details when you pay their bank, buy airtime for their number or name them on an invoice. Do so only when they would expect it. We use those details for that payment and its records, not to contact them for anything else.',
      'If somebody has entered your details and you object, write to us with the payment’s reference. We will correct or remove what is not part of a record we must keep.',
    ] },
    { id: 'changes', title: 'Changes to this policy', body: [
      'The date at the top changes with every edit. When we start collecting something new, or share data with a new kind of company, we will say so in the app before it applies to you. Earlier versions can be read in Klyro’s public source code.',
    ] },
    { id: 'contact', title: 'Ask us', body: [
      { rows: companyRows },
      'Open Support in the Klyro app and write “Privacy” at the start of your message. A person reads it and the reply appears in the same place. Say what you want done and, for a payment, include its transaction number.',
      'Nobody from Klyro will ask for your passkey, PIN, NIN, one-time code or recovery code. Someone who does is not us.',
    ] },
  ],
}
