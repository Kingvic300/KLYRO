/**
 * "Add Klyro to your home screen". Chrome and Edge offer an install prompt event, caught here as
 * early as possible; iPhone Safari has none, so it gets the Share-menu steps instead.
 */
interface InstallEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallEvent | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export function listenForInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as InstallEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    localStorage.setItem(DISMISSED, '1')
    emit()
  })
}

export const DISMISSED = 'klyro.install.dismissed'
export const PAID_ONCE = 'klyro.paidOnce'
export const installed = () => matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent)
export const canPrompt = () => !!deferred
export const onInstallChange = (f: () => void) => (subs.add(f), () => void subs.delete(f))

export async function promptInstall() {
  if (!deferred) return false
  await deferred.prompt()
  const { outcome } = await deferred.userChoice
  deferred = null
  emit()
  return outcome === 'accepted'
}
