import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, Bot, ShieldAlert } from 'lucide-react'
import { approve } from '../../components/Approval'
import { Button, PageHead, cx } from '../../components/ui'
import { interpret, type Reply } from '../../lib/assistant'
import { askGroq, type ChatTurn } from '../../lib/llm'
import { explainApiError, useFeatures } from '../../lib/api'
import { toast } from '../../components/Toast'
import { usePortfolio } from '../../lib/hooks'
import { blocked, type Plan } from '../../lib/plan'
import { useStore } from '../../lib/store'
import AssistantStellar from './AssistantStellar'

type Msg = { id: number; from: 'you' | 'klyro'; text: string; plan?: Plan; status?: 'open' | 'signed' | 'dismissed' }

const examples = ['what’s my balance', 'send 20 USDC to …', 'give Tensor a session key for 25 USDC for 2 days', 'set daily limit to 300 USDC', 'turn off sponsorship']

/** Stellar wallets get the Stellar assistant; the older Solana wallet keeps its own. */
export default function Assistant() {
  const stellar = useStore((s) => !!s.stellar?.address)
  return stellar ? <AssistantStellar /> : <SolanaAssistant />
}

function SolanaAssistant() {
  const account = useStore((s) => s.account)!
  const holdings = usePortfolio(account.vault)
  const [msgs, setMsgs] = useState<Msg[]>([
    { id: 0, from: 'klyro', text: 'Tell me what you want to do. I prepare the instructions and explain them. Nothing is signed until you approve with your passkey.' },
  ])
  const [input, setInput] = useState('')
  const [thinking, setThinking] = useState(false)
  const ai = !!useFeatures()?.assistant
  const end = useRef<HTMLDivElement>(null)
  const nextId = useRef(1)

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [msgs])

  async function send(text: string) {
    const t = text.trim()
    if (!t || thinking) return
    const you: Msg = { id: nextId.current++, from: 'you', text: t }
    setMsgs((m) => [...m, you])
    setInput('')
    let r: Reply
    if (ai) {
      setThinking(true)
      try {
        const history: ChatTurn[] = msgs.slice(1).map((m) => ({ role: m.from === 'you' ? 'user' : 'assistant', content: m.text }))
        r = await askGroq(t, history, holdings)
      } catch (e) {
        const x = explainApiError(e)
        toast.error(x.title, `${x.body ?? ''} Answered on this device instead.`.trim())
        r = interpret(t, holdings)
      } finally {
        setThinking(false)
      }
    } else r = interpret(t, holdings)
    const bot: Msg = r.kind === 'plan' ? { id: nextId.current++, from: 'klyro', text: r.text, plan: r.plan, status: 'open' } : { id: nextId.current++, from: 'klyro', text: r.text }
    setMsgs((m) => [...m, bot])
  }

  async function run(m: Msg) {
    if (!m.plan) return
    const ok = await approve(m.plan)
    if (ok) setMsgs((all) => all.map((x) => (x.id === m.id ? { ...x, status: 'signed' } : x)))
  }

  return (
    <div className="flex min-h-[calc(100dvh-12rem)] flex-col">
      <PageHead code="// assistant" title="Transaction assistant">
        Describe a transaction, then review the instructions before you sign.{' '}
        {ai ? 'Answers come from Groq through the Klyro server.' : 'The Klyro server isn’t answering, so a simpler parser runs on this device.'}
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
              <p className={cx('text-sm leading-relaxed', m.from === 'klyro' && 'pt-1.5')}>{m.text}</p>
              {m.plan && <PlanCard plan={m.plan} status={m.status!} onReview={() => run(m)} onDismiss={() => setMsgs((all) => all.map((x) => (x.id === m.id ? { ...x, status: 'dismissed' } : x)))} />}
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
            placeholder="Describe a transaction…"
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

function PlanCard({ plan, status, onReview, onDismiss }: { plan: Plan; status: 'open' | 'signed' | 'dismissed'; onReview: () => void; onDismiss: () => void }) {
  const isBlocked = blocked(plan)
  return (
    <div className="card mt-3">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <span className="text-sm font-semibold">{plan.title}</span>
        <span className={cx('font-mono text-[11px]', status === 'signed' ? 'text-acid-ink' : status === 'dismissed' ? 'text-faint' : isBlocked ? 'text-bad' : 'text-dim')}>
          {status === 'signed' ? 'signed' : status === 'dismissed' ? 'dismissed' : isBlocked ? 'blocked' : 'ready'}
        </span>
      </div>
      <div className="px-4 py-3">
        <p className="text-sm">{plan.summary}</p>
        <ol className="mt-2 space-y-0.5 font-mono text-[11.5px] text-dim">
          {plan.instructions.map((ix, i) => (
            <li key={i}>
              {i}. {ix.programLabel}::<span className="text-fg">{ix.name}</span>
            </li>
          ))}
        </ol>
        {plan.risks.filter((r) => r.level !== 'info').map((r, i) => (
          <p key={i} className={cx('mt-2 flex gap-2 text-xs', r.level === 'block' ? 'text-bad' : 'text-warn')}>
            <ShieldAlert className="size-3.5 shrink-0" /> {r.text}
          </p>
        ))}
      </div>
      {status === 'open' && (
        <div className="flex justify-end gap-2 border-t border-line px-3 py-2">
          <Button variant="quiet" className="h-8 text-xs" onClick={onDismiss}>
            Dismiss
          </Button>
          <Button variant="primary" className="h-8 text-xs" onClick={onReview}>
            {isBlocked ? 'See why' : 'Review & sign'}
          </Button>
        </div>
      )}
    </div>
  )
}
