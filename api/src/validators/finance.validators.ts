/**
 * @file The bodies of the household finance routes. Every schema is strict,
 * so a client cannot set a column it was never offered. Whether an account
 * named as owner or as the one paying a card belongs to the household is a
 * database fact the service checks.
 */
import { z } from 'zod'
import {
  BUDGET_DEFAULT_WARN_PCT,
  FINANCE_ACCOUNT_KINDS,
  FINANCE_INSTITUTIONS,
  FINANCE_NAME_MAX_LENGTH,
  FINANCE_NUMBER_MASK_LENGTH,
  FINANCE_PASSWORD_MAX_LENGTH,
  FINANCE_STATEMENT_FORMATS,
  FINANCE_STATEMENT_NAME_MAX_LENGTH,
  FINANCE_STATEMENT_NAMES_MAX,
  FINANCE_STATEMENT_STATUSES,
  FINANCE_TRANSACTION_FLAGS,
  RULE_PATTERN_INVALID_MESSAGE,
  EXPECTED_ITEM_DIRECTIONS,
  EXPECTED_ITEM_MERCHANT_MAX_LENGTH,
  EXPECTED_ITEM_NAME_MAX_LENGTH,
  EXPECTED_ITEM_ONCE_OUTSIDE_MESSAGE,
  EXPECTED_ITEM_PERIOD_INVALID_MESSAGE,
  EXPECTED_ITEM_STATUSES,
  FORECAST_DAYS,
  SPEND_TARGET_EXCLUDED_MAX,
  SPEND_TARGET_NAME_MAX_LENGTH,
  SPEND_TARGET_PERIOD_INVALID_MESSAGE,
  RULE_NEEDS_CATEGORY_MESSAGE,
  RULE_TYPE_NOT_ALLOWED_MESSAGE,
  TRANSACTION_EDIT_EMPTY_MESSAGE,
  TRANSACTION_NOTE_MAX_LENGTH,
  USER_CATEGORY_KINDS,
  STATEMENT_FORMAT_ACCOUNTS,
  STATEMENT_FORMAT_MISMATCH_MESSAGE,
  type FinanceAccountKind,
  type FinanceInstitution,
  type FinanceStatementFormat,
  STATEMENT_OVERDUE_DAYS_MAX,
  STATEMENT_OVERDUE_DAYS_MIN,
} from '@/constants/finance.constants'
import { booleanFilter, listFilter, listParamsSchema } from '@/validators/list.validators'
import { safeText, unsafeTextMessage } from '@/validators/safe-text.validators'

/**
 * A statement name as printed: trimmed, runs of whitespace collapsed, uppercased.
 * @param value - The name as typed or read from a statement.
 * @returns The normalised name.
 */
export function normalizeStatementName(value: string): string {
  return value.trim().replaceAll(/\s+/g, ' ').toUpperCase()
}

/**
 * A person's or account's name: trimmed, non-empty, bounded and free of control characters.
 * @param label - The field's name in its unsafe-text message.
 * @param maxLength - The longest name, in characters.
 * @returns The field schema.
 */
function nameField(label: string, maxLength: number = FINANCE_NAME_MAX_LENGTH) {
  return z
    .string()
    .trim()
    .min(1, 'Must not be empty.')
    .max(maxLength, `Must be at most ${maxLength} characters.`)
    .refine(safeText(), unsafeTextMessage(label))
}

const statementName = z
  .string()
  .transform(normalizeStatementName)
  .pipe(
    z
      .string()
      .min(1, 'Must not be empty.')
      .max(
        FINANCE_STATEMENT_NAME_MAX_LENGTH,
        `Must be at most ${FINANCE_STATEMENT_NAME_MAX_LENGTH} characters.`
      )
      .refine(safeText(), unsafeTextMessage('Statement name'))
  )

/**
 * `PATCH /finance/members/:id`: the person's display name and the names their
 * statements print, uppercased and de-duplicated.
 */
export const updateFinanceMemberSchema = z.strictObject({
  displayName: nameField('Name').optional(),
  statementNames: z
    .array(statementName)
    .max(FINANCE_STATEMENT_NAMES_MAX, `At most ${FINANCE_STATEMENT_NAMES_MAX} names.`)
    .transform((names) => [...new Set(names)])
    .optional(),
})

