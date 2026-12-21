import { Footer, SiteNav } from './Landing'

const NEW = 'https://klyro.usestakesync.xyz'
const OLD = 'https://klyro-w48l.vercel.app'

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-4">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-raise font-mono text-sm">{n}</span>
      <div className="min-w-0 pt-1">
        <p className="font-medium">{title}</p>
        <div className="mt-1.5 space-y-2 text-sm leading-relaxed text-dim">{children}</div>
      </div>
    </li>
  )
}

const A = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} {...(href.startsWith('https://wa.me') ? { target: '_blank', rel: 'noreferrer' } : {})} className="font-medium text-fg underline underline-offset-4">
    {children}
  </a>
)

/** How people with a wallet from the old address move it to klyro.usestakesync.xyz. */
export default function Move() {
  return (
    <div className="relative">
      <SiteNav />
      <main className="mx-auto w-full max-w-3xl px-5 pt-10 pb-24 sm:px-8">
        <h1 className="font-display text-4xl font-bold tracking-[-0.03em] sm:text-5xl">Moving your Klyro wallet</h1>
        <p className="mt-4 leading-relaxed text-dim">
          Klyro moved from <span className="font-mono text-fg">klyro-w48l.vercel.app</span> to <span className="font-mono text-fg">klyro.usestakesync.xyz</span>. Your money is safe where it is.
          A fingerprint or face sign-in only works on the address it was made on, so a wallet from the old address needs one of the two moves below. Which one depends on how you sign in.
        </p>

        <section className="mt-10 rounded-2xl border border-line bg-panel p-6">
          <h2 className="font-display text-xl font-semibold">First, check how you sign in</h2>
          <p className="mt-2 text-sm leading-relaxed text-dim">
            Open <A href={OLD}>the old address</A> and sign in. Then go to Settings, Security, Signers.
          </p>
          <ul className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <li className="rounded-xl bg-raise p-4">
              <p className="font-medium">It says Browser key</p>
              <p className="mt-1 text-dim">
                You unlock with a PIN. Follow <a href="#pin" className="text-fg underline underline-offset-4">PIN wallet</a>: you keep the same wallet.
              </p>
            </li>
            <li className="rounded-xl bg-raise p-4">
              <p className="font-medium">It says Fingerprint or face</p>
              <p className="mt-1 text-dim">
                You use Face ID, a fingerprint or a security key. Follow <a href="#passkey" className="text-fg underline underline-offset-4">Fingerprint or face wallet</a>: you move to a new wallet.
              </p>
            </li>
          </ul>
        </section>

        <section id="pin" className="mt-12 scroll-mt-24">
          <h2 className="font-display text-2xl font-semibold">PIN wallet: restore it from a backup</h2>
          <p className="mt-2 text-sm text-dim">About two minutes. Same wallet, same address and same balance. Nothing to send.</p>
          <ol className="mt-6 space-y-6">
            <Step n={1} title="Download your backup on the old address">
              <p>
                On <A href={OLD}>the old address</A>, go to Settings, then Backup file, then Download backup. The file is named like <span className="font-mono">klyro-yourname-CA3RG3.json</span>.
              </p>
              <p>It holds your key, locked with your PIN. Keep it private.</p>
            </Step>
            <Step n={2} title="Restore it on the new address">
              <p>
                Open <A href={`${NEW}/recover`}>klyro.usestakesync.xyz/recover</A>, choose Backup file, pick the file and enter your PIN. Then tap Restore wallet.
              </p>
            </Step>
            <Step n={3} title="Check it's all there">
              <p>Your balance, username, verified NIN, contacts and history are as you left them. You're done.</p>
            </Step>
          </ol>
        </section>

        <section id="passkey" className="mt-12 scroll-mt-24">
          <h2 className="font-display text-2xl font-semibold">Fingerprint or face wallet: move to a new wallet</h2>
          <p className="mt-2 text-sm text-dim">
            About ten minutes. Your fingerprint or face can't work on the new address, so you make a new wallet there and send your money across.
          </p>
          <ol className="mt-6 space-y-6">
            <Step n={1} title="Finish what's still open on the old wallet">
              <p>Let any cash-out or naira purchase finish, and cancel recurring payments and app spending sessions you no longer need.</p>
            </Step>
            <Step n={2} title="Create your new wallet">
              <p>
                Open <A href={NEW}>klyro.usestakesync.xyz</A> and create a wallet with Face ID, a fingerprint or a security key. Don't verify your NIN on it yet: your verification comes across in
                step 5.
              </p>
            </Step>
            <Step n={3} title="Copy your new wallet's address">
              <p>
                In the new wallet, tap Receive and copy the address. It starts with <span className="font-mono">C</span>.
              </p>
            </Step>
            <Step n={4} title="Send everything from the old wallet">
              <p>
                On <A href={OLD}>the old address</A>, tap Send, paste the new address and send all your USDC, then all your XLM.
              </p>
              <p className="rounded-lg bg-warn/10 p-3 text-fg">
                Send to the address you copied, starting with <span className="font-mono">C</span>. Don't use Add money or any address starting with <span className="font-mono">G</span>: that's
                Klyro's shared deposit account, and money sent there without a memo waits for a person to match it.
              </p>
            </Step>
            <Step n={5} title="Ask us to carry over your details">
              <p>
                Send your old and new wallet addresses to the Klyro team on WhatsApp at{' '}
                <A href={`https://wa.me/2348144782521?text=${encodeURIComponent('Hi Klyro, please move my wallet details.\nOld wallet: \nNew wallet: ')}`}>0814 478 2521</A>. We move your username, verified NIN, email, photo, history and developer apps to the new wallet. Your NIN can't be verified
                twice, so this is how it reaches the new wallet.
              </p>
            </Step>
            <Step n={6} title="Reconnect apps that pay you">
              <p>
                If an app sends money to your Klyro wallet (for example Stake-Sync withdrawals), connect Klyro in that app again. Stake-Sync asks to change your wallet and confirms it with a code by
                email.
              </p>
            </Step>
          </ol>
        </section>

        <p className="mt-12 border-t border-line pt-8 text-sm leading-relaxed text-dim">The old address stays open while people move, so take your time and move everything.</p>
      </main>
      <Footer />
    </div>
  )
}
