/**
 * @file The alert settings form's schema, mirroring express's
 * `updateFinanceSettingsSchema`. Amounts are typed as rupees and read as paise
 * by `rupeesToMinor`; the form holds text.
 */
import '@/lib/zod-jitless'
import { z } from 'zod'
import { rupeesToMinor } from '@/lib/finance-budgets'

/** The fewest days a statement may be late before it is overdue (mirrors express). */
export const OVERDUE_DAYS_MIN = 20

/** The most days a statement may be late before it is overdue (mirrors express). */
export const OVERDUE_DAYS_MAX = 120

/** Rupees typed in a box: a positive amount with at most two decimals. */
const rupeesField = z
  .string()
  .trim()
  .refine((text) => (rupeesToMinor(text) ?? 0) > 0, 'Enter an amount in rupees, more than zero.')

/** The three alert settings; a new-merchant amount above the large one is refused. */
export const alertSettingsFormSchema = z
  .object({
    largeTransaction: rupeesField,
    newMerchant: rupeesField,
    overdueDays: z
      .string()
      .trim()
      .refine(
        (text) =>
          /^\d+$/.test(text) &&
          Number(text) >= OVERDUE_DAYS_MIN &&
          Number(text) <= OVERDUE_DAYS_MAX,
        `Enter a whole number from ${OVERDUE_DAYS_MIN} to ${OVERDUE_DAYS_MAX}.`
      ),
  })
  .refine(
    (value) => {
      const large = rupeesToMinor(value.largeTransaction)
      const merchant = rupeesToMinor(value.newMerchant)
      return large === null || merchant === null || merchant <= large
    },
    { message: 'Must not be more than the large payment amount.', path: ['newMerchant'] }
  )
