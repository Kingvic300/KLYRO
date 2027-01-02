/**
 * The person's half of the recovery code, kept in their own Google Drive, in the hidden folder only Klyro's app can open there.
 * Only ever a half, never a whole code: Google alone opens nothing. It goes from this device straight to Google, so Klyro
 * never sees it. Google's own script is not loaded, because it could read a code on screen: signing in is a small window
 * that ends on our /google-backup.html, which passes back a one-hour key to that folder and nothing else.
 */
import { base64 } from '@scure/base'
import { parseHalf, type SavedHalf } from './driveHalf'
import { call } from './stellar'

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const FILES = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id'
/** Also in public/google-backup.html. */
const CHANNEL = 'klyro.google'
const SIGN_IN_MS = 5 * 60_000

/** Google's id for Klyro's app, or null where it is not switched on. */
export const googleClient = () => call<{ google: string | null }>('GET', '/v1/recovery-code/config').then((x) => x.google, () => null)

/* ------------------------------------------------------------------ signing in */

/** Call it straight from a tap, before anything is awaited, or the browser blocks the window. Ends when `stop` fires. */
export function googleSignIn(client: string, stop: AbortSignal): Promise<string> {
  const state = base64.encode(crypto.getRandomValues(new Uint8Array(18)))
  const q = new URLSearchParams({ client_id: client, redirect_uri: `${location.origin}/google-backup.html`, response_type: 'token', scope: SCOPE, state, prompt: 'select_account' })
  return new Promise((done, fail) => {
    const ch = new BroadcastChannel(CHANNEL)
    const end = () => {
      clearTimeout(timer)
      ch.close()
      stop.removeEventListener('abort', cancelled)
    }
    const no = (why: string) => (end(), fail(new Error(why)))
    const cancelled = () => (win?.close(), no('Google sign-in was cancelled.'))
    const timer = setTimeout(() => no('Google sign-in took too long. Try again.'), SIGN_IN_MS)
    stop.addEventListener('abort', cancelled)
    ch.onmessage = (e) => {
      const r = new URLSearchParams(String(e.data))
      // Another window's answer, or one we never asked for.
      if (r.get('state') !== state) return
      const token = r.get('access_token')
      if (!token) return no(r.get('error') === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google did not let Klyro in. Try again.')
      if (!(r.get('scope') ?? '').split(' ').includes(SCOPE)) return no('Klyro needs permission for its own folder in your Google Drive. Try again and allow it.')
      end()
      done(token)
    }
    const win = window.open(`https://accounts.google.com/o/oauth2/v2/auth?${q}`, 'klyro-google', 'popup,width=480,height=680')
    if (!win) no('Your browser blocked the Google window. Allow pop-ups for Klyro and try again.')
  })
}

/* ------------------------------------------------------------------ the folder */

async function drive(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  const r = await fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, referrerPolicy: 'no-referrer' }).catch(() => {
    throw new Error('Google Drive could not be reached. Check your connection and try again.')
  })
  if (r.ok || (init.method === 'DELETE' && r.status === 404)) return r
  if (r.status === 401) throw new Error('Your Google sign-in ended. Sign in again.')
  if (r.status === 403) throw new Error('Google Drive refused. Your Drive may be full, or Klyro was not given permission.')
  throw new Error('Google Drive is not working right now. Try again in a minute.')
}
const nameOf = (wallet: string) => `klyro-half-${wallet}.json`
async function ids(token: string, wallet: string): Promise<string[]> {
  const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name = '${nameOf(wallet)}'`, orderBy: 'createdTime desc', pageSize: '100', fields: 'files(id)' })
  return ((await (await drive(token, `${FILES}?${q}`)).json()) as { files: { id: string }[] }).files.map((f) => f.id)
}
const read = async (token: string, id: string, wallet: string) => parseHalf(await (await drive(token, `${FILES}/${encodeURIComponent(id)}?alt=media`)).json().catch(() => null), wallet)

/** Saves one more copy and reads it back. Earlier ones stay until `keepOnly`, since the old code still counts until the new one is saved with Klyro. */
export async function saveToDrive(token: string, file: SavedHalf): Promise<string> {
  const cut = `klyro-${crypto.randomUUID()}`
  const part = (x: unknown) => `--${cut}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(x)}\r\n`
  const r = await drive(token, UPLOAD, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${cut}` }, body: `${part({ name: nameOf(file.wallet), parents: ['appDataFolder'] })}${part(file)}--${cut}--` })
  const { id } = (await r.json()) as { id: string }
  if (JSON.stringify(await read(token, id, file.wallet)) !== JSON.stringify(file)) throw new Error('Google Drive did not keep the copy correctly. Try again.')
  return id
}
/** Every copy for this wallet, newest first. */
export const findInDrive = async (token: string, wallet: string) =>
  (await Promise.all((await ids(token, wallet)).map((id) => read(token, id, wallet)))).filter((f): f is SavedHalf => !!f)
/** Deletes this wallet's copies, but the one named. */
export async function keepOnly(token: string, wallet: string, keep: string | null) {
  for (const id of await ids(token, wallet)) if (id !== keep) await drive(token, `${FILES}/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/* ------------------------------------------------------------------ what this device remembers */

/** Which code this device put in Drive, by its public address. Only for the words on screen. */
const KEY = (wallet: string) => `klyro.driveHalf.${wallet}`
export const inDrive = (wallet: string) => localStorage.getItem(KEY(wallet))
export const rememberDrive = (wallet: string, owner: string | null) => (owner ? localStorage.setItem(KEY(wallet), owner) : localStorage.removeItem(KEY(wallet)))