/**
 * The validated member update.
 */
export type UpdateFinanceMemberInput = z.infer<typeof updateFinanceMemberSchema>

const numberMask = z
  .string()
  .regex(
    new RegExp(`^\\d{${FINANCE_NUMBER_MASK_LENGTH}}$`),
    `Enter only the last ${FINANCE_NUMBER_MASK_LENGTH} digits.`
  )

const id = z.uuid('Must be an ID.')

/**
 * Whether a statement format fits an institution and kind.
 * @param format - The statement format, or null for none.
 * @param institution - The account's institution.
 * @param kind - The account's kind.
 * @returns True when there is no format or it belongs to this institution and kind.
 */
export function isFormatForAccount(
  format: FinanceStatementFormat | null | undefined,
  institution: FinanceInstitution,
  kind: FinanceAccountKind
): boolean {
  if (format === null || format === undefined) return true
  const expected = STATEMENT_FORMAT_ACCOUNTS[format]
  return expected.institution === institution && expected.kind === kind
}

/**
 * `POST /finance/accounts`.
 */
export const createFinanceAccountSchema = z
  .strictObject({
    institution: z.enum(FINANCE_INSTITUTIONS),
    kind: z.enum(FINANCE_ACCOUNT_KINDS),
    statementFormat: z.enum(FINANCE_STATEMENT_FORMATS).nullable().optional(),
    name: nameField('Name'),
    numberMask,
    ownerMemberId: id.nullable().optional(),
    paysFromAccountId: id.nullable().optional(),
  })
  .refine((body) => isFormatForAccount(body.statementFormat, body.institution, body.kind), {
    path: ['statementFormat'],
    message: STATEMENT_FORMAT_MISMATCH_MESSAGE,
  })

/**
 * The validated account create.
 */
export type CreateFinanceAccountInput = z.infer<typeof createFinanceAccountSchema>

/**
 * `PATCH /finance/accounts/:id`: the fields an account can change. Its
 * institution, kind and number identify it, so they stay.
 */
export const updateFinanceAccountSchema = z.strictObject({
  statementFormat: z.enum(FINANCE_STATEMENT_FORMATS).nullable().optional(),
  name: nameField('Name').optional(),
  ownerMemberId: id.nullable().optional(),
  paysFromAccountId: id.nullable().optional(),
  statementRemindersEnabled: z.boolean().optional(),
})

/**
 * The validated account update.
 */
export type UpdateFinanceAccountInput = z.infer<typeof updateFinanceAccountSchema>

/**
 * `PUT /finance/accounts/:id/password`: the PDF password to save, or null to remove it.
 * Not trimmed or filtered: a password is whatever the bank issued.
 */
export const accountPasswordSchema = z.strictObject({
  password: z
    .string()
    .min(1, 'Must not be empty.')
    .max(FINANCE_PASSWORD_MAX_LENGTH, `Must be at most ${FINANCE_PASSWORD_MAX_LENGTH} characters.`)
    .nullable(),
})

/**
 * `GET /finance/statements` query: the shared list params, newest upload
 * first by default, `accountId` for one account's statements and `status` for
 * a comma list of statuses. `search` reads the status detail.
 */
export const statementListSchema = listParamsSchema({
  sorts: ['-created', 'created'],
  defaultSort: '-created',
  filters: {
    accountId: z.uuid('accountId must be an account ID.').optional(),
    status: listFilter('status', FINANCE_STATEMENT_STATUSES).optional(),
  },
})

/**
 * A parsed statement list query.
 */
export type StatementListQuery = z.output<typeof statementListSchema>

/**
 * The longest rule text read at all; `checkedPattern` holds the real limit.
 */
const PATTERN_INPUT_MAX_LENGTH = 500

/**
 * A trimmed search text of 1 to 100 characters, free of a null character.
 */
const searchText = z
  .string()
  .trim()
  .min(1, 'q must not be empty.')
  .max(100, 'q must be at most 100 characters.')
  .refine((value) => !value.includes('\0'), 'q must not contain a null character (U+0000).')

/**
 * `GET /finance/transactions` query: newest posting date first by default.
 * `from` and `to` bound the posting date (inclusive), `accountId`, `memberId`
 * and `categoryId` pick one, `uncategorised` keeps rows with no category (or
 * only those with one), `flag` is a comma list read as any-of, and `q` (or
 * `search`) reads the description without regard to case.
 */
