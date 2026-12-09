import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowRight, ArrowUp, Bot } from 'lucide-react'
import { Button, PageHead, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStellarState } from '../../components/StellarGate'
import { explainApiError, useFeatures } from '../../lib/api'
import { assistant, type AssistantCall } from '../../lib/stellar'
import { useStore } from '../../lib/store'

/** What a reply offers: a filled-in Pay screen, or another screen. Nothing is signed from here. */
type Action = { label: string; to: string }
type Msg = { id: number; from: 'you' | 'klyro'; text: string; action?: Action }

const PAGES: Record<string, Action> = {
  swap: { label: 'Open Swap', to: '/app/swap' },
  cashout: { label: 'Open Cash out', to: '/app/cash-out' },
  buy: { label: 'Open Buy', to: '/app/buy' },
  receive: { label: 'Open Receive', to: '/app/receive' },
  bills: { label: 'Open Bills', to: '/app/bills' },
}

const examples = ['what’s my balance', 'send 5 USDC to …', 'swap XLM to USDC', 'cash out to my bank', 'buy USDC with naira']

const STELLAR_ADDR = /^[GC][A-Z2-7]{55}$/

/**
 * Who to fill in on Pay: a saved Stellar contact's address for its name, otherwise the recipient as
 * written (an address, @username or contact name), which Pay resolves and checks itself.
 */
function recipient(to: string, contacts: { name: string; address: string; chain?: string }[]): string | null {
  const t = to.trim()
  if (!t) return null
  if (STELLAR_ADDR.test(t) || t.startsWith('@')) return t
  return contacts.find((x) => x.chain === 'stellar' && x.name.toLowerCase() === t.toLowerCase())?.address ?? t
}

const payLink = (to: string, amount: number, asset: string) => `/app/pay?${new URLSearchParams({ to, amount: String(amount), asset })}`

function fromCall(call: AssistantCall, text: string, contacts: { name: string; address: string; chain?: string }[]): Omit<Msg, 'id' | 'from'> {
  let a: Record<string, unknown>
  try {
    a = JSON.parse(call.function.arguments || '{}')
  } catch {
    return { text: 'I couldn’t read that request. Try rephrasing it.' }
  }
  if (call.function.name === 'open_page') {
    const page = PAGES[String(a.page)]
    return page ? { text: text || 'You can do that here.', action: page } : { text: text || 'I can’t open that from here.' }
  }
  const to = recipient(String(a.to ?? ''), contacts)
  if (!to) return { text: 'Who should I pay? Give a Stellar address, @username or saved contact.' }
  const asset = a.asset === 'XLM' ? 'XLM' : 'USDC'
  const amount = Number(a.amount)
  return { text: text || `Pay ${amount} ${asset} to ${String(a.to)}. Review it on the Pay screen and approve with your passkey.`, action: { label: 'Review and pay', to: payLink(to, amount, asset) } }
}

/** Without the server: balance questions and "send N USDC|XLM to X". */
function local(input: string, balances: Record<string, string> | undefined, contacts: { name: string; address: string; chain?: string }[]): Omit<Msg, 'id' | 'from'> {
  const l = input.trim().toLowerCase()
  if (/balance|how much/.test(l)) {
    if (!balances) return { text: 'Your balance is still loading. Try again in a moment.' }
    return { text: `You have ${Number(balances.USDC ?? 0).toFixed(2)} USDC and ${Number(balances.XLM ?? 0).toFixed(2)} XLM.` }
  }
  const m = /(?:send|pay|transfer)\s+(\d+(?:\.\d+)?)\s*(usdc|xlm)?\s+to\s+(\S+)/i.exec(input)
  if (m) return fromCall({ function: { name: 'send', arguments: JSON.stringify({ to: m[3], amount: Number(m[1]), asset: (m[2] ?? 'usdc').toUpperCase() }) } }, '', contacts)
  for (const [k, page] of Object.entries(PAGES)) if (l.includes(k === 'cashout' ? 'cash out' : k)) return { text: 'You can do that here.', action: page }
  return { text: 'Try “send 5 USDC to @name”, “what’s my balance”, or “swap XLM to USDC”.' }
}

