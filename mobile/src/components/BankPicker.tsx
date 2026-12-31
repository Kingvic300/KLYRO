/** A Nigerian bank account: the bank from the live list, the number, and the holder's name as the bank gives it. */
import { popularBanks } from '@klyro/web/banks'
import { ChevronDown } from 'lucide-react-native'
import { useMemo, useState } from 'react'
import { FlatList, View } from 'react-native'
import type { Bank } from '@/lib/types'
import { R, useTheme } from '@/lib/theme'
import { BankLogo } from './logos'
import { Sheet } from './Sheet'
import { Chip, Field, Press, Row, Txt } from './ui'

export function BankPicker({ banks, bank, onPick }: { banks: Bank[]; bank: Bank | null; onPick: (b: Bank) => void }) {
  const t = useTheme()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const popular = useMemo(() => popularBanks(banks), [banks])
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    const known = s ? popular.filter((p) => p.label.toLowerCase().includes(s)).map((p) => p.bank) : []
    return s ? [...known, ...banks.filter((b) => b.name.toLowerCase().includes(s) && !known.includes(b))] : banks
  }, [q, banks, popular])
  const pick = (b: Bank) => {
    onPick(b)
    setOpen(false)
    setQ('')
  }
  return (
    <View style={{ gap: 7 }}>
      <Txt size="small" bold>
        Bank
      </Txt>
      <Press onPress={() => setOpen(true)} accessibilityLabel={bank ? `Bank: ${bank.name}. Change` : 'Choose a bank'} style={{ minHeight: 56, borderRadius: R.field, backgroundColor: t.raise, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {bank ? <BankLogo key={bank.code} name={bank.name} size={32} /> : null}
        <Txt style={{ flex: 1 }} tone={bank ? 'fg' : 'faint'} numberOfLines={1}>
          {bank?.name ?? 'Choose a bank'}
        </Txt>
        <ChevronDown size={18} color={t.dim} />
      </Press>
      <Sheet open={open} title="Choose a bank" onClose={() => setOpen(false)} scroll={false}>
        <View style={{ paddingHorizontal: 22, paddingBottom: 10, gap: 12 }}>
          <Field label="Search" placeholder="Bank name" value={q} onChangeText={setQ} />
          {!q ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {popular.map((p) => (
                <Chip key={p.key} left={<BankLogo name={p.bank.name} size={26} />} onPress={() => pick(p.bank)}>
                  {p.label}
                </Chip>
              ))}
            </View>
          ) : null}
        </View>
        <FlatList
          style={{ flexShrink: 1 }}
          data={list}
          keyExtractor={(b) => b.code}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={14}
          contentContainerStyle={{ paddingBottom: 34 }}
          renderItem={({ item, index }) => <Row first={index === 0} left={<BankLogo name={item.name} size={34} />} title={item.name} onPress={() => pick(item)} />}
          ListEmptyComponent={
            <Txt tone="dim" center style={{ padding: 24 }}>
              No bank with that name.
            </Txt>
          }
        />
      </Sheet>
    </View>
  )
}