export const transactionListSchema = listParamsSchema({
  sorts: ['-posted', 'posted'],
  defaultSort: '-posted',
  filters: {
    from: z.iso.date('from must be a date as YYYY-MM-DD.').optional(),
    to: z.iso.date('to must be a date as YYYY-MM-DD.').optional(),
    accountId: z.uuid('accountId must be an account ID.').optional(),
    memberId: z.uuid('memberId must be a person ID.').optional(),
    categoryId: z.uuid('categoryId must be a category ID.').optional(),
    uncategorised: booleanFilter.optional(),
    flag: listFilter('flag', FINANCE_TRANSACTION_FLAGS).optional(),
    q: searchText.optional(),
  },
  refine: (filters, context) => {
    if (filters.from !== undefined && filters.to !== undefined && filters.from > filters.to) {
      context.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from.' })
    }
    if (filters.uncategorised === true && filters.categoryId !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['categoryId'],
        message: 'categoryId cannot be combined with uncategorised=true.',
      })
    }
  },
}).transform((query) => ({
  ...query,
  // `q` is the search box of the page; it reads like the shared `search`.
  params: { ...query.params, search: query.filters.q ?? query.params.search },
}))

/**
 * A parsed transaction list query.
 */
export type TransactionListQuery = z.output<typeof transactionListSchema>

/**
 * `PATCH /finance/transactions/:id`: a category (alone or with a rule saved
 * from the merchant text), a person (null for none), a note (null or empty
 * to clear it), or `notTransfer: true` to say the line is not a transfer.
 */
export const updateFinanceTransactionSchema = z
  .strictObject({
    categoryId: id.optional(),
    memberId: id.nullable().optional(),
    note: z
      .string()
      .trim()
      .max(
        TRANSACTION_NOTE_MAX_LENGTH,
        `Must be at most ${TRANSACTION_NOTE_MAX_LENGTH} characters.`
      )
      .refine(safeText({ multiline: true }), unsafeTextMessage('Note', { multiline: true }))
      .transform((note) => (note === '' ? null : note))
      .nullable()
      .optional(),
    createRule: z
      .strictObject({
        pattern: z.string().max(PATTERN_INPUT_MAX_LENGTH, RULE_PATTERN_INVALID_MESSAGE),
      })
      .optional(),
    notTransfer: z.literal(true).optional(),
  })
  .superRefine((body, context) => {
    if (Object.values(body).every((value) => value === undefined)) {
      context.addIssue({ code: 'custom', message: TRANSACTION_EDIT_EMPTY_MESSAGE })
    }
    if (body.createRule !== undefined && body.categoryId === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['categoryId'],
        message: RULE_NEEDS_CATEGORY_MESSAGE,
      })
    }
  })

/**
 * The validated transaction edit.
 */
export type UpdateFinanceTransactionInput = z.infer<typeof updateFinanceTransactionSchema>

/**
 * `POST /finance/categories`: a name, a spend or income kind and an optional parent.
 */
export const createFinanceCategorySchema = z.strictObject({
  name: nameField('Name'),
  kind: z.enum(USER_CATEGORY_KINDS),
  parentId: id.nullable().optional(),
})

/**
 * The validated category create.
 */
export type CreateFinanceCategoryInput = z.infer<typeof createFinanceCategorySchema>

/**
 * `POST /finance/rules`: text the merchant name contains and the category it files under. Only a `contains` rule is accepted from a person.
 */
export const createFinanceRuleSchema = z.strictObject({
  pattern: z.string().max(PATTERN_INPUT_MAX_LENGTH, RULE_PATTERN_INVALID_MESSAGE),
  patternType: z.literal('contains', RULE_TYPE_NOT_ALLOWED_MESSAGE).optional(),
  categoryId: id,
})

/**
 * The validated rule create.
 */
export type CreateFinanceRuleInput = z.infer<typeof createFinanceRuleSchema>

/**
 * `GET /finance/summary` query: the posting days to sum, both inclusive and
 * both required. The web app offers this month, last month and the Indian
 * financial year (1 April to 31 March) as presets.
 */
