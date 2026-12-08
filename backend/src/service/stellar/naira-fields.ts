/** Request fields for a naira profile (Paycrest's KYC for buying with naira). */
import { z } from 'zod'
import { bankFields } from './cashout'

export const profileFields = z
  .object({
    birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD.'),
    idType: z.enum(['BVN', 'NIN']),
    idNumber: z.string().regex(/^\d{11}$/, 'A BVN or NIN is 11 digits.'),
    // The full name as it appears on that BVN or NIN; checked against the bank's name for the account.
    idName: z.string().trim().min(3, 'Enter your full name as it is on your BVN or NIN.').max(120).regex(/^[\p{L}\s'.-]+$/u, 'Use letters only for your name.'),
    ...bankFields,
    email: z.string().trim().email().max(120).optional(),
    // 0801 234 5678, +234 801 234 5678 and 2348012345678 all become 08012345678.
    phone: z
      .string()
      .transform((v) => {
        const d = v.replace(/\D/g, '')
        return d.startsWith('234') && d.length === 13 ? `0${d.slice(3)}` : d
      })
      .pipe(z.string().regex(/^0[789][01]\d{8}$/, 'Use a Nigerian mobile number, e.g. 08012345678.'))
      .optional(),
  })
  .transform(({ bankCode, accountNumber, ...rest }) => ({ ...rest, bankCode, accountNumber }))
