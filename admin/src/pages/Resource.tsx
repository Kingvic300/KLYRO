/** One table of any resource the server offers (users, events, support, disputes, deposits, merchants, audit). */
import { useParams } from 'react-router-dom'
import { useAdmin, useResource } from '../lib/context'
import { DataTable } from '../components/DataTable'
import { Card, Empty } from '../components/ui'
import { PageHead } from './Shell'

const SUB: Record<string, string> = {
  users: 'Every Klyro wallet. Open one to see everything about it.',
  events: 'Everything that happened in every wallet, newest first.',
  support: 'Messages from people. Open one to reply.',
  disputes: 'People saying a transaction went wrong. Open one to answer it.',
  deposits: 'Money sent to the shared deposit account. Unmatched ones need a person: open one to forward it.',
  merchants: 'Businesses asking to be shown as verified. Open a pending one to review it.',
  dev_requests: 'Developers asking for API access. Open a pending one to approve or decline it.',
  apps: 'Every Klyro Connect app. Open one to revoke its key.',
  app_wallets: 'Klyro wallets people made while using a developer’s app, and whether they came back. An app’s own customers, who buy and cash out through its API without a Klyro wallet, are under Developers.',
  webhooks: 'Webhooks Klyro sent to apps. Open a failed one to send it again.',
  links: 'Money sent as a link on Sui, Base or Monad, and whether it was claimed. Links on Stellar are made in the wallet and are not listed here.',
  giveaways: 'One link, a share for each person. See how many shares are taken and which are still on their way.',
  recurring: 'Scheduled payments. Open an active one to stop it.',
  onramp: 'People buying USDC with naira through Linq.',
  cashout: 'People cashing USDC out to Nigerian banks through Linq.',
  audit: 'Every staff action and sign-in. It cannot be edited.',
  nin: 'NINs checked by Linq for naira payments. The NIN itself is never stored.',
}

export default function Resource() {
  const { key = '' } = useParams()
  const info = useResource(key)
  const { network } = useAdmin()
  if (!info) return <Empty text="There is no such page." />
  return (
    <>
      <PageHead title={info.label} sub={SUB[key] ?? 'Every row, newest first. Open one to see all of it.'} />
      <Card>
        <DataTable key={key} info={info} network={network} />
      </Card>
    </>
  )
}