export default function AssistantStellar() {
  const nav = useNavigate()
  const { state } = useStellarState()
  const contacts = useStore((s) => s.contacts)
  const ai = !!useFeatures()?.assistant
  const [msgs, setMsgs] = useState<Msg[]>([{ id: 0, from: 'klyro', text: 'Ask about your wallet, or tell me what to pay. I fill in the Pay screen; nothing moves until you approve it with your passkey.' }])
  const [input, setInput] = useState('')
  const [thinking, setThinking] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const nextId = useRef(1)

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [msgs])

  async function send(text: string) {
    const t = text.trim()
    if (!t || thinking) return
    setMsgs((m) => [...m, { id: nextId.current++, from: 'you', text: t }])
    setInput('')
    let r: Omit<Msg, 'id' | 'from'>
    if (ai) {
      setThinking(true)
      try {
        const history = msgs.slice(1).map((m) => ({ role: m.from === 'you' ? ('user' as const) : ('assistant' as const), content: m.text }))
        const res = await assistant.chat([...history.slice(-8), { role: 'user', content: t }])
        const msg = res.choices?.[0]?.message
        const call = msg?.tool_calls?.[0]
        r = call ? fromCall(call, (msg?.content ?? '').trim(), contacts) : { text: (msg?.content ?? '').trim() || 'I didn’t get that. Try rephrasing.' }
      } catch (e) {
        const x = explainApiError(e)
        toast.error(x.title, `${x.body ?? ''} Answered on this device instead.`.trim())
        r = local(t, state?.balances, contacts)
      } finally {
        setThinking(false)
      }
    } else r = local(t, state?.balances, contacts)
    setMsgs((m) => [...m, { id: nextId.current++, from: 'klyro', ...r }])
  }

  return (
    <div className="flex min-h-[calc(100dvh-12rem)] flex-col">
      <PageHead code="// assistant" title="Assistant">
        Ask about your wallet or describe a payment, then review it before you approve.{' '}
        {ai ? 'Answers come from Groq through the Klyro server.' : 'The Klyro server isn’t answering, so a simpler helper runs on this device.'}
      </PageHead>

      <div className="flex-1 space-y-4">
        {msgs.map((m) => (
          <motion.div key={m.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className={cx('flex gap-3', m.from === 'you' && 'justify-end')}>
            {m.from === 'klyro' && (
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-acid text-on-acid">
                <Bot className="size-4" strokeWidth={1.6} />
              </span>
            )}
            <div className={cx('max-w-[85%] sm:max-w-[70%]', m.from === 'you' ? 'rounded-2xl rounded-br-md bg-fg px-4 py-2.5 text-ink' : '')}>
              <p className={cx('whitespace-pre-line text-sm leading-relaxed', m.from === 'klyro' && 'pt-1.5')}>{m.text}</p>
              {m.action && (
                <Button variant="primary" className="mt-3 h-9 text-xs" onClick={() => nav(m.action!.to)}>
                  {m.action.label} <ArrowRight className="size-3.5" />
                </Button>
              )}
            </div>
          </motion.div>
        ))}
        <AnimatePresence>
          {thinking && (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="flex gap-3">
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-acid text-on-acid">
                <Bot className="size-4" strokeWidth={1.6} />
              </span>
              <span className="flex items-center gap-1.5 rounded-2xl bg-raise px-4 py-3" aria-label="Thinking">
                {[0, 1, 2].map((i) => (
                  <motion.span key={i} className="size-2 rounded-full bg-dim" animate={{ y: [0, -5, 0], opacity: [0.4, 1, 0.4] }} transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.15 }} />
                ))}
              </span>
            </motion.div>
          )}
        </AnimatePresence>
        <div ref={end} />
      </div>

      <div className="sticky bottom-20 mt-8 lg:bottom-6">
        <div className="mb-2 flex flex-wrap gap-1.5 pb-1">
          {examples.map((e) => (
            <button key={e} onClick={() => setInput(e.replace('…', ''))} className="shrink-0 rounded-full border border-line bg-panel px-3 py-1.5 text-xs text-dim transition-colors hover:border-fg hover:text-fg">
              {e}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            send(input)
          }}
          className="card flex items-center rounded-full p-1.5 pl-2 focus-within:border-acid-ink"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask or describe a payment…"
            className="h-14 min-w-0 flex-1 bg-transparent px-3 text-[15px] placeholder:text-faint focus:outline-none"
            aria-label="Message"
          />
          <button type="submit" disabled={!input.trim() || thinking} className="grid size-11 shrink-0 place-items-center rounded-full bg-acid text-on-acid transition-transform active:scale-95 disabled:bg-raise disabled:text-faint" aria-label="Send">
            <ArrowUp className="size-4" />
          </button>
        </form>
      </div>
    </div>
  )
}
