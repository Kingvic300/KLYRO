import { ExternalLink } from 'lucide-react'
import { Link } from 'react-router-dom'
import { STELLAR_ADDR, TX_HASH, ago, chainName, explorer, isTimeKey, label, short, tone, when } from '../lib/format'
import { Coin, NetworkLogo, hasTokenLogo } from './TokenLogo'
import { CopyText, Pill, cx } from './ui'

const STATUSY = /(^status$|_status$|^active$|^enabled$|^revoked$)/

/** One value, shown the way its column means it: a date, a wallet, a transaction, a status, JSON. */
export function Value({ k, v, network, full }: { k: string; v: unknown; network?: string | null; full?: boolean }) {
  if (v === null || v === undefined || v === '') return <span className="text-faint">—</span>
  if (typeof v === 'boolean') return <Pill tone={v ? 'ok' : 'dim'}>{v ? 'yes' : 'no'}</Pill>
  if (typeof v === 'object') {
    if (full) return <pre className="max-h-72 overflow-y-auto rounded-xl bg-raise p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(v, null, 2)}</pre>
    const n = Array.isArray(v) ? v.length : Object.keys(v).length
    return <span className="font-mono text-xs text-dim">{Array.isArray(v) ? `[${n} items]` : `{${n} fields}`}</span>
  }
  const s = String(v)
  if (STATUSY.test(k)) return <Pill tone={tone(s)}>{s}</Pill>
  if (/^(asset|dest_symbol|origin_symbol)$/.test(k) && hasTokenLogo(s)) return <Coin symbol={s} />
  if (/^(chain|dest_chain|origin_chain|from_chain|to_chain)$/.test(k))
    return (
      <span className="inline-flex items-center gap-2">
        <NetworkLogo network={s} className="size-5" />
        {chainName(s)}
      </span>
    )
  if (isTimeKey(k))
    return (
      <span title={ago(s)} className="whitespace-nowrap">
        {when(s)}
        {full && <span className="ml-2 text-xs text-dim">{ago(s)}</span>}
      </span>
    )
  if (STELLAR_ADDR.test(s)) {
    // Klyro wallets are contracts (C…): open their page here. Other accounts open on the explorer.
    return (
      <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
        {s.startsWith('C') ? (
          <Link to={`/users/${s}`} onClick={(e) => e.stopPropagation()} className="min-w-0 truncate font-mono text-xs text-acid-ink hover:underline">
            {full ? s : short(s)}
          </Link>
        ) : (
          <CopyText value={s} display={full ? s : short(s)} className="font-mono text-xs" />
        )}
        <a href={explorer(network, 'account', s)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="shrink-0 text-faint hover:text-fg" aria-label="Open on Stellar Expert">
          <ExternalLink className="size-3" />
        </a>
      </span>
    )
  }
  if (TX_HASH.test(s) && /(tx|hash)/.test(k))
    return (
      <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
        <CopyText value={s} display={full ? s : short(s)} className="font-mono text-xs" />
        <a href={explorer(network, 'tx', s)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="shrink-0 text-faint hover:text-fg" aria-label="Open on Stellar Expert">
          <ExternalLink className="size-3" />
        </a>
      </span>
    )
  if (/(^id$|_id$|_ref$|^op_id$|prefix$|credential)/.test(k)) return <CopyText value={s} display={full ? s : short(s, 8)} className="font-mono text-xs" />
  if (/(error|last_error)/.test(k)) return <span className={cx('text-bad', !full && 'line-clamp-2')}>{s}</span>
  if (/^https?:\/\//.test(s))
    return (
      <a href={s} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="break-all text-acid-ink hover:underline">
        {full ? s : short(s.replace(/^https?:\/\//, ''), 14)}
      </a>
    )
  return <span className={cx(!full && 'line-clamp-2', '[overflow-wrap:anywhere]')}>{s}</span>
}

/** Every field of a row in two columns, label above value; long values take the full width. */
export function Fields({ row, network }: { row: Record<string, unknown>; network?: string | null }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-5 px-6 py-6 sm:px-8">
      {Object.entries(row).map(([k, v]) => (
        <div key={k} className={cx('min-w-0', (typeof v === 'object' || String(v).length > 24) && 'col-span-2')}>
          <dt className="mb-1 text-sm text-dim">{label(k)}</dt>
          <dd className="min-w-0 text-[15px]">
            <Value k={k} v={v} network={network} full />
          </dd>
        </div>
      ))}
    </dl>
  )
}
