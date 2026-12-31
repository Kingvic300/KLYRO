/** One payment in a list. */
import { router } from 'expo-router'
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react-native'
import { View } from 'react-native'
import { clock, exact, naira } from '@/lib/format'
import type { Row as Payment } from '@/lib/history'
import { useTheme } from '@/lib/theme'
import { TokenLogo } from './logos'
import { Row, Txt } from './ui'

export const statusOf = (r: Payment) => (r.status === 'pending' ? 'On its way' : r.status === 'failed' ? 'Did not go through' : r.refund === 'sent' ? 'Sent back to you' : r.lookalike ? 'Unknown sender. Be careful' : '')

export function PaymentRow({ row: r, first, hide }: { row: Payment; first?: boolean; hide?: boolean }) {
  const t = useTheme()
  const Arrow = r.dir === 'in' ? ArrowDownLeft : ArrowUpRight
  const note = statusOf(r)
  return (
    <Row
      first={first}
      onPress={() => router.push({ pathname: '/payment', params: { id: r.id } })}
      left={
        <View>
          {r.asset ? <TokenLogo symbol={r.asset} /> : <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: t.raise }} />}
          <View style={{ position: 'absolute', right: -4, bottom: -4, width: 20, height: 20, borderRadius: 10, backgroundColor: t.panel, alignItems: 'center', justifyContent: 'center' }}>
            <Arrow size={13} strokeWidth={3} color={r.dir === 'in' ? t.mint : t.fg} />
          </View>
        </View>
      }
      title={r.name}
      detail={[note || clock(r.at), r.via].filter(Boolean).join(' · ')}
      right={
        <View style={{ alignItems: 'flex-end' }}>
          <Txt bold tabular tone={r.status === 'failed' ? 'faint' : r.dir === 'in' ? 'mint' : 'fg'} style={r.status === 'failed' ? { textDecorationLine: 'line-through' } : null}>
            {hide ? '••••' : r.amount ? `${r.dir === 'in' ? '+' : '−'}${exact(r.amount)} ${r.asset ?? ''}` : r.ngn ? naira(r.ngn) : ''}
          </Txt>
          {r.ngn && r.amount && !hide ? (
            <Txt size="small" tone="dim" tabular>
              {naira(r.ngn)}
            </Txt>
          ) : null}
        </View>
      }
    />
  )
}
