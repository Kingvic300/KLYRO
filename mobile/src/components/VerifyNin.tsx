/** The naira partner's one-time check of who is paying. Nothing typed here is kept on the phone. */
import { mobile } from '@klyro/web/airtime'
import { useState } from 'react'
import { klyro } from '@/lib/klyro'
import { useQuery } from '@/lib/query'
import { useSession } from '@/lib/session'
import type { Bank } from '@/lib/types'
import { birthDate, typedDate } from '@/lib/dates'
import { BankPicker } from './BankPicker'
import { toast } from './Toast'
import { Button, Field, Notice, Txt } from './ui'

export function VerifyNin({ onDone }: { onDone: () => void }) {
  const s = useSession()!
  const o = useQuery('cashout:options', klyro.cashoutOptions)
  const [f, setF] = useState({ firstName: '', lastName: '', birth: '', email: '', phone: '', nin: '', accountNumber: '' })
  const [bank, setBank] = useState<Bank | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }))
  const born = birthDate(f.birth)
  const ok = f.firstName.trim() && f.lastName.trim() && born.ok && /.+@.+\..+/.test(f.email.trim()) && f.phone.length === 11 && f.nin.length === 11 && bank && f.accountNumber.length === 10
  async function send() {
    if (!ok || !born.ok || !bank) return
    setBusy(true)
    setError('')
    try {
      const r = await klyro.verifyNin(s.address, { firstName: f.firstName.trim(), lastName: f.lastName.trim(), email: f.email.trim(), phone: f.phone, nin: f.nin, birthDate: born.iso, bankCode: bank.code, accountNumber: f.accountNumber })
      if (r.nameMatches) toast('You’re verified', 'You can go on now.')
      else toast('Names don’t match', `Your bank says ${r.bankAccountName}. Your details will be reviewed.`, true)
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Txt size="h2">Verify once</Txt>
      <Txt tone="dim">The naira partner must know who is paying. You do this one time.</Txt>
      <Field label="First name" value={f.firstName} onChangeText={set('firstName')} autoCapitalize="words" autoComplete="given-name" maxLength={60} hint="As on your NIN" />
      <Field label="Surname" value={f.lastName} onChangeText={set('lastName')} autoCapitalize="words" autoComplete="family-name" maxLength={60} />
      <Field label="Date of birth" placeholder="DD/MM/YYYY" value={f.birth} onChangeText={(v) => set('birth')(typedDate(v))} keyboardType="number-pad" maxLength={10} bad={f.birth.length === 10 && !born.ok} hint={f.birth.length === 10 && !born.ok ? born.why : null} />
      <Field label="Email" value={f.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" autoComplete="email" maxLength={120} />
      <Field label="Phone number" placeholder="0803 123 4567" value={f.phone} onChangeText={(v) => set('phone')(mobile(v))} keyboardType="phone-pad" />
      <Field label="NIN" placeholder="11 digits" value={f.nin} onChangeText={(v) => set('nin')(v.replace(/\D/g, '').slice(0, 11))} keyboardType="number-pad" secureTextEntry autoComplete="off" />
      <BankPicker banks={o.data?.banks ?? []} bank={bank} onPick={setBank} />
      <Field label="Account number in your name" placeholder="10 digits" value={f.accountNumber} onChangeText={(v) => set('accountNumber')(v.replace(/\D/g, '').slice(0, 10))} keyboardType="number-pad" />
      <Notice>Klyro never stores your NIN or date of birth.</Notice>
      {error ? <Notice level="warn">{error}</Notice> : null}
      <Button disabled={!ok} busy={busy} onPress={() => void send()}>
        Verify me
      </Button>
    </>
  )
}
