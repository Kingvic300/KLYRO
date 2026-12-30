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
/** How much speed is left after a hit: on a side or the floor, and between two coins. */
const BOUNCE = 0.55
const CLACK = 0.75
/** How well edges grip: this is what turns a slide into a roll and passes spin from coin to coin. */
const GRIP = 0.3
/** Hits slower than this don't bounce, so coins settle instead of trembling. */
const SOFT = 90
/** Pixels a second: the fastest a coin goes. Taken off the whole speed, so a hard throw keeps its direction. */
const FASTEST = 2400
/** Turns, in radians a second. */
const DIZZY = 45
/** A throw is the mouse's path over this long before letting go, not its last twitch. */
const THROW_MS = 80
/** An empty mouse knocks coins only when it is swung, never when it comes to pick one up. */
const SWING = 1100
/** Short steps, so a fast coin meets the ones in its way instead of jumping past them. */
const STEP = 1 / 240

/** `a` is how far it has turned, `w` how fast, clockwise. */
interface Coin { x: number; y: number; vx: number; vy: number; a: number; w: number }
/**
 * The coin in hand. It hangs from the very point it was picked up by (`lx`, `ly` from its middle, as if it had not turned) and
 * swings about it. `x`, `y` is the mouse, `px`, `py` where that point has got to, `vx`, `vy` how fast.
 */
interface Held { i: number; id: number; lx: number; ly: number; x: number; y: number; px: number; py: number; vx: number; vy: number; far: number; path: { x: number; y: number; t: number }[] }

const within = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
const turned = (x: number, y: number, a: number) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]
function slow(c: Coin) {
  const v = Math.hypot(c.vx, c.vy)
  if (v > FASTEST) {
    c.vx *= FASTEST / v
    c.vy *= FASTEST / v
  }
  c.w = within(c.w, -DIZZY, DIZZY)
}
/**
 * `a` meets `b`, or something that can't move (null), in the direction `nx`, `ny`. Solid discs of one weight: the bounce goes
 * along that line, and the grip across it, never more than the hit was hard. `fixed` is a coin in hand: it pushes, and is not pushed.
 */
function hit(a: Coin, b: Coin | null, nx: number, ny: number, bounce: number, fixed = false) {
  const [bx, by, bw] = b ? [b.vx, b.vy, b.w] : [0, 0, 0]
  const into = (a.vx - bx) * nx + (a.vy - by) * ny
  if (into <= 0) return
  const both = b && !fixed
  const push = ((into > SOFT ? 1 + bounce : 1) * into) / (both ? 2 : 1)
  const slip = (a.vx - bx) * -ny + (a.vy - by) * nx + (a.w + bw) * R
  const grip = within(-slip / (both ? 6 : 3), -GRIP * push, GRIP * push)
  a.vx += -push * nx - grip * ny
  a.vy += -push * ny + grip * nx
  a.w += (2 * grip) / R
  if (!both) return
  b.vx += push * nx + grip * ny
  b.vy += push * ny - grip * nx
  b.w += (2 * grip) / R
}

