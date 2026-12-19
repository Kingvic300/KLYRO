/** The wallet's own notes and tags on payments, loaded once and shared by every screen that shows them. */
import { useEffect, useSyncExternalStore } from 'react'
import { myAddress, paymentNotes } from './stellar'

export interface PaymentNote {
  id: string
  note: string
  tag: string
  updatedAt: string
}

let notes: Record<string, PaymentNote> = {}
let loadedFor = ''
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

async function load(wallet: string) {
  if (loadedFor === wallet) return
  loadedFor = wallet
  try {
    const r = await paymentNotes.list(wallet)
    notes = Object.fromEntries(r.items.map((n) => [n.id, n]))
    emit()
  } catch {
    loadedFor = ''
  }
}

/** Every note, by payment id. Loads on first use. */
export function usePaymentNotes(): Record<string, PaymentNote> {
  const wallet = myAddress()
  useEffect(() => {
    if (wallet) void load(wallet)
  }, [wallet])
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => notes,
  )
}

/** Saves a note and tag on one payment; both empty removes it. Shown at once, put back if the server refuses. */
export async function savePaymentNote(id: string, note: string, tag: string) {
  const wallet = myAddress()
  if (!wallet) throw new Error('Sign in to save a note.')
  const before = notes
  const next = { ...notes }
  if (note || tag) next[id] = { id, note, tag, updatedAt: new Date().toISOString() }
  else delete next[id]
  notes = next
  emit()
  try {
    const r = await paymentNotes.put(wallet, id, { note, tag })
    if (r.item) notes = { ...notes, [id]: r.item }
    emit()
  } catch (e) {
    notes = before
    emit()
    throw e
  }
}
