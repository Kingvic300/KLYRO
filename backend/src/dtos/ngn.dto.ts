/** Request schemas for the older naira routes (/v1/ngn and /v1/offramp): customer, NIN, order and bank details. */
import { z } from 'zod'

export const customerSchema = z.object({ firstName: z.string().max(60), lastName: z.string().max(60), email: z.string().email().max(254), phone: z.string().max(20) })
export const ninSchema = z.object({ nin: z.string().max(11) })
export const orderSchema = z.object({ quoteId: z.string().uuid(), idempotencyKey: z.string().min(8).max(128), bankCode: z.string().max(10).optional(), accountNumber: z.string().regex(/^\d{10}$/).optional() })
export const bankSchema = z.object({ bankCode: z.string().max(10), accountNumber: z.string().regex(/^\d{10}$/) })
/** Optional amount for a quote; without it the answer is the indicative rate. */
export const amountUsdc = (v: unknown) => z.string().regex(/^\d{1,15}$/).optional().parse(typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined)

export type Kind = 'onramp' | 'offramp'
