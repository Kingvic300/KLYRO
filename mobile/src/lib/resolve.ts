/** Turning "who to pay" into the exact address a payment goes to, asking Klyro for names, numbers and requests. */
import { ensureSignedIn } from './account'
import { short } from './format'
import { klyro } from './klyro'
import { idMoved } from './people'
import { readRecipient } from './recipient'
import type { Asset } from './types'

export interface Payee {
  address: string
  name: string
  /** A Klyro ID it was found by, remembered once paid. */
  id?: string
  asset?: Asset
  amount?: string
  requestId?: string
  warn?: string
}
export type Found = { kind: 'payee'; payee: Payee } | { kind: 'bank'; accountNumber: string } | { kind: 'handoff'; id: string } | { kind: 'problem'; why: string }

export async function resolve(raw: string, me: string, known?: string): Promise<Found> {
  const r = readRecipient(raw)
  const problem = (why: string): Found => ({ kind: 'problem', why })
  const payee = (p: Payee): Found => (p.address === me ? problem('That is your own account.') : { kind: 'payee', payee: p })
  try {
    switch (r.kind) {
      case 'address':
        return payee({ address: r.to, name: known ?? short(r.to), asset: r.asset, amount: r.amount })
      case 'name': {
        const f = await klyro.findName(r.name)
        return payee({ address: f.address, name: `${f.name}@klyro`, id: f.name, warn: idMoved(f.name, f.address) ? `${f.name}@klyro belonged to a different account when you last paid it. Check with them before you send.` : undefined })
      }
      case 'phone': {
        await ensureSignedIn()
        const f = await klyro.findPhone(me, r.phone)
        return payee({ address: f.address, name: f.name ? `${f.name}@klyro` : r.phone })
      }
      case 'request': {
        const q = await klyro.request(r.id)
        if (q.status !== 'open') return problem(q.status === 'paid' ? 'This request is already paid.' : 'This request is no longer open.')
        return payee({ address: q.to, name: q.memo || short(q.to), asset: q.asset, amount: q.amount ?? undefined, requestId: q.id })
      }
      case 'bank':
        return { kind: 'bank', accountNumber: r.accountNumber }
      case 'handoff':
        return { kind: 'handoff', id: r.id }
      case 'elsewhere':
        return problem('That address is on another network. Send there from the web app, with the same account.')
      case 'problem':
        return problem(r.why)
    }
  } catch (e) {
    return problem((e as Error).message)
  }
}
