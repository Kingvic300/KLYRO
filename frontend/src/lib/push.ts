/**
 * Approval notifications (Web Push): this browser asks the server to ping it when another device
 * of the same wallet needs an approval, so the request shows up even with Klyro closed.
 */
import { fromB64url } from './bytes'
import { ensureSignedIn, myAddress, push as api, signedInHere } from './stellar'

const ON = (a: string) => `klyro.push.${a}`

export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** iPhone and iPad only deliver web notifications to Klyro added to the Home Screen. */
export const needsHomeScreen = () => /iP(hone|ad|od)/.test(navigator.userAgent) && !window.matchMedia('(display-mode: standalone)').matches

export const registration = () => navigator.serviceWorker.register('/sw.js')

export function pushOn() {
  const a = myAddress()
  return !!a && pushSupported() && Notification.permission === 'granted' && localStorage.getItem(ON(a)) === '1'
}

async function subscribe(address: string) {
  const { key } = await api.key()
  if (!key) throw new Error('Notifications are not set up on this Klyro server yet.')
  const reg = await registration()
  await navigator.serviceWorker.ready
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(key) as BufferSource }))
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } }
  await api.save(address, { endpoint: j.endpoint, keys: j.keys })
  localStorage.setItem(ON(address), '1')
}

/** Asks for permission (call from a tap) and turns notifications on for this wallet here. */
export async function enablePush() {
  const address = myAddress()
  if (!address) throw new Error('Your wallet is still being set up.')
  if (!pushSupported()) throw new Error('This browser cannot show notifications.')
  if (needsHomeScreen()) throw new Error('On iPhone, add Klyro to your Home Screen first (Share, then Add to Home Screen), and turn this on from there.')
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for Klyro in your browser settings.' : 'Notifications were not allowed.')
  await ensureSignedIn()
  await subscribe(address)
}

export async function disablePush() {
  const address = myAddress()
  if (!address) return
  localStorage.removeItem(ON(address))
  const reg = await navigator.serviceWorker.getRegistration('/sw.js')
  const sub = await reg?.pushManager.getSubscription()
  if (sub) {
    await api.remove(address, sub.endpoint).catch(() => {})
    await sub.unsubscribe().catch(() => {})
  }
}

/** On app start: a browser may rotate its push address, so send the current one again. Never prompts. */
export async function refreshPush() {
  const address = myAddress()
  if (!address || !pushOn() || !signedInHere()) return
  await subscribe(address).catch(() => {})
}