export const financeSummarySchema = z
  .strictObject({
    from: z.iso.date('from must be a date as YYYY-MM-DD.'),
    to: z.iso.date('to must be a date as YYYY-MM-DD.'),
  })
  .superRefine((query, context) => {
    if (query.from > query.to) {
      context.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from.' })
    }
  })

/**
 * The validated summary query.
 */
export type FinanceSummaryQuery = z.infer<typeof financeSummarySchema>

/**
 * `GET /finance/holdings` query: `asOf` reads the latest snapshot on or before
 * that day, `memberId` keeps only one person's accounts.
 */
export const holdingsQuerySchema = z.strictObject({
  asOf: z.iso.date('asOf must be a date as YYYY-MM-DD.').optional(),
  memberId: z.uuid('memberId must be a person ID.').optional(),
})

/**
 * A parsed holdings query.
 */
export type HoldingsQuery = z.output<typeof holdingsQuerySchema>

/**
 * `GET /finance/budgets` query: the calendar month, `YYYY-MM`; the current
 * month when absent.
 */
export const budgetsQuerySchema = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month must be a month as YYYY-MM.')
    .optional(),
})

/**
 * `GET /finance/budgets/average` query: the category, the person (the
 * household when absent) and the month a budget would start in (the current
 * month when absent).
 */
export const budgetAverageQuerySchema = z.strictObject({
  categoryId: z.uuid('categoryId must be a category ID.'),
  memberId: z.uuid('memberId must be a person ID.').optional(),
  month: budgetsQuerySchema.shape.month,
})

/**
 * A parsed budget average query.
 */
export type BudgetAverageQuery = z.output<typeof budgetAverageQuerySchema>

/**
 * A budget's monthly amount in paise.
 */
const budgetAmount = z
  .number('amountMinor must be a number of paise.')
  .int('amountMinor must be a whole number of paise.')
  .positive('amountMinor must be more than zero.')
  .max(Number.MAX_SAFE_INTEGER, 'amountMinor is too large.')

/**
 * A budget's warning percentage, 1 to 99.
 */
const budgetWarnPct = z
  .number('warnPct must be a number.')
  .int('warnPct must be a whole number.')
  .min(1, 'warnPct must be at least 1.')
  .max(99, 'warnPct must be at most 99.')

/**
 * `POST /finance/budgets` body. Whether the category and person belong to the
 * household is a database fact the service checks.
 */
export const createBudgetSchema = z.strictObject({
  categoryId: z.uuid('categoryId must be a category ID.'),
  memberId: z.uuid('memberId must be a person ID.').nullish(),
  amountMinor: budgetAmount,
  warnPct: budgetWarnPct.default(BUDGET_DEFAULT_WARN_PCT),
})

/**
 * The validated budget create.
 */
export type CreateBudgetInput = z.output<typeof createBudgetSchema>

/**
 * `PATCH /finance/budgets/:id` body: the amount, the warning percentage, or both.
 */
export const updateBudgetSchema = z
  .strictObject({
    amountMinor: budgetAmount.optional(),
    warnPct: budgetWarnPct.optional(),
  })
  .refine((body) => body.amountMinor !== undefined || body.warnPct !== undefined, {
    message: 'Send amountMinor, warnPct or both.',
  })

/**
 * The validated budget update.
 */
export type UpdateBudgetInput = z.output<typeof updateBudgetSchema>

/**
 * A calendar day, `YYYY-MM-DD`, that exists.
 * @param label - The field's name in its messages.
 * @returns The field schema.
 */
