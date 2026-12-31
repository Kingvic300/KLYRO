import { describe, expect, it } from 'vitest'
import { MuxedAccount } from '@stellar/stellar-sdk'
import { readRecipient, withMemoId } from '@/lib/recipient'
import { ACCOUNT } from '../preview/prepare'

const G = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
describe('who to pay', () => {
  it('reads addresses, IDs, phone numbers and bank accounts', () => {
    expect(readRecipient(` ${G}\n`)).toEqual({ kind: 'address', to: G })
    expect(readRecipient(ACCOUNT)).toEqual({ kind: 'address', to: ACCOUNT })
    for (const s of ['victor', '@Victor', 'victor@klyro']) expect(readRecipient(s)).toEqual({ kind: 'name', name: 'victor' })
    expect(readRecipient('+234 803 123 4567').kind).toBe('phone')
    expect(readRecipient('0123456789')).toEqual({ kind: 'bank', accountNumber: '0123456789' })
  })
  it('refuses a mistyped address rather than paying another', () => {
    expect(readRecipient(G.slice(0, -1) + 'A').kind).toBe('problem')
  })
  it('reads payment links, and only Klyro’s own', () => {
    expect(readRecipient('https://klyro.usestakesync.xyz/pay/@victor')).toEqual({ kind: 'name', name: 'victor' })
    expect(readRecipient('https://klyro.usestakesync.xyz/pay/abcdefghijkl')).toEqual({ kind: 'request', id: 'abcdefghijkl' })
    expect(readRecipient('https://klyro.usestakesync.xyz/app?handoff=xyz1')).toEqual({ kind: 'handoff', id: 'xyz1' })
    expect(readRecipient('https://klyro.usestakesync.xyz.evil.com/pay/@victor').kind).toBe('problem')
    expect(readRecipient('https://evil.com/app?handoff=xyz1').kind).toBe('problem')
  })
  it('reads Stellar codes, carrying a number memo inside the address', () => {
    const r = readRecipient(`web+stellar:pay?destination=${G}&amount=5&asset_code=USDC&memo=77&memo_type=MEMO_ID`)
    expect(r).toMatchObject({ kind: 'address', asset: 'USDC', amount: '5' })
    expect((r as { to: string }).to).toBe(new MuxedAccount(new (class { accountId = () => G; sequenceNumber = () => '0'; incrementSequenceNumber = () => {} })() as never, '77').accountId())
    expect(readRecipient(`web+stellar:pay?destination=${G}&memo=hello`).kind).toBe('problem')
    expect(readRecipient(`web+stellar:pay?destination=${G}&asset_code=EURC`).kind).toBe('problem')
    expect(() => withMemoId(G, String(1n << 64n))).toThrow()
  })
  it('knows other networks’ addresses, so they are not taken for names', () => {
    expect(readRecipient('0x52908400098527886E0F7030069857D2E4169EE7').kind).toBe('elsewhere')
    expect(readRecipient('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq').kind).toBe('elsewhere')
  })
})
