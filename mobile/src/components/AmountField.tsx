/** An amount, typed in naira or in the coin, with the other shown underneath. */
import { ArrowUpDown } from 'lucide-react-native'
import { TextInput, View } from 'react-native'
import { typed, typedAmount } from '@/lib/format'
import { FONT, useTheme } from '@/lib/theme'
import { Press, Txt } from './ui'

export function AmountField({ value, onChange, naira, symbol, under, onFlip, onMax, bad, autoFocus }: { value: string; onChange: (v: string) => void; naira: boolean; symbol: string; under?: string; onFlip?: () => void; onMax?: () => void; bad?: string | null; autoFocus?: boolean }) {
  const t = useTheme()
  const sign = naira ? '₦' : ''
  const fontSize = value.length > 9 ? 32 : 46
  return (
    <View style={{ alignItems: 'center', gap: 6, paddingVertical: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', alignSelf: 'stretch' }}>
        <TextInput
          accessibilityLabel={`Amount in ${naira ? 'naira' : symbol}`}
          value={value ? sign + typed(value) : ''}
          onChangeText={(s) => onChange(typedAmount(s, naira ? 2 : symbol === 'USDC' ? 2 : 7))}
          keyboardType="decimal-pad"
          placeholder={`${sign}0`}
          placeholderTextColor={t.faint}
          selectionColor={t.accent}
          autoFocus={autoFocus}
          maxFontSizeMultiplier={1.1}
          style={{ color: t.fg, fontFamily: FONT.displayBold, fontSize, width: Math.max(2.4, (sign + typed(value)).length + 0.9) * fontSize * 0.66, maxWidth: naira ? '100%' : '80%', textAlign: naira ? 'center' : 'right', padding: 4 }}
        />
        {naira ? null : (
          <Txt size="h2" tone="dim">
            {symbol}
          </Txt>
        )}
      </View>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 44 }}>
        {under !== undefined ? (
          <Press onPress={onFlip} disabled={!onFlip} accessibilityLabel={onFlip ? `Type in ${naira ? symbol : 'naira'} instead` : undefined} style={{ flexDirection: 'row', gap: 6, alignItems: 'center', minHeight: 44, paddingHorizontal: 8 }}>
            <Txt tone="dim" tabular>
              {under}
            </Txt>
            {onFlip ? <ArrowUpDown size={15} color={t.dim} /> : null}
          </Press>
        ) : null}
        {onMax ? (
          <Press onPress={onMax} style={{ minHeight: 36, paddingHorizontal: 14, borderRadius: 999, backgroundColor: t.raise, justifyContent: 'center' }} hitSlop={6}>
            <Txt size="small" bold>
              Max
            </Txt>
          </Press>
        ) : null}
      </View>
      {bad ? (
        <Txt size="small" tone="bad" center accessibilityLiveRegion="polite">
          {bad}
        </Txt>
      ) : null}
    </View>
  )
}
