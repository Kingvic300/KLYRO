/** Compares a person's or business's name with a sanctions list. Spelling varies, so close is enough to ask a person to look. */
export interface ListedName {
  name: string
  /** The list itself calls this alias weak. */
  low?: boolean
}
export interface Listed {
  list: string
  ref: string
  kind: 'person' | 'entity'
  name: string
  names: ListedName[]
  born: number[]
}
export interface Hit {
  list: string
  ref: string
  listed: string
  matched: string
  /** Strong: refuse the order until staff have looked. Weak: only tell staff. */
  strong: boolean
  bornDiffers: boolean
}

/** Titles, particles and company endings that say nothing about who it is. */
const NOISE = new Set('mr mrs ms miss dr prof chief alhaji alh hajia hajiya mallam malam engr prince princess sir al el ul ur wal bin bi bint ibn the of and for ltd limited plc llc inc co company enterprise enterprises nig nigeria ventures'.split(' '))
/** One spelling for names written many ways. */
const SAME: Record<string, string> = Object.fromEntries(
  [
    ['muhammad', 'mohammed mohamed mohammad mohamad muhammed muhamad mohamud muhammadu mohd'],
    ['abubakar', 'abubakr aboubakar abubaker'],
    ['ahmad', 'ahmed ahmet achmad'],
    ['hussain', 'hussein husain husayn hussayn hossein'],
    ['hassan', 'hasan'],
    ['yusuf', 'yousef yousuf yusuff youssef yusif'],
    ['usman', 'osman uthman othman ousmane'],
    ['umar', 'omar umaru oumar'],
    ['ibrahim', 'ebrahim ibraheem'],
    ['abdullah', 'abdallah abdulla abdullahi'],
    ['suleiman', 'sulaiman sulayman sulaimon soleiman'],
  ].flatMap(([one, all]) => all!.split(' ').map((v) => [v, one!])),
)

/** Names so widely shared that two of them together still say little about who it is. */
const COMMON = new Set([...new Set(Object.values(SAME)), ...'ali musa sani bello garba lawal aliyu abdul aisha fatima maryam zainab khalid bilal idris ismail isah isa adam adamu haruna jibril mustafa mahmud mahmoud saleh salihu said saeed tahir rashid kabir nasir hamza hamid karim salim jamal kamal omar ishaq yakubu yahaya zakariya john james peter paul david daniel samuel joseph emmanuel michael'.split(' ')])

const cut = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !NOISE.has(w))
    .map((w) => SAME[w] ?? w)

/** The words of a name that count, spelled one way. "Abd al-Rahman" and "Abdul Rahman" are "abdulrahman". */
export function words(name: string): string[] {
  const out: string[] = []
  const all = cut(name)
  for (let i = 0; i < all.length; i++) out.push(/^abd[uea]?l?$/.test(all[i]!) && all[i + 1] ? `abdul${all[++i]}` : all[i]!)
  return out
}
const known = new WeakMap<ListedName, string[]>()
const wordsOf = (n: ListedName) => known.get(n) ?? (known.set(n, words(n.name)), known.get(n)!)

/** Whether two words are within `max` letters of each other. */
function near(a: string, b: string): boolean {
  if (a === b) return true
  const max = Math.min(a.length, b.length) >= 8 ? 2 : Math.min(a.length, b.length) >= 5 ? 1 : 0
  if (!max || Math.abs(a.length - b.length) > max) return false
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]! <= max
}

/** How many words of `short` have their own partner in `long`. */
function shared(short: string[], long: string[]) {
  const left = [...long]
  let n = 0
  for (const w of short) {
    let i = left.indexOf(w)
    if (i < 0) i = left.findIndex((x) => near(w, x))
    if (i >= 0) (left.splice(i, 1), n++)
  }
  return n
}

/** 'strong', 'weak' or null. Every word of the shorter name must be in the longer one, in any order. */
export function compare(name: string[], listed: string[]): 'strong' | 'weak' | null {
  if (!name.length || !listed.length) return null
  const [short, long] = name.length <= listed.length ? [name, listed] : [listed, name]
  if (short.length === 1) return long.length === 1 && short[0] === long[0] ? 'strong' : null
  if (shared(short, long) < short.length) return null
  const telling = short.some((w) => !COMMON.has(w))
  // Two common names, such as Muhammad Yusuf, fit thousands of innocent people: staff look, nobody is refused.
  if (short.length === long.length) return telling || short.length >= 3 ? 'strong' : 'weak'
  return telling && short.length >= 3 ? 'strong' : 'weak'
}

/** Entries a name may belong to, at most one per entry. `birthYear` can rule a person down to weak. */
export function findHits(all: Listed[], name: string, birthYear?: number): Hit[] {
  const mine = words(name)
  const out: Hit[] = []
  for (const e of all) {
    let best: { strong: boolean; matched: string } | null = null
    for (const n of e.names) {
      const c = compare(mine, wordsOf(n))
      if (c && (!best || (c === 'strong' && !n.low && !best.strong))) best = { strong: c === 'strong' && !n.low, matched: n.name }
      if (best?.strong) break
    }
    if (!best) continue
    const bornDiffers = e.kind === 'person' && !!birthYear && e.born.length > 0 && e.born.every((y) => Math.abs(y - birthYear) > 2)
    out.push({ list: e.list, ref: e.ref, listed: e.name, matched: best.matched, strong: best.strong && !bornDiffers, bornDiffers })
  }
  return out
}
