/**
 * One reveal for every page. Whatever lands inside <main> (a card, or the first rows of a list) eases in once, including
 * content that arrives late from the network. Nothing is wired page by page: pages that already move on their own opt out
 * with data-no-motion. People who asked for reduced motion get none of it.
 */
import gsap from 'gsap'

const CARD = '.card'
const ROW = 'ul.divide-y > li, ol.divide-y > li'
const seen = new WeakSet<Element>()
const OFF = '[role="dialog"],[data-no-motion],.fixed,[aria-hidden="true"]'
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

let queue: { el: HTMLElement; kind: 'card' | 'row' }[] = []
let raf = 0

const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(
  (entries) => {
    const now = entries.filter((e) => e.isIntersecting)
    now.forEach((e, i) => {
      io!.unobserve(e.target)
      reveal(e.target as HTMLElement, (e.target as HTMLElement).dataset.gsKind === 'row', i)
    })
  },
  { rootMargin: '0px 0px -8% 0px' },
)

function reveal(el: HTMLElement, row: boolean, i: number) {
  gsap.to(el, {
    autoAlpha: 1,
    x: 0,
    y: 0,
    scale: 1,
    duration: row ? 0.55 : 0.85,
    delay: Math.min(i, 8) * (row ? 0.045 : 0.08),
    ease: 'expo.out',
    // The inline styles go away so dropdowns and sticky parts inside behave as they always did.
    clearProps: 'opacity,visibility,transform',
  })
}

function flush() {
  raf = 0
  const items = queue.filter((q) => q.el.isConnected)
  queue = []
  items.forEach(({ el, kind }) => {
    el.dataset.gsKind = kind
    io ? io.observe(el) : reveal(el, kind === 'row', 0)
  })
}

function take(el: Element) {
  if (!(el instanceof HTMLElement) || seen.has(el) || el.closest(OFF) || !el.closest('main')) return
  if (el.matches(CARD)) {
    seen.add(el)
    gsap.set(el, { autoAlpha: 0, y: 28, scale: 0.985 })
    queue.push({ el, kind: 'card' })
  } else if (el.matches(ROW) && el.parentElement && !seen.has(el.parentElement)) {
    // Only the first rows a list shows: rows that appear later (a poll, a refresh) simply appear.
    const list = el.parentElement
    seen.add(list)
    ;[...list.children].slice(0, 14).forEach((li) => {
      if (!(li instanceof HTMLElement)) return
      seen.add(li)
      gsap.set(li, { autoAlpha: 0, x: -18 })
      queue.push({ el: li, kind: 'row' })
    })
  }
  if (queue.length && !raf) raf = requestAnimationFrame(flush)
}

export function startPageMotion() {
  if (typeof document === 'undefined' || reduced()) return
  const scan = (n: Node) => {
    if (!(n instanceof HTMLElement)) return
    take(n)
    n.querySelectorAll(`${CARD}, ${ROW}`).forEach(take)
  }
  new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach(scan))).observe(document.body, { childList: true, subtree: true })
  scan(document.body)
}
