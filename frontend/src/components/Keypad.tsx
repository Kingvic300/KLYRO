import { Delete } from 'lucide-react'
import { haptic } from '../lib/haptic'
import { cx } from './ui'

/** True on phones and tablets, which bring their own number keyboard. */
export const touchScreen = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches

/** Applies one key to an amount string: digits, one decimal point, backspace, and a decimals limit. */
export function pressKey(value: string, key: string, decimals: number) {
  if (key === 'back') return value.slice(0, -1)
  if (key === '.') return decimals === 0 || value.includes('.') ? value : (value || '0') + '.'
  const [, frac] = value.split('.')
  if (frac !== undefined && frac.length >= decimals) return value
  if (value === '0') return key
  if (value.replace('.', '').length >= 12) return value
  return value + key
}

/**
 * Quick-amount chips and, with `pad`, a number pad under them. The pad is for computers: phones use their own
 * keyboard. Pressing a key leaves the amount box focused, so the keyboard's number keys keep working.
 */
export function Keypad({ value, onChange, decimals, quick, pad = true }: { pad?: boolean; value: string; onChange: (v: string) => void; decimals: number; quick?: { label: string; value: string }[] }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', decimals ? '.' : '', '0', 'back']
  const press = (k: string) => {
    haptic()
    onChange(pressKey(value, k, decimals))
  }
  return (
    <div className="select-none">
      {quick && quick.length > 0 && (
        <div className={cx('flex gap-2', pad && 'mb-3')}>
          {quick.map((q) => (
            <button key={q.label} type="button" onClick={() => (haptic(), onChange(q.value))} className={cx('flex-1 rounded-full border py-2 text-sm font-medium transition-colors', value === q.value ? 'border-fg bg-fg text-ink' : 'border-line bg-raise')}>
              {q.label}
            </button>
          ))}
        </div>
      )}
      {pad && <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Number pad">
        {keys.map((k, i) =>
          k ? (
            <button
              key={i}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => press(k)}
              aria-label={k === 'back' ? 'Delete' : k === '.' ? 'Decimal point' : k}
              className="grid h-14 place-items-center rounded-2xl font-display text-2xl font-medium transition-[background-color,transform] hover:bg-raise/60 active:scale-95 active:bg-raise"
            >
              {k === 'back' ? <Delete className="size-6" strokeWidth={1.8} /> : k}
            </button>
          ) : (
            <span key={i} />
          ),
        )}
      </div>}
    </div>
  )
}
