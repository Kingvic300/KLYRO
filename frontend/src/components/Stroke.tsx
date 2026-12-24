/**
 * The orange stroke behind a name on public pages. Only the name being read is crossed: as the page scrolls, the stroke
 * leaves one name and crosses the next. Every stroke shares one scroll listener, and CSS draws it (.stroke in index.css).
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { cx } from './ui'

const names = new Set<HTMLElement>()
let crossed: HTMLElement | null = null
let frame = 0

function pick() {
  frame = 0
  const vh = innerHeight
  const left = document.documentElement.scrollHeight - vh - scrollY
  // Where people read: the middle of the screen, sliding to the bottom at the end of the page so the last names get a turn.
  const line = Math.max(vh * 0.5, vh * 0.9 - left)
  let next: HTMLElement | null = null
  let best = vh * 0.2
  for (const el of names) {
    const r = el.getBoundingClientRect()
    const d = Math.abs(r.top + r.height / 2 - line)
    if (d < best) [best, next] = [d, el]
  }
  if (next === crossed) return
  crossed?.removeAttribute('data-crossed')
  next?.setAttribute('data-crossed', '')
  crossed = next
}
const queue = () => void (frame ||= requestAnimationFrame(pick))

/** `wrap` is for names that can run over several lines: the stroke then follows the text from line to line. */
export function Stroke({ children, wrap, className }: { children: ReactNode; wrap?: boolean; className?: string }) {
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = root.current!
    if (!names.size) {
      addEventListener('scroll', queue, { passive: true })
      addEventListener('resize', queue)
    }
    names.add(el)
    queue()
    return () => {
      names.delete(el)
      if (crossed === el) crossed = null
      if (names.size) return
      removeEventListener('scroll', queue)
      removeEventListener('resize', queue)
    }
  }, [])
  return wrap ? (
    <span ref={root} className={cx('stroke-text', className)}>{children}</span>
  ) : (
    <span ref={root} className={cx('stroke relative inline-block w-fit', className)}>
      <span className="relative">{children}</span>
    </span>
  )
}
