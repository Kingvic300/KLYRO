/** People paid from this phone, and bank accounts kept for cash-outs. On this phone only. */
import { useSyncExternalStore } from 'react'
import { read, write } from './storage'

export interface Person {
  address: string
  /** Their Klyro ID, or the number or address they were paid by. */
  name: string
  at: number
}
export interface SavedBank {
  bankName: string
  accountNumber: string
  /** The holder, as the bank gave it. */
  accountName: string
  at: number
}

function list<T extends { at: number }>(key: string, same: (a: T, b: T) => boolean, most: number) {
  const subs = new Set<() => void>()
  let raw: T[] | null = null
  let of: unknown
  /** The same array until it changes, and read again after a sign-out has emptied storage. */
  const all = () => {
    const now = read<T[]>(key)
    const text = JSON.stringify(now)
    if (raw === null || text !== of) ((raw = Array.isArray(now) ? now : []), (of = text))
    return raw
  }
  const set = (v: T[]) => (write(key, v), subs.forEach((f) => f()))
  return {
    all,
    add: (x: T) => set([x, ...all().filter((y) => !same(x, y))].slice(0, most)),
    remove: (x: T) => set(all().filter((y) => !same(x, y))),
    use: () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), all),
  }
}
const people = list<Person>('klyro.people', (a, b) => a.address === b.address, 50)
const banks = list<SavedBank>('klyro.banks', (a, b) => a.accountNumber === b.accountNumber && a.bankName === b.bankName, 12)

export const usePeople = people.use
export const rememberPerson = (address: string, name: string) => people.add({ address, name, at: Date.now() })
export const nameFor = (address: string, from: Person[]) => from.find((p) => p.address === address)?.name

export const useSavedBanks = banks.use
export const saveBank = (b: Omit<SavedBank, 'at'>) => banks.add({ ...b, at: Date.now() })
export const forgetBank = banks.remove

/** True when this phone has paid this Klyro ID before and it now belongs to someone else. */
const IDS = 'klyro.idsPaid'
export const idMoved = (name: string, address: string) => {
  const was = read<Record<string, string>>(IDS)?.[name]
  return !!was && was !== address
}
export const rememberId = (name: string, address: string) => write(IDS, { ...read<Record<string, string>>(IDS), [name]: address })
