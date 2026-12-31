/** Coin, bank and biller logos. */
import { BANK_LOGOS } from '@klyro/web/bankLogos'
import { bankImage } from '@klyro/web/banks'
import { Image } from 'expo-image'
import { Landmark } from 'lucide-react-native'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { WEB_URL } from '@/lib/config'
import { FONT, useTheme } from '@/lib/theme'

export const TOKENS: Record<string, number> = {
  USDC: require('../../assets/tokens/usdc.webp'),
  USDT: require('../../assets/tokens/usdt.webp'),
  XLM: require('../../assets/tokens/xlm.webp'),
  BTC: require('../../assets/tokens/btc.webp'),
  ETH: require('../../assets/tokens/eth.webp'),
  SOL: require('../../assets/tokens/sol.webp'),
  SUI: require('../../assets/tokens/sui.webp'),
  STRK: require('../../assets/tokens/strk.webp'),
  BNB: require('../../assets/tokens/bnb.webp'),
  POL: require('../../assets/tokens/pol.webp'),
  AVAX: require('../../assets/tokens/avax.webp'),
  TRX: require('../../assets/tokens/trx.webp'),
  TON: require('../../assets/tokens/ton.webp'),
  APT: require('../../assets/tokens/apt.webp'),
  MON: require('../../assets/tokens/mon.webp'),
  GNOT: require('../../assets/tokens/gnot.webp'),
  INJ: require('../../assets/tokens/inj.webp'),
}

function Letters({ text, size, bg, color }: { text: string; size: number; bg: string; color: string }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text allowFontScaling={false} style={{ color, fontFamily: FONT.displayBold, fontSize: size * 0.3 }}>
        {text
          .replace(/[^A-Za-z0-9]/g, '')
          .slice(0, 3)
          .toUpperCase()}
      </Text>
    </View>
  )
}
export function TokenLogo({ symbol, size = 40 }: { symbol: string; size?: number }) {
  const t = useTheme()
  const src = TOKENS[symbol]
  if (!src) return <Letters text={symbol} size={size} bg={t.raise} color={t.fg} />
  return <Image source={src} accessibilityLabel={symbol} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.raise }} contentFit="cover" />
}

/** From Klyro's own site, so no third party sees which bank someone uses. */
export function BankLogo({ name, size = 40 }: { name: string; size?: number }) {
  const t = useTheme()
  const [broken, setBroken] = useState(false)
  const path = Object.keys(BANK_LOGOS).length ? bankImage(name) : undefined
  if (!path || broken)
    return (
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.raise, alignItems: 'center', justifyContent: 'center' }}>
        <Landmark size={size * 0.48} color={t.dim} />
      </View>
    )
  return <Image source={{ uri: WEB_URL + path }} onError={() => setBroken(true)} accessibilityLabel={name} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#fff' }} contentFit="contain" />
}

const BRAND: Record<string, [string, string]> = { MTN: ['#ffcc00', '#000'], Airtel: ['#e40000', '#fff'], Glo: ['#2f8a27', '#fff'], '9mobile': ['#006e53', '#fff'], DStv: ['#0a6aa8', '#fff'], GOtv: ['#3f7d20', '#fff'] }
export function BillerMark({ name, size = 34 }: { name: string; size?: number }) {
  const t = useTheme()
  const [bg, color] = BRAND[name] ?? [t.fg, t.ink]
  return <Letters text={name} size={size} bg={bg} color={color} />
}
