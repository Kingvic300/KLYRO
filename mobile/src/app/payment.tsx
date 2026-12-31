/** One payment in full. */
import * as Clipboard from 'expo-clipboard'
import { router, useLocalSearchParams } from 'expo-router'
import { Copy, ExternalLink, Send, Share2 } from 'lucide-react-native'
import { Linking, Share, View } from 'react-native'
import { TokenLogo } from '@/components/logos'
import { statusOf } from '@/components/PaymentRow'
import { toast } from '@/components/Toast'
import { BREAK, Button, Card, Fact, Notice, Screen, Skeleton, Txt } from '@/components/ui'
import { WEB_URL } from '@/lib/config'
import { clock, dayLabel, exact, naira } from '@/lib/format'
import { useHistory } from '@/lib/history'

export default function Payment() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const h = useHistory()
  const r = h.rows?.find((x) => x.id === id)
  if (!r) return <Screen title="Payment">{h.rows ? <Txt tone="dim">This payment is not in your history any more.</Txt> : <Skeleton h={120} r={28} />}</Screen>
  const payable = r.party && r.dir === 'out' && !r.via && r.kind === 'transfer'
  return (
    <Screen title="Payment">
      <View style={{ alignItems: 'center', gap: 10, paddingVertical: 14 }}>
        {r.asset ? <TokenLogo symbol={r.asset} size={56} /> : null}
        <Txt size="h1" tabular center>
          {r.amount ? `${r.dir === 'in' ? '+' : '−'}${exact(r.amount)} ${r.asset ?? ''}` : r.ngn ? naira(r.ngn) : r.title}
        </Txt>
        <Txt tone="dim" center>
          {r.title}
        </Txt>
      </View>
      {r.lookalike ? (
        <Notice level="block" title="This address copies one you have paid">
          Someone made it look alike so you would pay them by mistake. Never copy an address from this payment.
        </Notice>
      ) : null}
      <Card>
        <Fact name={r.dir === 'in' ? 'From' : 'To'} strong>
          {r.name}
        </Fact>
        <Fact name="Status">{statusOf(r) || 'Done'}</Fact>
        <Fact name="When">{`${dayLabel(r.at)}, ${clock(r.at)}`}</Fact>
        {r.ngn ? <Fact name="Naira">{naira(r.ngn)}</Fact> : null}
        {r.via ? <Fact name="Network">{r.via.replace(/^on /, '')}</Fact> : null}
        {r.party && !r.lookalike ? (
          <View style={{ gap: 2 }}>
            <Txt size="small" tone="dim">
              Address
            </Txt>
            <Txt selectable size="tiny" style={BREAK}>
              {r.party}
            </Txt>
          </View>
        ) : null}
      </Card>
      {payable ? (
        <Button icon={Send} onPress={() => router.navigate({ pathname: '/send', params: { to: r.party!, asset: r.asset, at: String(Date.now()) } })}>
          Pay again
        </Button>
      ) : null}
      {r.party && !r.lookalike ? (
        <Button kind="quiet" icon={Copy} onPress={() => void Clipboard.setStringAsync(r.party!).then(() => toast('Address copied'))}>
          Copy address
        </Button>
      ) : null}
      {r.tx && r.dir === 'out' && r.kind === 'transfer' && r.status === 'confirmed' ? (
        <Button kind="quiet" icon={Share2} onPress={() => void Share.share({ message: `${WEB_URL}/receipt/${r.tx}` })}>
          Share receipt
        </Button>
      ) : null}
      {r.explorer ? (
        <Button kind="plain" icon={ExternalLink} onPress={() => void Linking.openURL(r.explorer!)}>
          See it on the network
        </Button>
      ) : null}
    </Screen>
  )
}