function dayField(label: string) {
  return z
    .string(`${label} must be a day as YYYY-MM-DD.`)
    .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a day as YYYY-MM-DD.`)
    .refine(
      (value) => {
        const day = new Date(`${value}T00:00:00Z`)
        return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value)
      },
      { message: `${label} must be a day that exists.` }
    )
}

/**
 * The categories a spend target leaves out.
 */
const excludedCategoryIds = z
  .array(z.uuid('Each excluded category must be a category ID.'))
  .max(SPEND_TARGET_EXCLUDED_MAX, `Leave out at most ${SPEND_TARGET_EXCLUDED_MAX} categories.`)
  .transform((ids) => [...new Set(ids)])

/**
 * `POST /finance/spend-targets` body. Whether the account and categories
 * belong to the household is a database fact the service checks.
 */
export const createSpendTargetSchema = z
  .strictObject({
    accountId: z.uuid('accountId must be an account ID.'),
    name: nameField('Name', SPEND_TARGET_NAME_MAX_LENGTH),
    amountMinor: budgetAmount,
    startsOn: dayField('startsOn'),
    endsOn: dayField('endsOn'),
    excludedCategoryIds: excludedCategoryIds.default([]),
  })
  .refine((body) => body.endsOn > body.startsOn, {
    message: SPEND_TARGET_PERIOD_INVALID_MESSAGE,
    path: ['endsOn'],
  })

/**
 * The validated spend target create.
 */
export type CreateSpendTargetInput = z.output<typeof createSpendTargetSchema>

/**
 * `PATCH /finance/spend-targets/:id` body: any of the fields, at least one.
 * The period is checked against the stored one when only one end is sent.
 */
export const updateSpendTargetSchema = z
  .strictObject({
    accountId: z.uuid('accountId must be an account ID.').optional(),
    name: nameField('Name', SPEND_TARGET_NAME_MAX_LENGTH).optional(),
    amountMinor: budgetAmount.optional(),
    startsOn: dayField('startsOn').optional(),
    endsOn: dayField('endsOn').optional(),
    excludedCategoryIds: excludedCategoryIds.optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Send at least one field to change.',
  })
  .refine((body) => !body.startsOn || !body.endsOn || body.endsOn > body.startsOn, {
    message: SPEND_TARGET_PERIOD_INVALID_MESSAGE,
    path: ['endsOn'],
  })

/**
 * The validated spend target update.
 */
export type UpdateSpendTargetInput = z.output<typeof updateSpendTargetSchema>

/**
 * A day of the month, 1 to 31; a month with fewer days takes its last day.
 */
const dayOfMonth = z
  .number('day must be a number.')
  .int('day must be a whole number.')
  .min(1, 'day must be from 1 to 31.')
  .max(31, 'day must be from 1 to 31.')

/**
 * An expected item's schedule: monthly, every 2 to 12 months from the item's
 * start, yearly, or once.
 */
const expectedItemSchedule = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('monthly'), day: dayOfMonth }),
    z.strictObject({
      kind: z.literal('every_n_months'),
      n: z
        .number('n must be a number.')
        .int('n must be a whole number.')
        .min(2, 'n must be from 2 to 12.')
        .max(12, 'n must be from 2 to 12.'),
      day: dayOfMonth,
    }),
    z.strictObject({
      kind: z.literal('yearly'),
      month: z
        .number('month must be a number.')
        .int('month must be a whole number.')
        .min(1, 'month must be from 1 to 12.')
        .max(12, 'month must be from 1 to 12.'),
      day: dayOfMonth,
    }),
    z.strictObject({ kind: z.literal('once'), on: dayField('on') }),
  ],
  'schedule.kind must be monthly, every_n_months, yearly or once.'
)

/**
 * The text lines of an expected item are matched by.
 */
const expectedItemMerchant = nameField('Merchant', EXPECTED_ITEM_MERCHANT_MAX_LENGTH)

/**
 * `GET /finance/expected-items` query: one status, or none for suggested and confirmed.
 */
export const expectedItemListSchema = z.strictObject({
  status: z
    .enum(EXPECTED_ITEM_STATUSES, 'status must be suggested, confirmed or dismissed.')
    .optional(),
})

/**
 * `POST /finance/expected-items` body. Whether the account is a live savings
 * account and the category belongs to the household are database facts the
 * service checks. The source and status are the server's: a person's own
 * item is confirmed.
 */
export const createExpectedItemSchema = z
  .strictObject({
    accountId: z.uuid('accountId must be an account ID.'),
    name: nameField('Name', EXPECTED_ITEM_NAME_MAX_LENGTH),
    direction: z.enum(EXPECTED_ITEM_DIRECTIONS, 'direction must be outflow or inflow.'),
    amountMinor: budgetAmount,
    schedule: expectedItemSchedule,
    startsOn: dayField('startsOn'),
    endsOn: dayField('endsOn').nullable().default(null),
    categoryId: z.uuid('categoryId must be a category ID.').nullable().default(null),
    matchMerchant: expectedItemMerchant.nullable().default(null),
  })
  .refine((body) => body.endsOn === null || body.endsOn >= body.startsOn, {
    message: EXPECTED_ITEM_PERIOD_INVALID_MESSAGE,
    path: ['endsOn'],
  })
  .refine(
    (body) =>
      body.schedule.kind !== 'once' ||
      (body.schedule.on >= body.startsOn &&
        (body.endsOn === null || body.schedule.on <= body.endsOn)),
    { message: EXPECTED_ITEM_ONCE_OUTSIDE_MESSAGE, path: ['schedule'] }
  )

/**
 * The validated expected item create.
 */
export type CreateExpectedItemInput = z.output<typeof createExpectedItemSchema>

/**
 * `PATCH /finance/expected-items/:id` body: any of the fields, at least one,
 * including `status` to confirm or dismiss a suggestion. The period is
 * checked against the stored one when only one end is sent.
 */
export const updateExpectedItemSchema = z
  .strictObject({
    accountId: z.uuid('accountId must be an account ID.').optional(),
    name: nameField('Name', EXPECTED_ITEM_NAME_MAX_LENGTH).optional(),
    direction: z.enum(EXPECTED_ITEM_DIRECTIONS, 'direction must be outflow or inflow.').optional(),
    amountMinor: budgetAmount.optional(),
    schedule: expectedItemSchedule.optional(),
    startsOn: dayField('startsOn').optional(),
    endsOn: dayField('endsOn').nullable().optional(),
    categoryId: z.uuid('categoryId must be a category ID.').nullable().optional(),
    matchMerchant: expectedItemMerchant.nullable().optional(),
    status: z
      .enum(EXPECTED_ITEM_STATUSES, 'status must be suggested, confirmed or dismissed.')
      .optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Send at least one field to change.',
  })
  .refine((body) => !body.startsOn || !body.endsOn || body.endsOn >= body.startsOn, {
    message: EXPECTED_ITEM_PERIOD_INVALID_MESSAGE,
    path: ['endsOn'],
  })

/**
 * The validated expected item update.
 */
export type UpdateExpectedItemInput = z.output<typeof updateExpectedItemSchema>

/**
 * `GET /finance/forecast` query: how many days past today the forecast runs,
 * 30 to 180, 90 when absent.
 */
export const forecastQuerySchema = z.strictObject({
  days: z.coerce
    .number({ error: 'days must be a whole number.' })
    .int('days must be a whole number.')
    .min(FORECAST_DAYS.min, `days must be at least ${FORECAST_DAYS.min}.`)
    .max(FORECAST_DAYS.max, `days must be at most ${FORECAST_DAYS.max}.`)
    .default(FORECAST_DAYS.default),
})

/**
 * An alert threshold in paise.
 * @param label - The field's name in its messages.
 * @returns The field schema.
 */
function thresholdField(label: string) {
  return z
    .number(`${label} must be a number.`)
    .int(`${label} must be a whole number of paise.`)
    .positive(`${label} must be more than zero.`)
    .max(Number.MAX_SAFE_INTEGER, `${label} is too large.`)
}

/**
 * `PATCH /finance/settings` body: any of the three thresholds. That the
 * new-merchant amount is not above the large one is judged on the stored
 * values too, so the service checks it.
 */
export const updateFinanceSettingsSchema = z
  .strictObject({
    largeTransactionMinor: thresholdField('largeTransactionMinor').optional(),
    newMerchantMinor: thresholdField('newMerchantMinor').optional(),
    statementOverdueDays: z
      .number('statementOverdueDays must be a number.')
      .int('statementOverdueDays must be a whole number.')
      .min(
        STATEMENT_OVERDUE_DAYS_MIN,
        `statementOverdueDays must be at least ${String(STATEMENT_OVERDUE_DAYS_MIN)}.`
      )
      .max(
        STATEMENT_OVERDUE_DAYS_MAX,
        `statementOverdueDays must be at most ${String(STATEMENT_OVERDUE_DAYS_MAX)}.`
      )
      .optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Send at least one setting.',
  })

/**
 * The validated settings update.
 */
export type UpdateFinanceSettingsInput = z.output<typeof updateFinanceSettingsSchema>
