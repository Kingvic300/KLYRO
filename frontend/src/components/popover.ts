import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react'

/**
 * Where a dropdown sits when it is portalled to <body>: fixed, under its anchor (or above it when there
 * is no room below), so a card's overflow-hidden never clips it. Follows scrolling and resizing.
 */
export function usePopover(anchor: RefObject<HTMLElement | null>, open: boolean, height: number, minWidth = 0): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', visibility: 'hidden' })
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = anchor.current?.getBoundingClientRect()
      if (!r) return
      const gap = 6
      const below = window.innerHeight - r.bottom - gap
      const up = below < Math.min(height, 240) && r.top > below
      const width = Math.max(r.width, minWidth)
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
      setStyle({
        position: 'fixed',
        zIndex: 80,
        left,
        width,
        ...(up ? { bottom: window.innerHeight - r.top + gap, maxHeight: r.top - gap - 8 } : { top: r.bottom + gap, maxHeight: below - 8 }),
        transformOrigin: up ? 'bottom' : 'top',
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => (window.removeEventListener('scroll', place, true), window.removeEventListener('resize', place))
  }, [open, anchor, height, minWidth])
  return style
}
