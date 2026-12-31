/** Getting paid: by Klyro ID, or the address and memo any exchange or wallet can pay. */
import * as Clipboard from 'expo-clipboard'
import { Copy, Share2 } from 'lucide-react-native'
import { useState } from 'react'
import { Linking, Share, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import { TokenLogo } from '@/components/logos'
import { toast } from '@/components/Toast'
import { Button, Card, IconButton, Notice, Screen, Segments, Skeleton, Txt } from '@/components/ui'
import { ensureSignedIn } from '@/lib/account'
import { WEB_URL } from '@/lib/config'
import { klyro } from '@/lib/klyro'
import { Cancelled } from '@/lib/passkey'
import { useQuery } from '@/lib/query'
import { useSession } from '@/lib/session'

const copy = (text: string, what: string) => void Clipboard.setStringAsync(text).then(() => toast(`${what} copied`))

function Code({ value }: { value: string }) {
  return (
    <View style={{ alignSelf: 'center', padding: 18, backgroundColor: '#fff', borderRadius: 28 }} accessibilityLabel="Payment code">
      <QRCode value={value} size={208} color="#141416" backgroundColor="#fff" ecl="M" />
    </View>
  )
}
function Line({ name, value, big }: { name: string; value: string; big?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt size="small" tone="dim">
          {name}
        </Txt>
        <Txt selectable size={big ? 'h2' : 'small'}>
          {value}
        </Txt>
      </View>
      <IconButton icon={Copy} label={`Copy ${name.toLowerCase()}`} onPress={() => copy(value, name)} />
    </View>
  )
}

export default function Receive() {
  const s = useSession()!
  const [way, setWay] = useState<'klyro' | 'outside'>('klyro')
  const id = useQuery(`name:${s.address}`, () => klyro.nameOf(s.address), { keep: true })
  const d = useQuery(s.token ? `deposit:${s.address}` : null, () => klyro.deposit(s.address), { keep: true })
  const name = id.data?.name
  const link = name ? `${WEB_URL}/pay/@${name}` : null
  return (
    <Screen title="Receive">
      <Segments value={way} onChange={setWay} options={[{ id: 'klyro', label: 'From Klyro' }, { id: 'outside', label: 'Exchange or wallet' }]} />
      {way === 'klyro' ? (
        <>
          <Code value={link ?? s.address} />
          <Card>
            {name ? <Line name="Klyro ID" value={`${name}@klyro`} big /> : null}
            <Line name="Account address" value={s.address} />
          </Card>
          <Button icon={Share2} onPress={() => void Share.share({ message: link ?? s.address })}>
            {link ? 'Share my payment link' : 'Share my address'}
          </Button>
          {id.data && !name ? (
            <Button kind="plain" onPress={() => void Linking.openURL(`${WEB_URL}/app/id`)}>
              Get a Klyro ID on the web
            </Button>
          ) : null}
        </>
      ) : !s.token ? (
        <Card>
          <Txt tone="dim">Confirm it’s you to see your deposit address.</Txt>
          <Button onPress={() => void ensureSignedIn().catch((e: Error) => e instanceof Cancelled || toast('Not signed in', e.message, true))}>Confirm it’s me</Button>
        </Card>
      ) : d.data ? (
        <>
          <Code value={`web+stellar:pay?destination=${d.data.address}&memo=${d.data.memo}&memo_type=MEMO_ID`} />
          <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 }}>
            <TokenLogo symbol="USDC" size={24} />
            <TokenLogo symbol="XLM" size={24} />
            <Txt size="small" bold>
              USDC or XLM, on Stellar only
            </Txt>
          </View>
          <Card>
            <Line name="Address" value={d.data.address} />
            <Line name="Memo (required)" value={d.data.memo} big />
          </Card>
          <Notice level="warn" title="Send both the address and the memo">
            Without the memo Klyro can’t tell the money is yours, and it has to be matched by hand. Coins sent on another network are lost.
          </Notice>
          <Card>
            <Txt size="small" tone="dim">
              Asked for one address with no memo? Use this one. The memo is inside it.
            </Txt>
            <Line name="M address" value={d.data.muxed} />
          </Card>
          <Button icon={Share2} onPress={() => void Share.share({ message: `Stellar address: ${d.data!.address}\nMemo: ${d.data!.memo}` })}>
            Share address and memo
          </Button>
        </>
      ) : d.error ? (
        <Notice level="warn">{d.error.message}</Notice>
      ) : (
        <>
          <Skeleton h={244} r={28} />
          <Skeleton h={120} r={28} />
        </>
      )}
    </Screen>
  )
}
