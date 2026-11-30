import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { AtSign, Loader2, Search, Send, UserPlus } from 'lucide-react'
import { MainnetNotice } from '../../components/Notice'
import { toast } from '../../components/Toast'
import { Button, CopyText, PageHead, Panel } from '../../components/ui'
import { resolveSolName } from '../../lib/solana'
import { setState, uid } from '../../lib/store'

export default function Names() {
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ name: string; owner: string | null } | null>(null)
  const nav = useNavigate()

  async function look() {
    const name = q.trim().toLowerCase().replace(/\.sol$/, '')
    if (!name) return
    setBusy(true)
    try {
      setResult({ name, owner: await resolveSolName(name) })
    } catch {
      toast.error('Lookup failed', 'The name service did not answer. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHead title="Names">Look up a .sol name and pay its owner, or save it as a contact.</PageHead>
      <MainnetNotice what="Names" />
      <Panel>
        <form
          className="flex gap-2 p-4"
          onSubmit={(e) => {
            e.preventDefault()
            look()
          }}
        >
          <label className="flex flex-1 items-center gap-2 rounded-full border border-line-strong bg-ink pr-4 pl-4 focus-within:border-acid-ink">
            <AtSign className="size-4 text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="bonfida.sol" className="h-12 w-full bg-transparent focus:outline-none" spellCheck={false} />
            <span className="text-sm text-faint">.sol</span>
          </label>
          <Button variant="primary" type="submit" disabled={busy || !q.trim()} className="h-12">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Look up
          </Button>
        </form>
        <AnimatePresence mode="wait">
          {result && (
            <motion.div key={result.name + result.owner} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="border-t border-line p-5">
              {result.owner ? (
                <div className="flex flex-wrap items-center gap-4">
                  <span className="grid size-12 place-items-center rounded-2xl bg-acid font-display text-lg font-bold text-on-acid">{result.name[0].toUpperCase()}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-xl font-semibold">{result.name}.sol</span>
                    <CopyText value={result.owner} className="text-sm text-dim" />
                  </span>
                  <Button onClick={() => (setState((s) => ({ ...s, contacts: [{ id: uid(), name: `${result.name}.sol`, chain: 'solana', address: result.owner!, addedAt: Date.now() }, ...s.contacts] })), toast.success('Saved to contacts'))}>
                    <UserPlus className="size-4" /> Save
                  </Button>
                  <Button variant="primary" onClick={() => nav(`/app/send?to=${result.owner}`)}>
                    <Send className="size-4" /> Pay
                  </Button>
                </div>
              ) : (
                <p className="text-dim">
                  <span className="font-semibold text-fg">{result.name}.sol</span> isn’t registered, or has no owner set.
                </p>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </Panel>
    </>
  )
}
