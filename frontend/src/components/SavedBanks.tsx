/** The bank accounts a person chose to keep for cash-outs: one tap fills in the bank and the number. Kept on this device only. */
import { Check, X } from 'lucide-react'
import { bankImage, bankLogo, bankOf, popularBanks, type Bank, type SavedBank } from '../lib/banks'
import { removeBank, restoreBank, useSavedBanks } from '../lib/savedBanks'
import { toast } from './Toast'
import { cx } from './ui'

/** `onPick` with null: a new account is to be typed. */
export function SavedBanks({ banks, picked, onPick }: { banks: Bank[]; picked: SavedBank | undefined; onPick: (b: SavedBank | null) => void }) {
  const saved = useSavedBanks()
  if (!saved.length) return null
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium">Saved accounts</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {saved.map((b) => {
          const on = picked?.id === b.id
          const popular = popularBanks([{ code: '', name: b.bankName }])[0]
          const logo = popular ? bankLogo(popular.key) : bankImage(b.bankName)
          return (
            <li key={b.id} className={cx('flex min-w-0 items-center rounded-xl border transition-colors', on ? 'border-acid-ink bg-acid/12 ring-1 ring-acid-ink/30' : 'border-line hover:border-line-strong')}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => (bankOf(b, banks) ? onPick(b) : toast.error('Bank not available', `Klyro can't pay out to ${b.bankName} right now.`))}
                className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-2.5 text-left"
              >
                {logo ? <img src={logo} alt="" draggable={false} className="size-8 shrink-0 rounded-full object-cover" /> : <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-raise font-display text-xs font-bold text-dim">{b.bankName.slice(0, 2).toUpperCase()}</span>}
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-sm font-medium">{b.accountName}</span>
                  <span className="block truncate text-xs text-dim">
                    {b.bankName} ••{b.accountNumber.slice(-4)}
                  </span>
                </span>
                {on && <Check className="size-4 shrink-0 text-acid-ink" />}
              </button>
              <button
                type="button"
                aria-label={`Remove ${b.accountName}, ${b.bankName} ending ${b.accountNumber.slice(-4)}`}
                onClick={() => {
                  if (on) onPick(null)
                  removeBank(b.id)
                  toast.undo('Account removed', () => restoreBank(b))
                }}
                className="grid size-10 shrink-0 place-items-center text-faint hover:text-bad"
              >
                <X className="size-4" />
              </button>
            </li>
          )
        })}
      </ul>
      {picked && (
        <button type="button" onClick={() => onPick(null)} className="mt-2 text-sm font-medium underline underline-offset-4">
          Use a different account
        </button>
      )}
    </div>
  )
}
