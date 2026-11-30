/**
 * @file The expected item form's schema, mirroring express's
 * `createExpectedItemSchema`. The form holds text; `expectedItemBody` in
 * `@/lib/finance-forecast` reads it as the API's body.
 */
import '@/lib/zod-jitless'
import { z } from 'zod'
import { rupeesToMinor } from '@/lib/finance-budgets'

/** The longest expected item name (mirrors express). */
export const EXPECTED_ITEM_NAME_MAX_LENGTH = 80

/** The ways an item repeats. */
export const SCHEDULE_KINDS = ['monthly', 'every_n_months', 'yearly', 'once'] as const

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** A whole number in a range, typed in a box. */
function wholeNumber(text: string, min: number, max: number): boolean {
  if (!/^\d{1,2}$/.test(text.trim())) return false
  const value = Number(text)
  return value >= min && value <= max
}

/** The expected item form. */
export const expectedItemFormSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Name is required.')
      .max(
        EXPECTED_ITEM_NAME_MAX_LENGTH,
        `Must be at most ${EXPECTED_ITEM_NAME_MAX_LENGTH} characters.`
      ),
    accountId: z.string().min(1, 'Choose an account.'),
    direction: z.enum(['outflow', 'inflow']),
    amount: z
      .string()
      .trim()
      .refine(
        (text) => (rupeesToMinor(text) ?? 0) > 0,
        'Enter an amount in rupees, more than zero.'
      ),
    kind: z.enum(SCHEDULE_KINDS),
    day: z.string(),
    n: z.string(),
    month: z.string(),
    on: z.string(),
    startsOn: z.string(),
    endsOn: z.string(),
  })
  .superRefine((value, context) => {
    /** Adds an error under one field. */
    const fail = (path: string, message: string) =>
      context.addIssue({ code: 'custom', path: [path], message })
    if (value.kind === 'once') {
      if (!DAY_PATTERN.test(value.on)) fail('on', 'Choose the day.')
      return
    }
    if (!wholeNumber(value.day, 1, 31)) fail('day', 'Enter a day from 1 to 31.')
    if (value.kind === 'every_n_months' && !wholeNumber(value.n, 2, 12)) {
      fail('n', 'Enter a number from 2 to 12.')
    }
    if (value.kind === 'yearly' && !wholeNumber(value.month, 1, 12))
      fail('month', 'Choose a month.')
    if (!DAY_PATTERN.test(value.startsOn)) fail('startsOn', 'Start is required.')
    else if (value.endsOn !== '' && value.endsOn < value.startsOn) {
      fail('endsOn', 'The end cannot be before the start.')
    }
  })

/** What the expected item form holds. */
export type ExpectedItemFormValues = z.infer<typeof expectedItemFormSchema>
