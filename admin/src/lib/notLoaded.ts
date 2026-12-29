/**
 * A page's code that did not arrive: the connection dropped, or a deploy replaced the file under an open tab.
 * React remembers the failure, so only reloading the tab can fetch it again.
 */

// Chrome, Firefox and Safari each word it differently; the last is Vite's own, for styles.
const NOT_LOADED = /dynamically imported module|importing a module script failed|unable to preload css/i

export const notLoaded = (error: unknown) => NOT_LOADED.test(String(error))

/** Reloads once by itself. The time stamp stops a loop when the file really is missing. */
export function reloadWhenNotLoaded() {
  window.addEventListener('vite:preloadError', (e) => {
    if (!notLoaded((e as Event & { payload?: unknown }).payload) || !navigator.onLine) return
    if (Date.now() - Number(sessionStorage.getItem('klyro.admin.reloaded') ?? 0) < 60_000) return
    sessionStorage.setItem('klyro.admin.reloaded', String(Date.now()))
    location.reload()
  })
}
