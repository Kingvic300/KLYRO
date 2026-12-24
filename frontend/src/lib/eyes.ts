/**
 * Makes every Klyro eye on the page blink ([data-blink]) and the logo's glance around ([data-look]). A looping CSS
 * animation would redraw the page on every frame, even while the eye is still, which made scrolling stutter. This runs only for the blink.
 */
const EVERY = 4200

export function startEyes() {
  if (typeof document === 'undefined') return
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  let glance = false
  setInterval(() => {
    if (still.matches || document.hidden) return
    for (const el of document.querySelectorAll('[data-blink]')) {
      const r = el.getBoundingClientRect()
      if (r.bottom < 0 || r.top > innerHeight || el.closest('[data-diving="true"]')) continue
      el.animate({ transform: ['scaleY(1)', 'scaleY(0.08)', 'scaleY(1)'] }, { duration: 260, easing: 'ease-in-out' })
    }
    glance = !glance
    if (!glance) return
    const look = (x: number) => document.querySelectorAll<SVGElement>('[data-look]').forEach((el) => (el.style.transform = `translateX(${x}px)`))
    setTimeout(look, 900, -2)
    setTimeout(look, 2000, 2)
    setTimeout(look, 3100, 0)
  }, EVERY)
}
