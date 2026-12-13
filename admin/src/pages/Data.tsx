import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Search } from 'lucide-react'
import { useAdmin } from '../lib/context'
import { PageHead } from './Shell'

const ORDER = ['People', 'Money', 'Naira', 'Developers', 'System', 'Solana']

/** Every table Klyro keeps, for the rare look-up the menu leaves out. */
export default function Data() {
  const { resources } = useAdmin()
  const [q, setQ] = useState('')
  const n = q.trim().toLowerCase()
  const rank = (g: string) => ORDER.indexOf(g) + 1 || ORDER.length + 1
  const groups = [...new Set(resources.map((r) => r.group))].sort((a, b) => rank(a) - rank(b))
  return (
    <>
      <PageHead title="All data" sub="Every table Klyro keeps. A person's own records are also on their page under Users." />
      <label className="relative mb-6 block max-w-md">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find a table"
          aria-label="Find a table"
          className="h-10 w-full rounded-lg border border-line-strong bg-panel pr-3 pl-9 text-[14px] placeholder:text-faint focus:border-acid-ink focus:ring-3 focus:ring-acid/15 focus:outline-none"
        />
      </label>
      <div className="grid gap-x-10 gap-y-8 sm:grid-cols-2 xl:grid-cols-3">
        {groups.map((g) => {
          const list = resources.filter((r) => r.group === g && (!n || r.label.toLowerCase().includes(n) || r.key.includes(n)))
          if (!list.length) return null
          return (
            <section key={g}>
              <h2 className="mb-2 text-[13px] font-semibold text-dim">{g}</h2>
              <ul className="divide-y divide-line border-y border-line">
                {list.map((r) => (
                  <li key={r.key}>
                    <Link to={r.key === 'users' ? '/r/users' : `/r/${r.key}`} className="flex items-center justify-between gap-3 py-2.5 text-[14px] hover:text-acid-ink">
                      {r.label}
                      <span className="font-mono text-[11px] text-faint">{r.key}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </>
  )
}
