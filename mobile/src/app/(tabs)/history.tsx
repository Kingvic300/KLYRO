/** Every payment, by day. */
import { useMemo, useState } from 'react'
import { SectionList, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PaymentRow } from '@/components/PaymentRow'
import { toast } from '@/components/Toast'
import { Button, Notice, Segments, Skeleton, Txt } from '@/components/ui'
import { ensureSignedIn } from '@/lib/account'
import { dayLabel } from '@/lib/format'
import { useHistory, type Row } from '@/lib/history'
import { Cancelled } from '@/lib/passkey'
import { usePrefs } from '@/lib/prefs'

export default function History() {
  const pad = useSafeAreaInsets()
  const h = useHistory()
  const { hideBalance } = usePrefs()
  const [show, setShow] = useState<'all' | 'in' | 'out'>('all')
  const [pulling, setPulling] = useState(false)
  const sections = useMemo(() => {
    const out: { title: string; data: Row[] }[] = []
    for (const r of h.rows ?? []) {
      if (show !== 'all' && r.dir !== show) continue
      const title = dayLabel(r.at)
      if (out.at(-1)?.title !== title) out.push({ title, data: [] })
      out.at(-1)!.data.push(r)
    }
    return out
  }, [h.rows, show])
  return (
    <SectionList
      sections={sections}
      keyExtractor={(r) => r.id}
      stickySectionHeadersEnabled={false}
      refreshing={pulling}
      onRefresh={() => {
        setPulling(true)
        void h.reload().finally(() => setPulling(false))
      }}
      contentContainerStyle={{ paddingTop: pad.top + 16, paddingBottom: 28 }}
      ListHeaderComponent={
        <View style={{ paddingHorizontal: 20, gap: 14, paddingBottom: 6 }}>
          <Txt size="h1" accessibilityRole="header">
            History
          </Txt>
          <Segments value={show} onChange={setShow} options={[{ id: 'all', label: 'All' }, { id: 'in', label: 'Money in' }, { id: 'out', label: 'Money out' }]} />
          {h.error && h.rows ? <Notice level="warn">This may be out of date. Klyro could not be reached.</Notice> : null}
        </View>
      }
      renderSectionHeader={({ section }) => (
        <Txt size="small" bold tone="dim" style={{ paddingHorizontal: 20, paddingTop: 18, paddingBottom: 4 }}>
          {section.title}
        </Txt>
      )}
      renderItem={({ item, index }) => <PaymentRow row={item} first={index === 0} hide={hideBalance} />}
      ListEmptyComponent={
        <View style={{ padding: 20, gap: 16 }}>
          {h.needsSignIn && !h.rows ? (
            <>
              <Txt tone="dim">Confirm it’s you to see your payments.</Txt>
              <Button onPress={() => void ensureSignedIn().catch((e: Error) => e instanceof Cancelled || toast('Not signed in', e.message, true))}>Confirm it’s me</Button>
            </>
          ) : h.rows ? (
            <Txt tone="dim">{show === 'all' ? 'Nothing yet. Your payments will show here.' : 'Nothing here.'}</Txt>
          ) : h.error ? (
            <Notice level="warn">{h.error.message}</Notice>
          ) : (
            [0, 1, 2, 3].map((i) => <Skeleton key={i} h={48} r={16} />)
          )}
        </View>
      }
    />
  )
}
