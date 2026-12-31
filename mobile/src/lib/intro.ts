/** The timing of the opening animation, apart from the drawing so it can be tested. Times are in milliseconds. */
export interface Plan {
  /** When the camera starts to fly through the eye. A tap goes straight there. */
  zoomAt: number
  end: number
  /** When each coin sets off. */
  coins: number[]
}
export const COIN_FLIGHT = 1300
export const ZOOM = 520
export const NAIRA_AT = 2250

/** The first time: every coin goes in, naira comes out. After that only a blink, so opening Klyro is never slowed down. */
export function introPlan(full: boolean, coins = 10): Plan {
  const zoomAt = full ? 3350 : 330
  return { zoomAt, end: zoomAt + ZOOM, coins: full ? Array.from({ length: coins }, (_, i) => 150 + i * 82) : [] }
}
