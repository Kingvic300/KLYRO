import { useParams } from 'react-router-dom'
import { useAdmin, useResource } from '../lib/context'
import { DataTable } from '../components/DataTable'
import { Card, Empty } from '../components/ui'
import { PageHead } from './Shell'

const SUB: Record<string, string> = {
  users: 'Every Klyro wallet. Open one to see everything about it.',
  events: 'Everything that happened in every wallet, newest first.',
  deposits: 'Money sent to the shared deposit account. Unmatched ones need a person: open one to forward it.',
  merchants: 'Businesses asking to be shown as verified. Open a pending one to review it.',
  dev_requests: 'Developers asking for API access. Open a pending one to approve or decline it.',
  apps: 'Every Klyro Connect app. Open one to revoke its key.',
  webhooks: 'Webhooks Klyro sent to apps. Open a failed one to send it again.',
  recurring: 'Scheduled payments. Open an active one to stop it.',
  onramp: 'People buying USDC with naira through Paycrest (settled on Base, bridged to Stellar by Circle CCTP).',
  cashout: 'People cashing USDC out to Nigerian banks through Paycrest (bridged to Base by Circle CCTP).',
  audit: 'Every staff action and sign-in. It cannot be edited.',
  nin: 'NINs checked for naira payments before Paycrest. The NIN itself is never stored.',
}

export default function Resource() {
  const { key = '' } = useParams()
  const info = useResource(key)
  const { network } = useAdmin()
  if (!info) return <Empty text="There is no such page." />
  return (
    <>
      <PageHead title={info.label} sub={SUB[key] ?? `${info.group} · every row, newest first.`} />
      <Card>
        <DataTable key={key} info={info} network={network} />
      </Card>
    </>
  )
}
