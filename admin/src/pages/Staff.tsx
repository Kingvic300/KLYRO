/** Staff page: who can sign in to the admin, their roles, and adding or removing people. */
import { useState } from 'react'
import { api } from '../lib/api'
import { when } from '../lib/format'
import { useAdmin } from '../lib/context'
import { confirm } from '../components/Confirm'
import { ROLES, ROLE_HELP, type Role } from '../lib/roles'
import { Button, Card, ErrorBox, Input, Pill, Select, SkList, toast, useLoad } from '../components/ui'
import { Avatar } from './Users'
import { PageHead } from './Shell'

/** Who can sign in. Emails set on the server (STAFF_EMAILS) can only be changed there. */
export default function Staff() {
  const { email: me, role: myRole } = useAdmin()
  const [role, setRole] = useState<Role>('support')
  const list = useLoad(() => api.staff(), [])
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const add = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return toast.bad('Enter an email address.')
    setBusy('add')
    try {
      await api.addStaff(email.trim(), role)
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
    if (!(await confirm({ title: `Remove ${e}?`, body: 'They are signed out at once.', action: 'Remove', danger: true }))) return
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
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card title="Staff" aside={list.data && <span className="text-xs text-dim num">{list.data.items.length} people</span>}>
          {list.error ? (
            <ErrorBox error={list.error} onRetry={list.reload} />
          ) : !list.data ? (
            <SkList rows={3} />
          ) : (
            <ul className="divide-y divide-line">
              {list.data.items.map((s) => (
                <li key={s.email} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  <div className="flex min-w-0 basis-full items-center gap-3 sm:flex-1 sm:basis-0">
                    <Avatar u={{ name: s.email, address: s.email }} />
                    <div className="min-w-0">
                    <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">
                      {s.email} {s.email === me && <span className="ml-1 rounded-full bg-raise px-2 py-0.5 text-[11px] font-medium text-dim">You</span>}
                    </p>
                    <p className="text-xs text-dim">{s.fixed ? 'Set on the server (STAFF_EMAILS)' : `Added ${when(s.addedAt)}${s.addedBy ? ` by ${s.addedBy}` : ''}`}</p>
                    </div>
                  </div>
                  {s.fixed || s.email === me || myRole !== 'owner' ? (
                    <span className="capitalize"><Pill>{s.role}</Pill></span>
                  ) : (
                    <Select
                      className="w-36"
                      value={s.role}
                      onChange={async (v) => {
                        if (!(await confirm({ title: `Make ${s.email} ${v}?`, body: ROLE_HELP[v as Role], action: 'Change role' }))) return
                        await api.addStaff(s.email, v as Role).then(() => (toast.ok('Role changed.'), list.reload()), (err: Error) => toast.bad(err.message))
                      }}
                      options={ROLES.map((r) => ({ value: r, label: r[0]!.toUpperCase() + r.slice(1) }))}
                    />
                  )}
                  {myRole === 'owner' && !s.fixed && s.email !== me && (
                    <Button variant="danger" className="h-8 px-2.5" busy={busy === s.email} onClick={() => remove(s.email)}>
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
        {myRole === 'owner' && <Card title="Add staff" className="lg:sticky lg:top-20">
          <form
            className="space-y-3 p-5"
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <Input label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@klyro.app" />
            <Select label="Role" value={role} onChange={(v) => setRole(v as Role)} options={ROLES.map((r) => ({ value: r, label: r[0]!.toUpperCase() + r.slice(1) }))} />
            <p className="rounded-xl bg-raise/60 px-4 py-3 text-xs text-dim">{ROLE_HELP[role]}</p>
            <Button variant="primary" type="submit" className="w-full" busy={busy === 'add'}>
              Add
            </Button>
            <p className="text-xs text-dim">Every role can see people's details. Add only people who need them.</p>
          </form>
        </Card>}
      </div>
    </>
  )
}
