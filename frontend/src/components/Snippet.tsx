/** A block of code with its name and a copy button, and tabs when there is one for each language. */
import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { cx } from './ui'

/** Tiny highlighter: strings, comments, keywords. */
function highlight(code: string) {
  // Two slashes inside an address are not a comment.
  const re = /((?<!:)\/\/[^\n]*)|('(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(import|from|const|await|new|async|return|export|function|if|throw)\b|\b(\d+(?:\.\d+)?)\b/g
  const out: (string | { t: string; c: string })[] = []
  let last = 0
  for (const m of code.matchAll(re)) {
    if (m.index! > last) out.push(code.slice(last, m.index))
    const c = m[1] ? 'text-faint' : m[2] ? 'text-acid-ink' : m[3] ? 'text-[#b8a4ff]' : 'text-warn'
    out.push({ t: m[0], c })
    last = m.index! + m[0].length
  }
  out.push(code.slice(last))
  return out.map((p, i) => (typeof p === 'string' ? p : <span key={i} className={p.c}>{p.t}</span>))
}

export function Snippet({ code: only = '', file, tabs }: { code?: string; file?: string; tabs?: { label: string; code: string }[] }) {
  const [done, setDone] = useState(false)
  const [tab, setTab] = useState(0)
  const code = tabs ? tabs[tab]!.code : only
  return (
    <div className="theme-dark overflow-hidden rounded-card border border-line bg-panel text-fg shadow-[var(--k-shadow)]">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        {tabs ? (
          <div role="tablist" aria-label="Language" className="-my-2.5 -ml-2 flex min-w-0 overflow-x-auto">
            {tabs.map((t, i) => (
              <button key={t.label} role="tab" aria-selected={i === tab} onClick={() => setTab(i)} className={cx('relative h-11 shrink-0 px-2.5 text-[13px] font-medium', i === tab ? 'text-fg' : 'text-dim hover:text-fg')}>
                {t.label}
                {i === tab && <span className="absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-acid" />}
              </button>
            ))}
          </div>
        ) : (
          <span className="font-mono text-xs text-dim">{file ?? 'ts'}</span>
        )}
        <button
          onClick={() => {
            navigator.clipboard.writeText(code)
            setDone(true)
            setTimeout(() => setDone(false), 1200)
          }}
          className="-my-2 -mr-2 grid size-10 place-items-center rounded-lg text-dim hover:text-fg"
          aria-label="Copy code"
        >
          {done ? <Check className="size-3.5 text-acid-ink" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <pre className="p-4 font-mono text-[12.5px] leading-[1.7] text-fg whitespace-pre-wrap [overflow-wrap:anywhere]">
        <code>{highlight(code)}</code>
      </pre>
    </div>
  )
}

