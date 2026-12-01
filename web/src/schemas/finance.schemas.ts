/**
 * @file The household finance forms' schemas, mirroring express's
 * `finance.validators.ts`. The selects hold a string, so "none" and "joint"
 * are the sentinels `NONE_VALUE` and `JOINT_VALUE`; each parses to `null`.
 */
import '@/lib/zod-jitless'
import { z } from 'zod'
import {
  FINANCE_ACCOUNT_KINDS,
  FINANCE_INSTITUTIONS,
  FINANCE_NAME_MAX_LENGTH,
  FINANCE_NUMBER_MASK_LENGTH,
  FINANCE_PASSWORD_MAX_LENGTH,
  FINANCE_STATEMENT_NAMES_MAX,
  TRANSACTION_NOTE_MAX_LENGTH,
} from '@/constants/finance'
import { notAllowedMessage, safeText } from '@/schemas/safe-text.schemas'

/** The owner select's value for a joint account: no single owner. */
export const JOINT_VALUE = 'joint'
/** The pays-from select's value for no account. */
export const NONE_VALUE = 'none'

/**
 * A statement name as printed: trimmed, runs of whitespace collapsed,
 * uppercased. Mirrors express's `normalizeStatementName`.
 * @param value - The name as typed.
 * @returns The normalised name.
 */
export function normalizeStatementName(value: string): string {
  return value.trim().replaceAll(/\s+/g, ' ').toUpperCase()
}

/** A person's or account's name: trimmed, 1 to 100 characters, no hidden characters. */
function nameField(label: string) {
  return z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(FINANCE_NAME_MAX_LENGTH, `Must be at most ${FINANCE_NAME_MAX_LENGTH} characters.`)
    .refine(safeText(), notAllowedMessage(label))
}

/** An owner select's value as the API takes it: `joint` is no owner. */
const ownerField = z.string().transform((value) => (value === JOINT_VALUE ? null : value))
/** A pays-from select's value as the API takes it: `none` is no account. */
const paysFromField = z.string().transform((value) => (value === NONE_VALUE ? null : value))

/** The shape both account forms share. */
const accountShape = {
  name: nameField('Name'),
  ownerMemberId: ownerField,
  paysFromAccountId: paysFromField,
}

/** The create form; the API also takes `statementFormat`, which the form derives from the institution and kind. */
export const createFinanceAccountSchema = z.object({
  institution: z.enum(FINANCE_INSTITUTIONS),
  kind: z.enum(FINANCE_ACCOUNT_KINDS),
  numberMask: z
    .string()
    .trim()
    .regex(
      new RegExp(`^\\d{${FINANCE_NUMBER_MASK_LENGTH}}$`),
      `Enter only the last ${FINANCE_NUMBER_MASK_LENGTH} digits.`
    ),
  ...accountShape,
})

/** The edit form: what `PATCH /finance/accounts/:id` takes. The institution, kind and number identify the account, so they stay. */
export const updateFinanceAccountSchema = z.object({
  ...accountShape,
  statementRemindersEnabled: z.boolean(),
})

/**
 * The statement password. Not trimmed or filtered: a password is whatever the
 * bank issued. Removing one is a separate action that sends `null`.
 */
export const accountPasswordSchema = z.object({
  password: z
    .string()
    .min(1, 'Enter the password.')
    .max(FINANCE_PASSWORD_MAX_LENGTH, `Must be at most ${FINANCE_PASSWORD_MAX_LENGTH} characters.`),
})

/** The member form: a display name, and the names their statements print, one per line. */
export const updateFinanceMemberSchema = z.object({
  displayName: nameField('Name'),
  statementNames: z
    .string()
    .transform((text) => [
      ...new Set(
        text
          .split('\n')
          .map(normalizeStatementName)
          .filter((name) => name !== '')
      ),
    ])
    .pipe(
      z
        .array(
          z
            .string()
            .max(
              FINANCE_NAME_MAX_LENGTH,
              `Each name must be at most ${FINANCE_NAME_MAX_LENGTH} characters.`
            )
            .refine(safeText(), notAllowedMessage('Statement name'))
        )
        .max(FINANCE_STATEMENT_NAMES_MAX, `At most ${FINANCE_STATEMENT_NAMES_MAX} names.`)
    ),
})

/**
 * The transaction edit form. The selects hold strings (`NONE_VALUE` is no
 * category, or no person); the note is trimmed and may be empty (it clears the
 * note). The rule checkbox is not sent as such: a rule is `createRule` beside
 * the category, built by the form. `notTransfer` is offered only on a transfer.
 */
export const editFinanceTransactionSchema = z.object({
  categoryId: z.string(),
  memberId: z.string(),
  note: z
    .string()
    .trim()
    .max(TRANSACTION_NOTE_MAX_LENGTH, `Must be at most ${TRANSACTION_NOTE_MAX_LENGTH} characters.`)
    .refine(safeText({ multiline: true }), notAllowedMessage('Note', { multiline: true })),
  makeRule: z.boolean(),
  notTransfer: z.boolean(),
})

/** The route search of a page with a period: both days, or neither (this month). */
export const financePeriodSearchSchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
})

/** The route search of the Holdings page: a snapshot day and a person, each optional (the newest, everyone). */
export const holdingsSearchSchema = z.object({
  asOf: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  // The API takes only a uuid; anything else would make the page an error, so it means everyone.
  memberId: z.uuid().optional().catch(undefined),
})

/** The route search of the Budgets page: a month, `YYYY-MM` (the current month when absent). */
export const budgetsSearchSchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional()
    .catch(undefined),
})

/**
 * The route search of the Planning page: `everyday=0` leaves everyday spending
 * out of the chart; anything else, or nothing, keeps it in.
 */
export const planningSearchSchema = z.object({
  everyday: z
    .preprocess((value) => (value === undefined ? undefined : Number(value)), z.literal(0))
    .optional()
    .catch(undefined),
})
