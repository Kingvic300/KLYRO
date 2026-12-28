/**
 * Your coins, to play with: when the balance card has room to spare on a computer, one of each coin you hold drops into it, and
 * you can pick them up and toss them. Every coin is the same size, so it says nothing about how much you have.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { TokenLogo } from './TokenLogo'
import { haptic } from './Pro'

const SIZE = 60
const R = SIZE / 2
/** Less room than this and it stays away. */
const ROOM = 130
const MOST = 12
const GRAVITY = 2200
const BOUNCE = 0.5

interface Coin { x: number; y: number; vx: number; vy: number; spin: number }

export function CoinToss({ symbols }: { symbols: string[] }) {
  const box = useRef<HTMLDivElement>(null)
  const els = useRef<(HTMLSpanElement | null)[]>([])
  const wake = useRef(() => {})
  const held = useRef<{ i: number; dx: number; dy: number; x: number; y: number; at: number; far: number } | null>(null)
  const coins = useRef<Coin[]>([])
  const [open, setOpen] = useState(false)
  const [played, setPlayed] = useState(false)
  const key = [...new Set(symbols)].slice(0, MOST).join()
  const list = useMemo(() => (key ? key.split(',') : []), [key])

  // The space is whatever the column beside it leaves over, so it comes and goes with "Show more".
  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => {
      setOpen(el.clientHeight >= ROOM && el.clientWidth >= SIZE * 4)
      wake.current()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const el = box.current!
    if (!open || !list.length) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const draw = () => coins.current.forEach((c, i) => {
      const e = els.current[i]
      if (e) e.style.transform = `translate(${c.x - R}px, ${c.y - R}px) rotate(${c.spin}rad)`
    })
    const gap = Math.min(el.clientWidth / list.length, SIZE * 1.5)
    coins.current = list.map((_, i) => ({ x: Math.min(R + 8 + i * gap, el.clientWidth - R), y: still ? el.clientHeight - R : -R - i * 70, vx: still ? 0 : (i % 2 ? -1 : 1) * (40 + i * 12), vy: 0, spin: 0 }))
    let frame = 0
    let last = 0
    let calm = 0

    const step = (dt: number) => {
      const [w, h] = [el.clientWidth, el.clientHeight]
      const all = coins.current
      const grip = held.current?.i
      all.forEach((c, i) => {
        if (i === grip) return
        c.vy += GRAVITY * dt
        c.x += c.vx * dt
        c.y += c.vy * dt
        if (c.x < R || c.x > w - R) {
          c.x = c.x < R ? R : w - R
          c.vx *= -BOUNCE
        }
        if (c.y > h - R) {
          c.y = h - R
          c.vy = Math.abs(c.vy) < 90 ? 0 : -c.vy * BOUNCE
          c.vx *= 0.985
        }
        // A toss may leave the top by a little, never for good.
        if (c.y < -400) {
          c.y = -400
          c.vy = Math.max(0, c.vy)
        }
        c.spin += (c.vx * dt) / R
      })
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++) {
          const [a, b] = [all[i], all[j]]
          const [dx, dy] = [b.x - a.x || 0.01, b.y - a.y]
          const d = Math.hypot(dx, dy)
          if (d >= SIZE) continue
          const [nx, ny, over] = [dx / d, dy / d, SIZE - d]
          // The one in your hand does not give way.
          const share = i === grip ? 0 : j === grip ? 1 : 0.5
          a.x -= nx * over * share
          a.y -= ny * over * share
          b.x += nx * over * (1 - share)
          b.y += ny * over * (1 - share)
          const speed = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny
          if (speed <= 0) continue
          const push = speed * (speed < 90 ? 1 : 1 + BOUNCE)
          a.vx -= push * share * nx
          a.vy -= push * share * ny
          b.vx += push * (1 - share) * nx
          b.vy += push * (1 - share) * ny
        }
      for (const c of all) {
        c.x = Math.min(Math.max(c.x, R), w - R)
        c.y = Math.min(c.y, h - R)
      }
    }
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 1 / 30)
      last = now
      const from = coins.current.map((c) => [c.x, c.y])
      for (let k = 0; k < 3; k++) step(dt / 3)
      draw()
      // At rest it stops, and costs nothing until someone picks a coin up.
      const moved = coins.current.some((c, i) => Math.hypot(c.x - from[i][0], c.y - from[i][1]) > 0.15)
      calm = moved || held.current ? 0 : calm + 1
      frame = calm > 30 ? 0 : requestAnimationFrame(tick)
    }
    wake.current = () => {
      calm = 0
      if (frame) return
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
    draw()
    if (!still) wake.current()
    return () => {
      cancelAnimationFrame(frame)
      held.current = null
      wake.current = () => {}
    }
  }, [open, list])

  const at = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const grab = (i: number) => (e: PointerEvent<HTMLSpanElement>) => {
    const c = coins.current[i]
    if (!c) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const [x, y] = at(e)
    held.current = { i, dx: c.x - x, dy: c.y - y, x: e.clientX, y: e.clientY, at: performance.now(), far: 0 }
    c.vx = c.vy = 0
    haptic()
    wake.current()
  }
  const move = (e: PointerEvent) => {
    const g = held.current
    if (!g) return
    const c = coins.current[g.i]
    const [x, y] = at(e)
    const el = box.current!
    c.x = Math.min(Math.max(x + g.dx, R), el.clientWidth - R)
    c.y = Math.min(Math.max(y + g.dy, R), el.clientHeight - R)
    const now = performance.now()
    const dt = Math.max(now - g.at, 8) / 1000
    const cap = (v: number) => Math.min(Math.max(v, -1600), 1600)
    c.vx = cap(c.vx * 0.4 + ((e.clientX - g.x) / dt) * 0.6)
    c.vy = cap(c.vy * 0.4 + ((e.clientY - g.y) / dt) * 0.6)
    held.current = { ...g, x: e.clientX, y: e.clientY, at: now, far: g.far + Math.hypot(e.clientX - g.x, e.clientY - g.y) }
  }
  const drop = () => {
    const g = held.current
    if (!g) return
    held.current = null
    const c = coins.current[g.i]
    // A plain tap: it hops. Held still before letting go: it falls.
    if (g.far < 6) c.vy = -700
    else if (performance.now() - g.at > 90) c.vx = c.vy = 0
    setPlayed(true)
    wake.current()
  }

  return (
    <div ref={box} aria-hidden className="relative min-h-0 flex-1 overflow-hidden rounded-2xl max-lg:hidden">
      {open && list.length > 0 && (
        <>
          {!played && <p className="pointer-events-none absolute inset-x-0 top-5 text-center text-sm text-dim">Your coins. Pick one up and toss it.</p>}
          {list.map((s, i) => (
            <span
              key={s}
              ref={(e) => void (els.current[i] = e)}
              onPointerDown={grab(i)}
              onPointerMove={move}
              onPointerUp={drop}
              onPointerCancel={drop}
              className="absolute top-0 left-0 cursor-grab touch-none rounded-full bg-raise shadow-[var(--k-shadow-1)] select-none active:cursor-grabbing"
              style={{ width: SIZE, height: SIZE, transform: 'translate(0, -200px)' }}
            >
              <TokenLogo symbol={s} className="size-full" />
            </span>
          ))}
        </>
      )}
    </div>
  )
}
