import { Check } from 'lucide-react'
import { cx } from './ui'
import { Select } from './Select'
import { popularBanks, recentBankCodes, type Bank } from '../lib/banks'

const initials = (name: string) =>
  name
    .replace(/\b(bank|microfinance|limited|ltd|plc|of|for|digital|services|nigeria|mfb)\b/gi, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || name.slice(0, 2).toUpperCase()

function Tile({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx('flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-sm font-medium transition-colors', on ? 'border-acid-ink bg-acid/12 ring-1 ring-acid-ink/30' : 'border-line hover:border-line-strong')}
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-raise font-display text-[11px] font-bold text-dim">{initials(label)}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {on && <Check className="size-4 shrink-0 text-acid-ink" />}
    </button>
  )
}

/**
 * Where to send it: banks you used before, the nine most used, and a search over every bank in Nigeria.
 * Whatever is picked here is the bank for the account number below; the full list is always one tap away.
 */
export function BankPicker({ banks, value, onChange }: { banks: Bank[]; value: string; onChange: (code: string) => void }) {
  const recent = recentBankCodes()
    .map((c) => banks.find((b) => b.code === c))
    .filter((b): b is Bank => !!b)
  const popular = popularBanks(banks)
  const short = new Map(popular.map((p) => [p.bank.code, p.label]))
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Bank</p>
      {recent.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs text-dim">Recent</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {recent.map((b) => (
              <Tile key={b.code} label={short.get(b.code) ?? b.name} on={value === b.code} onClick={() => onChange(b.code)} />
            ))}
          </div>
        </div>
      )}
      {popular.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs text-dim">Popular</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {popular.map(({ label, bank }) => (
              <Tile key={bank.code} label={label} on={value === bank.code} onClick={() => onChange(bank.code)} />
            ))}
          </div>
        </div>
      )}
      <Select label="Any other bank" placeholder="Find any bank in Nigeria" searchable value={value} onChange={onChange} options={banks.map((b) => ({ value: b.code, label: b.name }))} />
    </div>
  )
}
