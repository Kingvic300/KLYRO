import { useEffect, useState } from 'react'
import { AtSign, Loader2 } from 'lucide-react'
import { ensureSignedIn, StellarError, usernames } from '../lib/stellar'
import { useStore } from '../lib/store'
import { toast } from './Toast'
import { Button, CopyText, Field } from './ui'

const cache = new Map<string, string | null>()

/** This wallet's Klyro username (null if none, undefined while loading). */
export function useMyUsername() {
  const address = useStore((s) => s.stellar?.address)
  const [name, setName] = useState<string | null | undefined>(address ? cache.get(address) : undefined)
  useEffect(() => {
    if (!address) return
    let live = true
    usernames.of(address).then(
      (r) => {
        cache.set(address, r.name)
        if (live) setName(r.name)
      },
      () => live && setName(null),
    )
    return () => {
      live = false
    }
  }, [address])
  const set = (n: string | null) => {
    if (address) cache.set(address, n)
    setName(n)
  }
  return [name, set] as const
}

/** Claim or change the @username people can pay this wallet by. */
export function UsernameEditor() {
  const address = useStore((s) => s.stellar?.address)
  const [name, setName] = useMyUsername()
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!address) return null

  async function save() {
    setBusy(true)
    try {
      await ensureSignedIn()
      const r = await usernames.set(address!, draft)
      setName(r.name)
      setEditing(false)
      toast.success(`You are @${r.name}`, 'People can pay you by typing that name in Pay.')
    } catch (e) {
      toast.error('Username not saved', e instanceof StellarError ? e.message : (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="px-5 py-4">
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-raise text-dim">
          <AtSign className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">Username</span>
          <span className="block text-sm text-dim">
            {name === undefined ? 'Loading…' : name ? <CopyText value={`@${name}`} display={`@${name} · people can pay you by this name`} /> : 'Pick a name so people can pay you without your address'}
          </span>
        </span>
        {!editing && name !== undefined && (
          <Button variant="quiet" onClick={() => (setDraft(name ?? ''), setEditing(true))}>
            {name ? 'Change' : 'Pick one'}
          </Button>
        )}
      </div>
      {editing && (
        <form
          className="mt-3 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <Field className="flex-1" label="3 to 20 letters, digits or _" placeholder="tolu" maxLength={21} autoFocus value={draft} onChange={(e) => setDraft(e.target.value.replace(/^@/, '').toLowerCase())} suffix="@" />
          <Button type="submit" variant="primary" disabled={busy || draft.length < 3}>
            {busy && <Loader2 className="size-4 animate-spin" />} Save
          </Button>
          <Button type="button" variant="quiet" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      )}
    </div>
  )
}
