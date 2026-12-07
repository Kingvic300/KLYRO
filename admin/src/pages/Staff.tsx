import { useState } from 'react'
import { api } from '../lib/api'
import { when } from '../lib/format'
import { useAdmin } from '../lib/context'
import { Button, Card, ErrorBox, Input, Pill, SkList, toast, useLoad } from '../components/ui'
import { PageHead } from './Shell'

/** Who can sign in. Emails set on the server (STAFF_EMAILS) can only be changed there. */
export default function Staff() {
  const { email: me } = useAdmin()
  const list = useLoad(() => api.staff(), [])
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const add = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return toast.bad('Enter an email address.')
    setBusy('add')
    try {
      await api.addStaff(email.trim())
      toast.ok(`${email.trim()} can sign in now.`)
      setEmail('')
      list.reload()
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  const remove = async (e: string) => {
    if (!window.confirm(`Remove ${e}? They are signed out at once.`)) return
    setBusy(e)
    try {
      await api.removeStaff(e)
      toast.ok(`${e} removed.`)
      list.reload()
    } catch (err) {
      toast.bad((err as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return (
    <>
      <PageHead title="Staff" sub="Everyone who can sign in to Klyro Admin. They sign in with a code sent to their email." />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <Card title="Staff">
          {list.error ? (
            <ErrorBox error={list.error} onRetry={list.reload} />
          ) : !list.data ? (
            <SkList rows={3} />
          ) : (
            <ul className="divide-y divide-line">
              {list.data.items.map((s) => (
                <li key={s.email} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {s.email} {s.email === me && <span className="text-dim">(you)</span>}
                    </p>
                    <p className="text-xs text-dim">{s.fixed ? 'Set on the server (STAFF_EMAILS)' : `Added ${when(s.addedAt)}${s.addedBy ? ` by ${s.addedBy}` : ''}`}</p>
                  </div>
                  {s.fixed ? <Pill>server</Pill> : s.email !== me && (
                    <Button variant="danger" className="h-8" busy={busy === s.email} onClick={() => remove(s.email)}>
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Add staff">
          <form
            className="space-y-3 p-5"
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <Input label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@klyro.app" />
            <Button variant="primary" type="submit" className="w-full" busy={busy === 'add'}>
              Add
            </Button>
            <p className="text-xs text-dim">They can sign in straight away and see everything here, including people's details. Add only people who need it.</p>
          </form>
        </Card>
      </div>
    </>
  )
}
