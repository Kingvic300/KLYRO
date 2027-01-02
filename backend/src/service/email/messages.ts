/**
 * Every email Klyro sends, as content for the shared template (./template.ts). Keep the wording
 * here so all messages read as one product.
 */
import { renderMail, type RenderedMail } from './template'

const short = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a)
const WALLET_REASON = 'You get this because this email is verified on a Klyro wallet.'

export interface Digest {
  day: string
  adminUrl: string
  total: number
  confirmed: number
  failed: number
  pending: number
  byChain: { chain: string; n: number }[]
  warnings: string[]
  rent: { name: string; daysLeft: number | null }[]
  paymaster: { xlm: string; usdc: string } | null
}

export const mails = {
  /** Staff: how many transactions ran in the last day, and anything that needs funding. */
  dailyDigest: (app: string, d: Digest): RenderedMail =>
    renderMail(
      {
        subject: `Klyro: ${d.total} transaction${d.total === 1 ? '' : 's'} on ${d.day}${d.warnings.length ? ' (needs attention)' : ''}`,
        preheader: `${d.confirmed} confirmed, ${d.failed} failed, ${d.pending} pending in the last 24 hours.`,
        tag: { text: 'Daily summary', tone: d.warnings.length ? 'warn' : 'info' },
        title: `${d.total} transaction${d.total === 1 ? '' : 's'} in the last 24 hours`,
        body: ['Counted across every network, up to the time this was sent.'],
        rows: [
          ['Confirmed', String(d.confirmed)],
          ['Failed', String(d.failed)],
          ['Pending', String(d.pending)],
          ...d.byChain.map((c): [string, string] => [c.chain, String(c.n)]),
          ...d.rent.map((r): [string, string] => [`Stellar rent: ${r.name}`, r.daysLeft === null ? 'not found' : `${r.daysLeft} days left`]),
          ...(d.paymaster ? ([['Stellar fee account', `${d.paymaster.xlm} XLM, ${d.paymaster.usdc} USDC`]] as [string, string][]) : []),
        ],
        ...(d.warnings.length ? { callout: { tone: 'warn' as const, text: d.warnings.join(' ') } } : {}),
        button: { label: 'Open Admin', url: d.adminUrl },
        reason: 'You get this because this address is on the Klyro staff list.',
      },
      app,
    ),

  /** Staff sign-in code for Klyro Admin. */
  adminCode: (app: string, code: string): RenderedMail =>
    renderMail(
      {
        subject: `Klyro Admin sign-in code: ${code}`,
        preheader: 'Your code works once, for 10 minutes.',
        tag: { text: 'Klyro Admin', tone: 'info' },
        title: 'Your sign-in code',
        code: { value: code, note: 'Works once, for 10 minutes' },
        body: ["Enter this code on the Klyro Admin sign-in page. If you didn't ask for it, ignore this email: nobody can sign in without it."],
        reason: 'You get this because this address is on the Klyro staff list.',
      },
      app,
    ),

  /** Code that proves a person owns the email they added to their wallet. */
  verifyEmail: (app: string, code: string): RenderedMail =>
    renderMail(
      {
        subject: 'Your Klyro verification code',
        preheader: `${code} is your code. It expires in 10 minutes.`,
        title: 'Confirm your email',
        code: { value: code, note: 'Expires in 10 minutes' },
        body: ['Enter this code in Klyro to add this email to your wallet. We use it for security alerts and recovery.', "If you didn't ask for it, ignore this email."],
        reason: 'You get this because someone entered this address in Klyro.',
      },
      app,
    ),

  /** Email guardian: a code to approve a recovery. */
  recoveryCode: (app: string, code: string, recoveryId: string): RenderedMail =>
    renderMail(
      {
        subject: 'Klyro: approve an account recovery',
        preheader: 'Only use this code if you are recovering your own account.',
        tag: { text: 'Account recovery', tone: 'warn' },
        title: 'Approve your account recovery',
        code: { value: code, note: 'Expires in 10 minutes' },
        body: ["Someone asked Klyro's email guardian to approve a recovery of your account."],
        rows: [['Recovery', recoveryId]],
        callout: { tone: 'bad', text: "**Only enter this code if you are recovering your account.** If not, ignore this email and cancel the recovery from the app. Never share this code, not even with Klyro staff." },
        reason: 'You get this because this email is a guardian on a Klyro account.',
      },
      app,
    ),

  /** Code that starts moving a Stellar wallet to a new device. */
  walletRecoveryCode: (app: string, code: string): RenderedMail =>
    renderMail(
      {
        subject: 'Klyro: your recovery code',
        preheader: 'Only use this code if you are recovering your own wallet.',
        tag: { text: 'Wallet recovery', tone: 'warn' },
        title: 'Recover your wallet',
        code: { value: code, note: 'Expires in 10 minutes' },
        body: ['Someone asked to move your Klyro wallet to a new device. This code starts it. The wallet moves after the waiting time you chose, and you can cancel until then.'],
        callout: { tone: 'bad', text: '**Only enter this code if you asked for it yourself.** If not, ignore this email: nothing happens without the code. Never share it, not even with Klyro staff.' },
        reason: 'You get this because email recovery is on for a Klyro wallet with this email.',
      },
      app,
    ),

  /** Sent by staff to someone who lost their device: opens the recovery page on the new phone, already filled in. */
  recoveryLink: (app: string, link: string, hours: number): RenderedMail =>
    renderMail(
      {
        subject: 'Klyro: get back into your account',
        preheader: 'Open this on your new phone.',
        tag: { text: 'Account recovery', tone: 'warn' },
        title: 'Get back into your account',
        body: ['You asked Klyro support for help after losing your device. Open this email on your **new phone** and tap the button.', '1. Set up your fingerprint or face on the new phone.', '2. Enter the code we email you.', `3. Wait ${hours} hours, then open your account there. We email you when it is ready.`],
        button: { label: 'Start on this phone', url: link },
        callout: { tone: 'bad', text: "**Didn't ask for this?** Ignore it. Nothing changes without the code we send next. Never share that code, not even with Klyro staff." },
        reason: 'You get this because Klyro is a guardian on your account, with this email.',
      },
      app,
    ),

  /** Klyro itself approved a new phone, for someone who lost their email too. To every email on the account. */
  staffRecovery: (app: string, hours: number): RenderedMail =>
    renderMail(
      {
        subject: 'Klyro: a new phone was approved for your account',
        preheader: 'Not you? You can still stop it.',
        tag: { text: 'Account recovery', tone: 'warn' },
        title: 'A new phone was approved for your account',
        body: [`Someone told Klyro support they lost their phone and their email, and Klyro approved a new phone as your guardian. It can open your account after about ${hours} hours.`, 'If this was you, there is nothing to do here.'],
        button: { label: 'Not me: stop it', url: `${app.replace(/\/$/, '')}/app/security/recovery` },
        callout: { tone: 'bad', text: '**Not you?** Tap the button on a device that still opens Klyro and cancel the recovery before the wait ends.' },
        reason: 'You get this because Klyro is a guardian on your account, with this email.',
      },
      app,
    ),

  /** The wait is over: the new phone can finish. */
  recoveryReady: (app: string): RenderedMail =>
    renderMail(
      {
        subject: 'Klyro: your account is ready on your new phone',
        preheader: 'The wait is over. One tap to finish.',
        tag: { text: 'Account recovery', tone: 'ok' },
        title: 'Your account is ready',
        body: ['The wait is over. On the **new phone you started with**, in the same browser, tap the button and use your fingerprint or face. Your account opens there, and old devices stop working.'],
        button: { label: 'Open my account', url: `${app.replace(/\/$/, '')}/recover-wallet` },
        callout: { tone: 'bad', text: "**Not you?** Open Klyro on your old device now and cancel it in Security, Recovery." },
        reason: 'You get this because Klyro is a guardian on your account, with this email.',
      },
      app,
    ),

  /** Several wallets share one email, so the person has to say which. */
  whichWallet: (app: string): RenderedMail =>
    renderMail(
      {
        subject: 'Klyro: which wallet do you want to recover?',
        preheader: 'More than one wallet uses this email.',
        tag: { text: 'Wallet recovery', tone: 'warn' },
        title: 'Which wallet?',
        body: ['Someone asked to recover a Klyro wallet with this email, but more than one wallet uses it. Start again and enter your Klyro ID or wallet address too.', "If that wasn't you, ignore this email. Nothing changed."],
        reason: 'You get this because email recovery is on for a Klyro wallet with this email.',
      },
      app,
    ),

  /** Something happened on a wallet that could mean someone else is in it. */
  securityAlert: (app: string, title: string, address: string, at: Date): RenderedMail =>
    renderMail(
      {
        subject: `Klyro security alert: ${title}`,
        preheader: 'If this was you, there is nothing to do.',
        tag: { text: 'Security alert', tone: 'bad' },
        title,
        body: ['We saw this on your Klyro wallet.'],
        rows: [
          ['Wallet', short(address)],
          ['When', at.toUTCString()],
        ],
        callout: { tone: 'warn', text: "**If this was you, there is nothing to do.** If it wasn't, open Klyro now and lock your wallet from Security." },
        button: { label: 'Open Klyro', url: `${app.replace(/\/$/, '')}/app` },
        reason: WALLET_REASON,
      },
      app,
    ),

  /** Receipt for money that arrived in a wallet. */
  paymentReceived: (app: string, r: { amount: string; asset: string; from: string; fromName: string | null; address: string; at: Date; tx: string; explorer: string }): RenderedMail =>
    renderMail(
      {
        subject: `You received ${r.amount} ${r.asset}`,
        preheader: `From ${r.fromName ?? short(r.from)}, on ${r.at.toUTCString()}.`,
        tag: { text: 'Payment received', tone: 'ok' },
        title: `${r.amount} ${r.asset} received`,
        body: ['This money is in your Klyro wallet now. Keep this email as your receipt.'],
        rows: [
          ['Amount', `${r.amount} ${r.asset}`],
          ['From', r.fromName ? `${r.fromName} (${short(r.from)})` : short(r.from)],
          ['To', short(r.address)],
          ['When', r.at.toUTCString()],
          ['Transaction', short(r.tx)],
        ],
        button: { label: 'View on the network', url: r.explorer },
        reason: `${WALLET_REASON} Turn receipts off in Settings, Email.`,
      },
      app,
    ),

  /** Receipt for a swap the wallet made: what went in, what came back. */
  swapDone: (app: string, r: { amountIn: string; assetIn: string; amountOut: string; assetOut: string; address: string; at: Date; tx: string; explorer: string }): RenderedMail =>
    renderMail(
      {
        subject: `Swap successful: ${r.amountIn} ${r.assetIn} to ${r.amountOut} ${r.assetOut}`,
        preheader: `You swapped ${r.amountIn} ${r.assetIn} to ${r.amountOut} ${r.assetOut}.`,
        tag: { text: 'Swap successful', tone: 'ok' },
        title: 'Swap successful',
        body: [`You swapped ${r.amountIn} ${r.assetIn} to ${r.amountOut} ${r.assetOut}. The ${r.assetOut} is in your Klyro wallet now. Keep this email as your receipt.`],
        rows: [
          ['You swapped', `${r.amountIn} ${r.assetIn}`],
          ['You got', `${r.amountOut} ${r.assetOut}`],
          ['Wallet', short(r.address)],
          ['When', r.at.toUTCString()],
          ['Transaction', short(r.tx)],
        ],
        button: { label: 'View on the network', url: r.explorer },
        reason: `${WALLET_REASON} Turn receipts off in Settings, Email.`,
      },
      app,
    ),

  /** Queued account notifications (recovery, signers, limits, guardians). */
  notification: (app: string, kind: string, d: Record<string, any>): RenderedMail => {
    const acct: [string, string][] = d.account ? [['Account', String(d.account)]] : []
    const reason = 'You get this because this email is verified on your Klyro account.'
    const m = (c: Omit<Parameters<typeof renderMail>[0], 'reason'>) => renderMail({ ...c, reason }, app)
    switch (kind) {
      case 'recovery_started':
        return m({
          subject: 'Klyro: account recovery started',
          preheader: 'If this was not you, cancel it now.',
          tag: { text: 'Account recovery', tone: 'bad' },
          title: 'A recovery of your account started',
          body: ['Someone started a recovery that would replace your sign-in devices with a new signer.', `It can complete after **${d.timelockHours ?? '?'} hours** of timelock and enough guardian approvals.`],
          rows: acct,
          callout: { tone: 'bad', text: '**If this was not you, cancel it now.** The link only opens the request; cancelling still needs your fingerprint or face.' },
          button: d.cancelUrl ? { label: 'Cancel this recovery', url: String(d.cancelUrl) } : undefined,
        })
      case 'recovery_approved':
        return m({
          subject: 'Klyro: a guardian approved a recovery',
          preheader: `${d.approvals}/${d.threshold} approvals so far.`,
          tag: { text: 'Account recovery', tone: 'warn' },
          title: 'A guardian approved a recovery',
          body: ['One of your guardians approved a recovery of your account.'],
          rows: [...acct, ['Guardian', String(d.guardian)], ['Approvals', `${d.approvals} of ${d.threshold}`], ['Recovery', String(d.requestId)]],
          callout: { tone: 'warn', text: "If you didn't start this recovery, cancel it from the app now." },
        })
      case 'recovery_completed':
        return m({
          subject: 'Klyro: recovery completed',
          preheader: 'Previous signers were removed and every session was signed out.',
          tag: { text: 'Account recovery', tone: 'ok' },
          title: 'Your recovery is complete',
          body: ['All previous signers were removed and every session was signed out. Your new signer is now the only way in.'],
          rows: [...acct, ['Recovery', String(d.requestId)]],
        })
      case 'recovery_cancelled':
        return m({
          subject: 'Klyro: recovery cancelled',
          preheader: 'Nothing changed on your account.',
          tag: { text: 'Account recovery', tone: 'ok' },
          title: 'The recovery was cancelled',
          body: ['Nothing changed on your account. Your sign-in devices still work as before.'],
          rows: [...acct, ['Recovery', String(d.requestId)]],
        })
      case 'signer_added':
        return m({
          subject: 'Klyro: new signer added',
          preheader: 'If this was not you, start a recovery.',
          tag: { text: 'Security', tone: 'warn' },
          title: 'A new signer was added',
          body: [`A **${d.kind}** signer can now approve actions on your account.`],
          rows: acct,
          callout: { tone: 'warn', text: "If this wasn't you, start a recovery from the app now." },
        })
      case 'signer_removed':
        return m({
          subject: 'Klyro: signer removed',
          preheader: 'Its sessions were signed out.',
          tag: { text: 'Security', tone: 'info' },
          title: 'A signer was removed',
          body: ['A signer was removed from your account and its sessions were signed out.'],
          rows: acct,
        })
      case 'limits_raised':
        return m({
          subject: 'Klyro: spending limits raised',
          preheader: String(d.summary ?? ''),
          tag: { text: 'Security', tone: 'warn' },
          title: 'Your spending limits went up',
          body: ['The spending limits on your account were raised.'],
          rows: [...acct, ['New limits', String(d.summary)]],
          callout: { tone: 'warn', text: "If this wasn't you, lock your wallet from Security in the app." },
        })
      case 'guardians_changed':
        return m({
          subject: 'Klyro: guardians changed',
          preheader: 'Pending recoveries were voided.',
          tag: { text: 'Security', tone: 'info' },
          title: 'Your guardians changed',
          body: ['Your recovery guardians were updated. Any pending recovery was voided.'],
          rows: [...acct, ['Guardians', String(d.count)], ['Approvals needed', String(d.threshold)], ['Timelock', `${d.timelockHours} hours`]],
        })
      default:
        return m({ subject: 'Klyro notification', preheader: kind, title: 'Something changed on your account', body: [kind], rows: acct })
    }
  },

  /** Developer access: request received. */
  devReceived: (app: string, name: string, company: string): RenderedMail =>
    renderMail(
      {
        subject: 'We received your Klyro developer request',
        preheader: "We'll email you an invite code once you're approved.",
        tag: { text: 'Developers', tone: 'info' },
        title: `Thanks, ${name}`,
        body: [`We got your request for Klyro developer access for **${company}**.`, "We review every request by hand and will email you an invite code once you're approved."],
        reason: 'You get this because you applied for Klyro developer access.',
      },
      app,
    ),

  /** Developer access: approved, with the invite code. */
  devApproved: (app: string, name: string, company: string, code: string, note?: string): RenderedMail =>
    renderMail(
      {
        subject: 'Your Klyro developer access is approved',
        preheader: 'Your invite code is inside. It expires in 30 days.',
        tag: { text: 'Developers', tone: 'ok' },
        title: `You're in, ${name}`,
        code: { value: code, note: 'Works once · expires in 30 days' },
        body: [`Your Klyro developer access for **${company}** is approved.`, 'Open the console, sign in with your Klyro wallet and enter the code.', ...(note ? [note] : [])],
        button: { label: 'Open the console', url: `${app.replace(/\/$/, '')}/console?signin` },
        reason: 'You get this because you applied for Klyro developer access.',
      },
      app,
    ),

  /** A developer's server is not taking Klyro's webhooks. `lost`: Klyro has stopped trying at least one. */
  webhooksFailing: (app: string, w: { appId: string; app: string; url: string; error: string; lost: boolean }): RenderedMail =>
    renderMail(
      {
        subject: w.lost ? `Klyro stopped sending a webhook to ${w.app}` : `${w.app} is not taking Klyro's webhooks`,
        preheader: w.lost ? 'We tried for three days. You can send it again.' : 'We keep trying for three days.',
        tag: { text: 'Developers', tone: w.lost ? 'bad' : 'warn' },
        title: w.lost ? 'A webhook was not delivered' : 'Your server is not answering',
        body: [w.lost ? 'We tried for about three days and stopped. Fix your server, then send it again from the console.' : 'We tried several times and it did not get through. We keep trying for about three days, so nothing is lost yet.', 'Until it arrives, your app may not know that a customer has paid.'],
        rows: [
          ['App', w.app],
          ['Address', w.url],
          ['What happened', w.error],
        ],
        button: { label: 'See your webhooks', url: `${app.replace(/\/$/, '')}/console/apps/${w.appId}/webhooks` },
        reason: 'You get this because you own this app on Klyro. At most one of these a day.',
      },
      app,
    ),

  /** A developer's payouts keep expiring because nothing was paid in time. */
  payoutsUnpaid: (app: string, w: { appId: string; app: string; ids: string[] }): RenderedMail =>
    renderMail(
      {
        subject: `Payouts from ${w.app} are expiring unpaid`,
        preheader: `The last ${w.ids.length} closed because no deposit came in time.`,
        tag: { text: 'Developers', tone: 'warn' },
        title: 'Your payouts are not being paid for',
        body: [
          `${w.app} opened its last ${w.ids.length} payouts, but the money for them did not reach Klyro in time. They closed, and nothing was sent to a bank.`,
          'Opening a payout does not pay it. After you open one, send exactly deposit.amount to deposit.address, with deposit.memo when there is one, before deposit.expiresAt.',
          'Then use a new idempotencyKey for each new try. The key of an expired payout answers payout_expired.',
          'If people only changed their minds, you can ignore this.',
        ],
        rows: [['App', w.app], ...w.ids.map((id, i): [string, string] => [`Payout ${i + 1}`, id])],
        button: { label: 'See what is failing', url: `${app.replace(/\/$/, '')}/console/apps/${w.appId}/problems` },
        reason: 'You get this because you own this app on Klyro. At most one of these every three days.',
      },
      app,
    ),

  /** Developer access: declined. */
  devRejected: (app: string, name: string, company: string, note?: string): RenderedMail =>
    renderMail(
      {
        subject: 'Your Klyro developer request',
        preheader: "We can't offer developer access right now.",
        tag: { text: 'Developers', tone: 'info' },
        title: `Hi ${name}`,
        body: [`Thanks for your interest in Klyro. We can't offer developer access for **${company}** right now.`, ...(note ? [note] : [])],
        reason: 'You get this because you applied for Klyro developer access.',
      },
      app,
    ),

  /** To staff: new compliance alerts. `people` are about customers or payments; `lists` are sanctions lists that did not load. */
  amlForStaff: (app: string, adminUrl: string, people: number, lists: number): RenderedMail => {
    const some = (n: number, what: string) => `${n} ${what}${n > 1 ? 's' : ''}`
    const title = people ? some(people, 'new compliance alert') : `${some(lists, 'sanctions list')} did not update`
    return renderMail(
      {
        subject: people ? `${some(people, 'compliance alert')} to look at` : title,
        preheader: people ? 'Open Klyro Admin to see what was noticed.' : 'This is not about a customer or a payment.',
        tag: { text: 'Needs a look', tone: 'warn' },
        title,
        body: [
          ...(people ? ['Look at each one today. The law gives 24 hours to report a suspicious payment to the NFIU, and forbids telling the person about it. Details are in Klyro Admin only.'] : []),
          ...(lists ? [`${people ? `Also, ${some(lists, 'sanctions list')} did not update. That` : 'This'} is not about a customer or a payment, and there is nothing to report. Klyro keeps trying. Compliance in Klyro Admin says which list, and lets you paste in Nigeria’s.`] : []),
        ],
        button: { label: 'Open Klyro Admin', url: adminUrl },
        reason: 'You get this because you own Klyro or handle its compliance.',
      },
      app,
    )
  },
  stuckForStaff: (app: string, adminUrl: string, items: { id: string; what: string; since: Date }[]): RenderedMail =>
    renderMail(
      {
        subject: `${items.length} payment${items.length > 1 ? 's' : ''} stuck part way`,
        preheader: 'Money has sat in one state for longer than usual.',
        tag: { text: 'Needs a look', tone: 'warn' },
        title: `${items.length} payment${items.length > 1 ? 's have' : ' has'} stopped moving`,
        body: ['Each one below has sat in the same state for longer than usual. Check it in Admin before anyone retries or refunds: a timeout is unknown, not failed.'],
        rows: items.map((i): [string, string] => [i.id, `${i.what}, since ${i.since.toISOString().slice(0, 16).replace('T', ' ')} UTC`]),
        button: { label: 'Open Klyro Admin', url: adminUrl },
        reason: 'You get this because this address is Klyro’s admin email.',
      },
      app,
    ),
    devRequestForStaff: (app: string, adminUrl: string, r: { id: string; name: string; email: string; company: string; website?: string | null; useCase: string; volume?: string | null }): RenderedMail =>
    renderMail(
      {
        subject: `Developer request: ${r.company}`,
        preheader: `${r.name} from ${r.company} wants developer access.`,
        tag: { text: 'Needs review', tone: 'warn' },
        title: `${r.company} wants developer access`,
        body: [r.useCase],
        rows: [
          ['Name', r.name],
          ['Email', r.email],
          ...(r.website ? ([['Website', r.website]] as [string, string][]) : []),
          ['Volume', r.volume ?? 'not given'],
          ['Request', r.id],
        ],
        button: { label: 'Review in Klyro Admin', url: `${adminUrl.replace(/\/$/, '')}/r/dev_requests` },
        reason: 'You get this because this address is Klyro’s admin email.',
      },
      app,
    ),
}
