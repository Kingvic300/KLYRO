import { motion } from 'motion/react'
import { Link } from 'react-router-dom'
import { Gift, Users } from 'lucide-react'
import { StellarGate, SignInPrompt, usePrivate } from '../../components/StellarGate'
import { CopyText, PageHead, Panel, SkeletonLines, ago, rise } from '../../components/ui'
import { Avatar, PullToRefresh } from '../../components/Pro'
import { KlyroEmpty } from '../../components/KlyroEmpty'
import { QrCode } from '../../components/QrCode'
import { ShareButtons } from '../../components/ShareButtons'
import { useMyUsername } from '../../components/Username'
import { inviteLink, stellar } from '../../lib/stellar'
import { useStore } from '../../lib/store'

/** Your invite link and QR code, and the people who made a wallet with it. */
export default function Invite() {
  return (
    <>
      <PageHead title="Invite friends">Share your link. When a friend makes a Klyro wallet with it, they show up here.</PageHead>
      <StellarGate>
        <InviteInner />
      </StellarGate>
    </>
  )
}

function InviteInner() {
  const address = useStore((s) => s.stellar!.address)
  const [me] = useMyUsername()
  const url = inviteLink(address, me?.name)
  const text = `I use Klyro to send and receive money, pay bills and hold dollars. Join me: ${url}`
  const list = usePrivate((a) => stellar.referrals(a))
  const count = list.data?.count ?? 0
  return (
    <PullToRefresh onRefresh={list.reload}>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] xl:items-start">
        <motion.section variants={rise} className="theme-dark relative overflow-hidden rounded-[28px] bg-panel p-6 text-fg sm:p-10">
          <div className="grid-field pointer-events-none absolute inset-0 opacity-50 [mask-image:radial-gradient(ellipse_at_90%_0%,black,transparent_70%)]" />
          <div className="relative flex flex-col gap-8 md:flex-row md:items-center">
            <div className="min-w-0 flex-1">
              <span className="grid size-12 place-items-center rounded-2xl bg-acid text-on-acid">
                <Gift className="size-6" />
              </span>
              <h2 className="mt-5 font-display text-3xl font-semibold tracking-tight sm:text-4xl">Bring your people</h2>
              <p className="mt-2 max-w-md text-dim">Paying friends on Klyro is instant and free. Send them your link or let them scan your code.</p>
              <CopyText value={url} className="mt-5 max-w-full text-sm" />
              {!me?.name && (
                <p className="mt-2 text-xs text-dim">
                  <Link to="/app/settings" className="underline underline-offset-2">
                    Get a @username
                  </Link>{' '}
                  for a shorter link.
                </p>
              )}
              <div className="mt-5">
                <ShareButtons url={url} text={text} />
              </div>
            </div>
            <QrCode url={url} className="self-center" />
          </div>
        </motion.section>

        <Panel label={count ? `Joined with your link · ${count}` : 'Joined with your link'} aside={<Users className="size-3.5 text-dim" />}>
          {list.needsSignIn ? (
            <SignInPrompt onSignIn={list.signIn} what="who joined" />
          ) : !list.data ? (
            <SkeletonLines lines={4} className="p-5" />
          ) : list.data.items.length === 0 ? (
            <KlyroEmpty title="No one yet">When a friend creates a wallet from your link, they appear here.</KlyroEmpty>
          ) : (
            <ul className="divide-y divide-line">
              {list.data.items.map((p, i) => (
                <li key={i} className="flex items-center gap-3 px-5 py-3">
                  <Avatar seed={p.name ?? `${p.joinedAt}`} name={p.name ?? 'New member'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{p.name ? `@${p.name}` : 'A new Klyro member'}</span>
                    <span className="block text-xs text-dim">Joined {ago(Date.parse(p.joinedAt))}</span>
                  </span>
                  {p.name && (
                    <Link to={`/app/people/@${p.name}`} className="rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:bg-raise">
                      View
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </PullToRefresh>
  )
}
