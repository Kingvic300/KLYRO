import { Check } from 'lucide-react'
import { cx } from './ui'
import { Select } from './Select'
import { useState } from 'react'
import { bankImage, bankLogo, popularBanks, recentBankCodes, type Bank } from '../lib/banks'

const initials = (name: string) =>
  name
    .replace(/\b(bank|microfinance|limited|ltd|plc|of|for|digital|services|nigeria|mfb)\b/gi, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || name.slice(0, 2).toUpperCase()

function Tile({ label, logo, on, onClick }: { label: string; logo?: string; on: boolean; onClick: () => void }) {
  const [broken, setBroken] = useState(false)
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx('flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-sm font-medium transition-colors', on ? 'border-acid-ink bg-acid/12 ring-1 ring-acid-ink/30' : 'border-line hover:border-line-strong')}
    >
      {logo && !broken ? (
        <img src={logo} alt="" draggable={false} onError={() => setBroken(true)} className="size-7 shrink-0 rounded-full object-cover" />
      ) : (
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-raise font-display text-[11px] font-bold text-dim">{initials(label)}</span>
      )}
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
  const short = new Map(popular.map((p) => [p.bank.code, p]))
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Bank</p>
      {recent.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs text-dim">Recent</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {recent.map((b) => (
              <Tile key={b.code} label={short.get(b.code)?.label ?? b.name} logo={short.get(b.code) ? bankLogo(short.get(b.code)!.key) : undefined} on={value === b.code} onClick={() => onChange(b.code)} />
            ))}
          </div>
        </div>
      )}
      {popular.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs text-dim">Popular</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {popular.map(({ key, label, bank }) => (
              <Tile key={bank.code} label={label} logo={bankLogo(key)} on={value === bank.code} onClick={() => onChange(bank.code)} />
            ))}
          </div>
        </div>
      )}
      <Select label="Any other bank" placeholder="Find any bank in Nigeria" searchable value={value} onChange={onChange} options={banks.map((b) => ({ value: b.code, label: b.name, image: bankImage(b.name) }))} />
    </div>
  )
}
