/* Klyro service worker: approval and money-landed notifications only. It caches nothing and never touches requests. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let d = {}
  try {
    d = e.data ? e.data.json() : {}
  } catch {
    d = { body: e.data ? e.data.text() : '' }
  }
  e.waitUntil(
    self.registration.showNotification(d.title || 'Klyro', {
      body: d.body || 'Something needs your approval.',
      tag: d.tag || 'klyro',
      renotify: true,
      // An approval waits for an answer; news that money landed does not.
      requireInteraction: !String(d.tag || '').startsWith('landed-'),
      icon: '/logo/logo-icon-192.png',
      badge: '/logo/logo-icon-192.png',
      data: { url: d.url || '/app' },
    }),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL((e.notification.data && e.notification.data.url) || '/app', self.location.origin).href
  e.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const mine = open.find((c) => new URL(c.url).origin === self.location.origin)
      if (mine) {
        // Klyro is already open: show the request there instead of a second copy.
        mine.postMessage({ type: 'klyro:open', url })
        return mine.focus()
      }
      return self.clients.openWindow(url)
    })(),
  )
})