export function CoinToss({ symbols }: { symbols: string[] }) {
  const box = useRef<HTMLDivElement>(null)
  const els = useRef<(HTMLSpanElement | null)[]>([])
  const wake = useRef(() => {})
  const held = useRef<Held | null>(null)
  const mouse = useRef<{ x: number; y: number; t: number } | null>(null)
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
      if (e) e.style.transform = `translate(${c.x - R}px, ${c.y - R}px) rotate(${c.a}rad)`
    })
    const gap = Math.min(el.clientWidth / list.length, SIZE * 1.5)
    coins.current = list.map((_, i) => ({ x: Math.min(R + 8 + i * gap, el.clientWidth - R), y: still ? el.clientHeight - R : -R - i * 70, vx: still ? 0 : (i % 2 ? -1 : 1) * (40 + i * 12), vy: 0, a: 0, w: 0 }))
    let frame = 0
    let last = 0
    let calm = 0

    /** Moves the coin in hand to the mouse over what is left of the frame, swinging from where it is held. */
    const carry = (g: Held, c: Coin, dt: number, left: number, w: number, h: number) => {
      const [mx, my] = [(g.x - g.px) / left, (g.y - g.py) / left]
      g.px += mx
      g.py += my
      // Smoothed: mice report in little jumps, and the coin should not shiver.
      const [vx, vy] = [g.vx + (mx / dt - g.vx) * 0.12, g.vy + (my / dt - g.vy) * 0.12]
      const [jx, jy] = [vx - g.vx, vy - g.vy]
      g.vx = vx
      g.vy = vy
      let [rx, ry] = turned(-g.lx, -g.ly, c.a)
      const heavy = (R * R) / 2 + rx * rx + ry * ry
      c.w = within((c.w + (rx * (GRAVITY * dt - jy) + ry * jx) / heavy) * Math.exp(-3 * dt), -DIZZY, DIZZY)
      c.a += c.w * dt
      ;[rx, ry] = turned(-g.lx, -g.ly, c.a)
      const [x, y] = [within(g.px + rx, R, w - R), within(g.py + ry, R, h - R)]
      // The speed it really has: none while held still, so it doesn't knock what it only touches.
      c.vx = (x - c.x) / dt
      c.vy = (y - c.y) / dt
      c.x = x
      c.y = y
      slow(c)
    }
    /** `left`: how many steps this frame still has, this one included. */
    const step = (dt: number, left: number) => {
      const [w, h] = [el.clientWidth, el.clientHeight]
      const all = coins.current
      const grip = held.current?.i
      all.forEach((c, i) => {
        if (i === grip) return carry(held.current!, c, dt, left, w, h)
        c.vy += GRAVITY * dt
        const air = Math.exp(-0.15 * dt)
        c.vx *= air
        c.vy *= air
        c.w *= air
        slow(c)
        c.x += c.vx * dt
        c.y += c.vy * dt
        c.a += c.w * dt
        if (c.x < R) {
          c.x = R
          hit(c, null, -1, 0, BOUNCE)
        } else if (c.x > w - R) {
          c.x = w - R
          hit(c, null, 1, 0, BOUNCE)
        }
        if (c.y > h - R) {
          c.y = h - R
          hit(c, null, 0, 1, BOUNCE)
          // Rolling costs a little, or it would never stop.
          const v = Math.max(Math.abs(c.vx) - (70 + Math.abs(c.vx) * 0.5) * dt, 0)
          c.vx = Math.sign(c.vx) * v
          if (!v) c.w *= Math.exp(-12 * dt)
        }
        // A toss may leave the top by a little, never for good.
        if (c.y < -400) {
          c.y = -400
          c.vy = Math.max(0, c.vy)
        }
      })
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++) {
          // The one in your hand does not give way: it is always `b`.
          const [a, b, fixed] = i === grip ? [all[j], all[i], true] : [all[i], all[j], j === grip]
          const [dx, dy] = [b.x - a.x || 0.01, b.y - a.y]
          const d = Math.hypot(dx, dy)
          if (d >= SIZE) continue
          const [nx, ny, over] = [dx / d, dy / d, SIZE - d]
          const share = fixed ? 1 : 0.5
          a.x -= nx * over * share
          a.y -= ny * over * share
          b.x += nx * over * (1 - share)
          b.y += ny * over * (1 - share)
          hit(a, b, nx, ny, CLACK, fixed)
        }
      for (const c of all) {
        c.x = within(c.x, R, w - R)
        c.y = Math.min(c.y, h - R)
      }
    }
    const tick = (now: number) => {
      const dt = Math.min(Math.max(now - last, 1) / 1000, 1 / 20)
      last = now
      const from = coins.current.map((c) => [c.x, c.y, c.a])
      const n = Math.ceil(dt / STEP)
      for (let k = n; k > 0; k--) step(dt / n, k)
      draw()
      // At rest it stops, and costs nothing until someone picks a coin up.
      const moved = coins.current.some((c, i) => Math.hypot(c.x - from[i][0], c.y - from[i][1]) > 0.1 || Math.abs(c.a - from[i][2]) > 0.004)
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
    const [lx, ly] = turned(x - c.x, y - c.y, -c.a)
    held.current = { i, id: e.pointerId, lx, ly, x, y, px: x, py: y, vx: 0, vy: 0, far: 0, path: [{ x, y, t: e.timeStamp }] }
    c.vx = c.vy = 0
    haptic()
    wake.current()
  }
  /** The empty mouse, swung into a coin, knocks it: harder the straighter it hits, with spin when it clips the side. */
  const swing = (e: PointerEvent) => {
    const [x, y] = at(e)
    const was = mouse.current
    mouse.current = { x, y, t: e.timeStamp }
    if (!was || e.pointerType !== 'mouse' || e.buttons) return
    const [dx, dy] = [x - was.x, y - was.y]
    const far = Math.hypot(dx, dy)
    const speed = far / (Math.max(e.timeStamp - was.t, 4) / 1000)
    if (speed < SWING || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const [ux, uy] = [dx / far, dy / far]
    let struck = false
    for (const c of coins.current) {
      const [ox, oy] = [c.x - was.x, c.y - was.y]
      if (Math.hypot(ox, oy) < R) continue
      // Where the mouse's path first meets the coin's edge.
      const along = ox * ux + oy * uy
      const side = ox * uy - oy * ux
      if (along < 0 || Math.abs(side) >= R) continue
      const back = Math.sqrt(R * R - side * side)
      if (along - back > far) continue
      const [nx, ny] = [(ox - ux * (along - back)) / R, (oy - uy * (along - back)) / R]
      const push = Math.min(speed, FASTEST) * 0.55 * (back / R)
      c.vx += nx * push
      c.vy += ny * push
      c.w += ((side / R) * push) / R
      slow(c)
      struck = true
    }
    if (struck) wake.current()
  }
  const move = (e: PointerEvent) => {
    const g = held.current
    if (!g) return swing(e)
    if (g.id !== e.pointerId) return
    const [x, y] = at(e)
    const was = g.path[g.path.length - 1]
    g.x = x
    g.y = y
    g.far += Math.hypot(x - was.x, y - was.y)
    const recent = g.path.filter((p) => e.timeStamp - p.t <= THROW_MS)
    // Always the point before this one, however long ago, or a slow computer would leave nothing to measure from.
    g.path = [...(recent.length ? recent : [was]), { x, y, t: e.timeStamp }]
    wake.current()
  }
  const drop = (e: PointerEvent) => {
    const g = held.current
    if (!g || g.id !== e.pointerId) return
    held.current = null
    mouse.current = null
    const c = coins.current[g.i]
    const el = box.current!
    const recent = g.path.filter((p) => e.timeStamp - p.t <= THROW_MS)
    // A slow computer may report only one point in that time: the one before it still says where the hand was going.
    const path = recent.length === 1 ? g.path.slice(-2) : recent
    const [first, end] = [path[0], path[path.length - 1]]
    // A plain tap: it hops, turning a little towards the side it was tapped on.
    if (g.far < 6) [c.vx, c.vy, c.w] = [-g.lx * 4, -700, -g.lx / 5]
    else {
      // It leaves as fast as the hand was going, plus its own swing. Held still first, it only falls.
      const secs = path.length < 2 ? 1 : Math.max(end.t - first.t, 8) / 1000
      const [rx, ry] = turned(-g.lx, -g.ly, c.a)
      c.x = within(g.x + rx, R, el.clientWidth - R)
      c.y = within(g.y + ry, R, el.clientHeight - R)
      c.vx = path.length < 2 ? 0 : (end.x - first.x) / secs - c.w * ry
      c.vy = path.length < 2 ? 0 : (end.y - first.y) / secs + c.w * rx
      // Pressed against a side or the floor, it has no speed that way. The top is open.
      if ((c.x <= R && c.vx < 0) || (c.x >= el.clientWidth - R && c.vx > 0)) c.vx = 0
      if (c.y >= el.clientHeight - R && c.vy > 0) c.vy = 0
      slow(c)
    }
    setPlayed(true)
    wake.current()
  }

  return (
    <div ref={box} aria-hidden onPointerMove={move} onPointerLeave={() => (mouse.current = null)} className="relative min-h-0 flex-1 overflow-hidden rounded-2xl max-lg:hidden">
      {open && list.length > 0 && (
        <>
          {!played && <p className="pointer-events-none absolute inset-x-0 top-5 text-center text-sm text-dim">Your coins. Pick one up and toss it.</p>}
          {list.map((s, i) => (
            <span
              key={s}
              ref={(e) => void (els.current[i] = e)}
              onPointerDown={grab(i)}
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
