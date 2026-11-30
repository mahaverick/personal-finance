/**
 * @file The budget and spend target forms' schemas, mirroring express's
 * `finance.validators.ts`. Amounts are typed as rupees and read as paise by
 * `rupeesToMinor`; the form holds text.
 */
import '@/lib/zod-jitless'
import { z } from 'zod'
import { rupeesToMinor } from '@/lib/finance-budgets'

/** The longest spend target name (mirrors express). */
export const SPEND_TARGET_NAME_MAX_LENGTH = 80

/** The warning percentage a new budget starts with (mirrors express). */
export const BUDGET_DEFAULT_WARN_PCT = 80

/** The person select's value for a budget on everyone's spending. */
export const EVERYONE_VALUE = 'everyone'

/** Rupees typed in a box: a positive amount with at most two decimals. */
const rupeesField = z
  .string()
  .trim()
  .refine((text) => (rupeesToMinor(text) ?? 0) > 0, 'Enter an amount in rupees, more than zero.')

/** A day typed in a date input. */
const dayField = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label} is required.`)

/** The budget form: what a new budget takes, and the amount and warning an edit takes. */
export const budgetFormSchema = z.object({
  categoryId: z.string().min(1, 'Choose a category.'),
  memberId: z.string(),
  amount: rupeesField,
  warnPct: z
    .string()
    .trim()
    .regex(/^\d+$/, 'Enter a whole number from 1 to 99.')
    .refine(
      (text) => Number(text) >= 1 && Number(text) <= 99,
      'Enter a whole number from 1 to 99.'
    ),
})

/** The spend target form. */
export const spendTargetFormSchema = z
  .object({
    accountId: z.string().min(1, 'Choose an account.'),
    name: z
      .string()
      .trim()
      .min(1, 'Name is required.')
      .max(
        SPEND_TARGET_NAME_MAX_LENGTH,
        `Must be at most ${SPEND_TARGET_NAME_MAX_LENGTH} characters.`
      ),
    amount: rupeesField,
    startsOn: dayField('Start'),
    endsOn: dayField('End'),
    excludedCategoryIds: z.array(z.string()),
  })
  .refine((value) => value.endsOn > value.startsOn, {
    message: 'The end must be after the start.',
    path: ['endsOn'],
  })
