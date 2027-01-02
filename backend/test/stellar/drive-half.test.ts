/** The half kept in Google Drive (frontend/src/lib/driveHalf.ts): only a half, tied to its wallet, and shut by its password. */
import { describe, expect, it } from 'vitest'
import { packHalf, parseHalf, unpackHalf } from '../../../frontend/src/lib/driveHalf'
import { newCode, readCode, splitCode } from '../../../frontend/src/lib/recoveryKey'

const code = newCode()
const { mine } = splitCode(readCode(code)!)
const trip = (x: unknown) => JSON.parse(JSON.stringify(x))

describe('the half in Google Drive', () => {
  it('never takes a whole code', async () => {
    await expect(packHalf('C1', code)).rejects.toThrow('Only your half')
  })
  it('comes back as it was', async () => {
    expect(await unpackHalf(parseHalf(trip(await packHalf('C1', mine)), 'C1')!)).toBe(mine)
  })
  it('with a password, shows nothing and opens only with it, for its own wallet', async () => {
    const f = trip(await packHalf('C1', mine, 'correct horse'))
    expect(JSON.stringify(f)).not.toContain(mine)
    expect(f.half).toBeUndefined()
    expect(await unpackHalf(f, 'correct horse')).toBe(mine)
    await expect(unpackHalf(f, 'wrong horse')).rejects.toThrow('password')
    await expect(unpackHalf(f)).rejects.toThrow('password')
    await expect(unpackHalf({ ...f, wallet: 'C2' }, 'correct horse')).rejects.toThrow('password')
  })
  it('ignores what is not its own, and says when it is damaged', async () => {
    const f = await packHalf('C1', mine)
    for (const x of [null, 'text', {}, { ...f, v: 2 }, { ...f, wallet: 'C2' }, { ...f, half: undefined }, { ...f, half: undefined, locked: {} }]) expect(parseHalf(trip(x), 'C1')).toBeNull()
    await expect(unpackHalf({ ...f, half: mine.slice(1) })).rejects.toThrow('damaged')
  })
})
