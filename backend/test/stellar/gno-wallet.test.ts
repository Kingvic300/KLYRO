/** One Gno address for each wallet, the same on every device, and never replaced. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeCtx, testCtx } from '../helpers'
import type { Ctx } from '../../src/configuration/context'
import { GnoWalletService } from '../../src/service/gno-wallet.service'

const MINE = 'g1hk93xdyud39t7st2j2rg4a8usgusn0927n68z8'
const OTHER = 'g16h3lzcea2tcvfvd3d409cvr50ntvn9tk4jrv0r'

describe('the Gno address of a wallet', () => {
  let ctx: Ctx, svc: GnoWalletService
  const me = Keypair.random().publicKey()
  beforeAll(async () => {
    ctx = await testCtx()
    svc = new GnoWalletService(ctx)
    await ctx.db.query(`insert into stellar_accounts (address, network, public_key, credential_id) values ($1, 'testnet', $2, 'gno-w')`, [me, Buffer.concat([Buffer.from([4]), Keypair.random().rawPublicKey(), Keypair.random().rawPublicKey()])])
  })
  afterAll(async () => {
    if (!ctx) return
    await ctx.db.query('delete from stellar_accounts where address = $1', [me])
    await closeCtx(ctx)
  })
  it('is empty, then set once, and a different one is refused', async () => {
    expect(await svc.get(me)).toEqual({ address: null })
    await expect(svc.register(me, 'g1nope')).rejects.toMatchObject({ status: 400 })
    expect(await svc.register(me, MINE)).toEqual({ address: MINE })
    expect(await svc.register(me, MINE)).toEqual({ address: MINE })
    await expect(svc.register(me, OTHER)).rejects.toMatchObject({ code: 'gno_address_set' })
    expect(await svc.get(me)).toEqual({ address: MINE })
  })
  it('is refused for a wallet Klyro does not know', async () => {
    await expect(svc.register(Keypair.random().publicKey(), OTHER)).rejects.toMatchObject({ status: 404 })
  })
})
