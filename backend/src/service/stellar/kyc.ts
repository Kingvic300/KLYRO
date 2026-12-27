/**
 * NIN uniqueness. Linq checks the NIN when a wallet sets up naira payments; Klyro keeps only a
 * keyed hash and the last 4 so one NIN cannot verify many wallets, and so a person
 * verified once is recognised in every Klyro wallet and Connect app (linq_identities). There are no account tiers
 * or transfer limits beyond the account's own on-chain rules.
 */
import { createHmac } from 'node:crypto'
import type { Ctx } from '../../configuration/context'

export const hash = (ctx: Ctx, kind: string, n: string) => createHmac('sha256', ctx.cfg.KYC_HASH_SECRET).update(`${kind}:${n}`).digest('hex')
