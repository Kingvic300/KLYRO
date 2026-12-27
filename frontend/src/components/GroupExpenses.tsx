/**
 * A group's shared spending, kept on this device: who paid what for the group, and the fewest payments
 * that settle everyone up. Only shows the numbers; nothing is requested or sent from here.
 */
import { AmountField, useMoney } from './Money'
import { useState } from 'react'
import { Plus, Trash2, Users } from 'lucide-react'
import { Button, Field, Panel } from './ui'

interface Expense {
  id: string
  what: string
  paidBy: string
  amount: number
}
interface Group {
  people: string[]
  expenses: Expense[]
}
const KEY = 'klyro.group'
const load = (): Group => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '') as Group
  } catch {
    return { people: [], expenses: [] }
  }
}

/** The fewest transfers that leave everyone even: biggest debtor pays biggest creditor, repeated. */
export function settle(people: string[], expenses: Expense[]) {
  const total = expenses.reduce((a, e) => a + e.amount, 0)
  const share = people.length ? total / people.length : 0
  const bal = people.map((p) => ({ p, v: expenses.filter((e) => e.paidBy === p).reduce((a, e) => a + e.amount, 0) - share }))
  const out: { from: string; to: string; amount: number }[] = []
  const debt = bal.filter((b) => b.v < -0.005).sort((a, b) => a.v - b.v)
  const cred = bal.filter((b) => b.v > 0.005).sort((a, b) => b.v - a.v)
  let i = 0
  let j = 0
  while (i < debt.length && j < cred.length) {
    const amt = Math.min(-debt[i].v, cred[j].v)
    out.push({ from: debt[i].p, to: cred[j].p, amount: Math.round(amt * 100) / 100 })
    debt[i].v += amt
    cred[j].v -= amt
    if (debt[i].v > -0.005) i++
    if (cred[j].v < 0.005) j++
  }
  return { total, share, out }
}

export function GroupExpenses() {
  const [g, setG] = useState<Group>(load)
  const money = useMoney()
  const [person, setPerson] = useState('')
  const [what, setWhat] = useState('')
  const [amount, setAmount] = useState('')
  const [paidBy, setPaidBy] = useState('')
  const save = (n: Group) => (setG(n), localStorage.setItem(KEY, JSON.stringify(n)))
  const s = settle(g.people, g.expenses)
  return (
    <Panel className="lg:col-span-2" label="Group expenses" aside={<Users className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <p className="text-sm text-dim">For a trip or a shared flat: note who paid for what, and see who owes whom. Kept on this device; nothing is sent.</p>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            const p = person.trim()
            if (p && !g.people.includes(p)) save({ ...g, people: [...g.people, p] })
            setPerson('')
          }}
        >
          <Field className="flex-1" label="Add someone" placeholder="Name (add yourself too)" maxLength={30} value={person} onChange={(e) => setPerson(e.target.value)} />
          <Button type="submit" disabled={!person.trim()} aria-label="Add person">
            <Plus className="size-4" />
          </Button>
        </form>
        {g.people.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {g.people.map((p) => (
              <span key={p} className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-xs">
                {p}
                <button aria-label={`Remove ${p}`} onClick={() => save({ people: g.people.filter((x) => x !== p), expenses: g.expenses.filter((e) => e.paidBy !== p) })} className="text-faint hover:text-bad">
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {g.people.length > 1 && (
          <form
            className="grid gap-2 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault()
              const a = Number(amount)
              if (!what.trim() || !(a > 0) || !paidBy) return
              save({ ...g, expenses: [{ id: crypto.randomUUID(), what: what.trim(), paidBy, amount: a }, ...g.expenses] })
              setWhat('')
              setAmount('')
            }}
          >
            <Field label="What" placeholder="Fuel" maxLength={40} value={what} onChange={(e) => setWhat(e.target.value)} />
            <AmountField label="Amount" asset="USD" value={amount} onChange={setAmount} />
            <label className="block">
              <span className="micro mb-1.5 block">Paid by</span>
              <select value={paidBy} onChange={(e) => setPaidBy(e.target.value)} className="h-11 w-full rounded-xl border border-line bg-ink px-3 text-sm">
                <option value="">Choose</option>
                {g.people.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <Button type="submit" className="mb-0.5" disabled={!what.trim() || !(Number(amount) > 0) || !paidBy}>
              Add
            </Button>
          </form>
        )}
        {g.expenses.length > 0 && (
          <>
            <ul className="divide-y divide-line rounded-xl border border-line text-sm">
              {g.expenses.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 px-3.5 py-2">
                  <span className="min-w-0 truncate">
                    {e.what} <span className="text-xs text-dim">paid by {e.paidBy}</span>
                  </span>
                  <span className="flex items-center gap-2 tabular-nums">
                    {money(e.amount.toFixed(2), 'USD')}
                    <button aria-label={`Remove ${e.what}`} onClick={() => save({ ...g, expenses: g.expenses.filter((x) => x.id !== e.id) })} className="text-faint hover:text-bad">
                      <Trash2 className="size-3.5" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <div className="rounded-2xl bg-raise/60 p-4 text-sm">
              <p>
                Total {money(s.total.toFixed(2), 'USD')}, {money(s.share.toFixed(2), 'USD')} each.
              </p>
              {s.out.length ? (
                <ul className="mt-2 space-y-1">
                  {s.out.map((t, i) => (
                    <li key={i}>
                      <span className="font-medium">{t.from}</span> pays <span className="font-medium">{t.to}</span> <span className="tabular-nums">{money(t.amount.toFixed(2), 'USD')}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-mint">Everyone is even.</p>
              )}
            </div>
            <Button onClick={() => save({ people: g.people, expenses: [] })}>Start over, keep the people</Button>
          </>
        )}
      </div>
    </Panel>
  )
}
