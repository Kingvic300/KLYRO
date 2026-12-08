/**
 * Does the name someone typed (as on their BVN or NIN) belong to the same person as the name their
 * bank returns? Banks reorder names (surname first), drop or add a middle name, and shorten names to
 * initials, so this compares words in any order:
 *   - a word matches the same word, or its initial ("A" matches "Adebayo");
 *   - at least two words must match (a first name alone is not enough), and every word of the
 *     shorter name but one.
 * "Victor King Okafor" matches "OKAFOR VICTOR" and "OKAFOR VICTOR K."; "John Doe" does not match "Jane Doe".
 */
const words = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean)

export function namesMatch(typed: string, bank: string): boolean {
  const a = words(typed)
  const b = words(bank)
  if (a.length === 0 || b.length === 0) return false
  const left = [...b]
  let same = 0
  // Whole words first, so an initial never takes a word a full match needed.
  const rest: string[] = []
  for (const w of a) {
    const i = left.indexOf(w)
    if (i >= 0) (left.splice(i, 1), same++)
    else rest.push(w)
  }
  for (const w of rest) {
    const i = left.findIndex((x) => (x.length === 1 && w.startsWith(x)) || (w.length === 1 && x.startsWith(w)))
    if (i >= 0) (left.splice(i, 1), same++)
  }
  const shorter = Math.min(a.length, b.length)
  return same >= 2 && same >= shorter - 1
}
