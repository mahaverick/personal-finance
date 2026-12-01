/**
 * @file The fixed value sets and limits of the household finance tables,
 * mirrored into their CHECK constraints, and the copy their routes answer.
 */

/**
 * The banks and brokers an account can belong to.
 */
export const FINANCE_INSTITUTIONS = [
  'hdfc',
  'idfc_first',
  'axis',
  'icici',
  'zerodha',
  'other',
] as const

/**
 * One of `FINANCE_INSTITUTIONS`.
 */
export type FinanceInstitution = (typeof FINANCE_INSTITUTIONS)[number]

/**
 * What an account is.
 */
export const FINANCE_ACCOUNT_KINDS = [
  'savings',
  'credit_card',
  'prepaid',
  'broker',
  'loan',
  'other',
] as const

/**
 * One of `FINANCE_ACCOUNT_KINDS`.
 */
export type FinanceAccountKind = (typeof FINANCE_ACCOUNT_KINDS)[number]

/**
 * The statement layouts a parser exists for. An account with none is tracked
 * by hand.
 */
export const FINANCE_STATEMENT_FORMATS = [
  'hdfc_savings',
  'hdfc_credit_card',
  'idfc_savings',
  'axis_savings',
  'icici_credit_card',
  'zerodha_holdings',
] as const

/**
 * One of `FINANCE_STATEMENT_FORMATS`.
 */
export type FinanceStatementFormat = (typeof FINANCE_STATEMENT_FORMATS)[number]

/**
 * The institution and kind each statement format belongs to.
 */
export const STATEMENT_FORMAT_ACCOUNTS = {
  hdfc_savings: { institution: 'hdfc', kind: 'savings' },
  hdfc_credit_card: { institution: 'hdfc', kind: 'credit_card' },
  idfc_savings: { institution: 'idfc_first', kind: 'savings' },
  axis_savings: { institution: 'axis', kind: 'savings' },
  icici_credit_card: { institution: 'icici', kind: 'credit_card' },
  zerodha_holdings: { institution: 'zerodha', kind: 'broker' },
} as const satisfies Record<
  FinanceStatementFormat,
  { institution: FinanceInstitution; kind: FinanceAccountKind }
>

/**
 * The only kind an account may name as the one that pays its bill.
 */
export const PAYS_FROM_KIND: FinanceAccountKind = 'savings'

/**
 * The only kind that has an account paying its bill.
 */
export const PAYS_FROM_OWNER_KIND: FinanceAccountKind = 'credit_card'

/**
 * The longest display name, account name or statement name, in characters.
 */
export const FINANCE_NAME_MAX_LENGTH = 100
/**
 * The digits of an account number that are kept: the last four.
 */
export const FINANCE_NUMBER_MASK_LENGTH = 4
/**
 * The longest statement PDF password, in characters.
 */
export const FINANCE_PASSWORD_MAX_LENGTH = 128
/**
 * The longest name printed on a statement, in characters.
 */
export const FINANCE_STATEMENT_NAME_MAX_LENGTH = 100
/**
 * The most statement names one person may have.
 */
export const FINANCE_STATEMENT_NAMES_MAX = 10

/**
 * The 409 code for a second live account with the same institution, kind and number.
 */
export const ACCOUNT_EXISTS_CODE = 'ACCOUNT_EXISTS'

/**
 * The 409 message for a duplicate account.
 */
export const ACCOUNT_EXISTS_MESSAGE =
  'Your household already has this account. Edit the existing one instead.'
/**
 * The 400 message for a pay-from account that is not allowed.
 */
export const PAYS_FROM_INVALID_MESSAGE =
  'Choose a savings account from this household, and only for a credit card.'
/**
 * The 400 message for an owner who is not in the household.
 */
export const OWNER_MEMBER_INVALID_MESSAGE = 'Choose a person who is in this household.'
/**
 * The 400 message for a statement format that does not fit the account.
 */
export const STATEMENT_FORMAT_MISMATCH_MESSAGE =
  "This statement format doesn't fit the institution and kind. Pick a matching format, or none."
/**
 * The success message for an account create or update.
 */
export const ACCOUNT_SAVED_MESSAGE = 'Account saved.'
/**
 * The success message for an account removal.
 */
export const ACCOUNT_DELETED_MESSAGE = 'Account removed.'
/**
 * The success message for a saved statement password.
 */
export const ACCOUNT_PASSWORD_SAVED_MESSAGE = 'Statement password saved.'
/**
 * The success message for a removed statement password.
 */
export const ACCOUNT_PASSWORD_CLEARED_MESSAGE = 'Statement password removed.'
/**
 * The success message for a person update.
 */
export const MEMBER_SAVED_MESSAGE = 'Person saved.'

/**
 * Where an uploaded statement stands: from `queued` for the import to read it,
 * to `imported` or one of the states that need a person.
 */
export const FINANCE_STATEMENT_STATUSES = [
  'queued',
  'parsing',
  'imported',
  'needs_review',
  'password_needed',
  'unsupported',
  'account_mismatch',
  'failed',
] as const

/**
 * One of `FINANCE_STATEMENT_STATUSES`.
 */
export type FinanceStatementStatus = (typeof FINANCE_STATEMENT_STATUSES)[number]

/**
 * The only statuses a person may retry from.
 */
export const STATEMENT_RETRYABLE_STATUSES = ['password_needed', 'failed', 'unsupported'] as const

/**
 * Every status a retry may start from: the retryable ones, and `parsing`
 * once it has not changed for `STATEMENT_STUCK_AFTER_MS` (its job died).
 */
export const STATEMENT_RETRY_FROM_STATUSES = [...STATEMENT_RETRYABLE_STATUSES, 'parsing'] as const

/**
 * One of `STATEMENT_RETRY_FROM_STATUSES`.
 */
export type StatementRetryFromStatus = (typeof STATEMENT_RETRY_FROM_STATUSES)[number]

/**
 * How long a statement may sit in `parsing` before a retry may restart it:
 * well past the parser's 90-second limit times three attempts and their backoff.
 */
export const STATEMENT_STUCK_AFTER_MS = 15 * 60_000

/**
 * The raw body limit of the upload route, as `express.raw` reads it.
 */
export const STATEMENT_UPLOAD_LIMIT = '15mb'

/**
 * The bytes every PDF starts with.
 */
export const PDF_MAGIC = '%PDF-'

/**
 * The bytes every XLSX file (a zip archive) starts with.
 */
export const XLSX_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

/**
 * The statement formats whose upload is an XLSX holdings export, not a PDF.
 */
export const HOLDINGS_FORMATS = ['zerodha_holdings'] as const

/**
 * How old a holdings snapshot may be, in days, before it is marked stale.
 */
export const HOLDINGS_STALE_DAYS = 45

/**
 * The asset classes a holdings export lists.
 */
export const HOLDING_ASSET_CLASSES = ['equity', 'mutual_fund'] as const

/**
 * One of `HOLDING_ASSET_CLASSES`.
 */
export type HoldingAssetClass = (typeof HOLDING_ASSET_CLASSES)[number]

/**
 * What an uploaded statement file is.
 */
export type StatementFileType = 'pdf' | 'xlsx'

/**
 * The media type of an XLSX upload.
 */
export const XLSX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/**
 * The 400 code for an upload whose bytes are not a PDF.
 */
export const NOT_A_PDF_CODE = 'NOT_A_PDF'

/**
 * The 400 message for an upload whose bytes are not a PDF.
 */
export const NOT_A_PDF_MESSAGE = 'Upload a PDF statement or an XLSX holdings export'

/**
 * The 400 code for an upload of the wrong file type for its account: an XLSX
 * holdings export to an account that takes PDF statements, or a PDF to a
 * holdings account.
 */
export const STATEMENT_FILE_TYPE_MISMATCH_CODE = 'STATEMENT_FILE_TYPE_MISMATCH'

/**
 * The 400 message for a PDF uploaded to a holdings account.
 */
export const HOLDINGS_ACCOUNT_TAKES_XLSX_MESSAGE =
  'This account takes Zerodha holdings exports (.xlsx), not PDF statements.'

/**
 * The 400 message for an XLSX holdings export uploaded to an account that takes PDF statements.
 */
export const STATEMENT_ACCOUNT_TAKES_PDF_MESSAGE =
  'This account takes PDF statements, not holdings exports (.xlsx).'

/**
 * The 409 code for a retry from a status that cannot recover.
 */
export const STATEMENT_NOT_RETRYABLE_CODE = 'STATEMENT_NOT_RETRYABLE'

/**
 * The 409 message for a retry from a status that cannot recover.
 */
export const STATEMENT_NOT_RETRYABLE_MESSAGE =
  'This statement is not waiting on you. Retry works after a failure, an unsupported layout, a missing password, or 15 minutes stuck reading.'

/**
 * The success message for a new upload.
 */
export const STATEMENT_UPLOADED_MESSAGE = 'Statement uploaded. We are reading it now.'

/**
 * The success message for an upload the account already holds.
 */
export const STATEMENT_DUPLICATE_MESSAGE = 'Already imported'

/**
 * The success message for a retry.
 */
export const STATEMENT_RETRIED_MESSAGE = 'We are reading the statement again.'

/**
 * The success message for a removed statement.
 */
export const STATEMENT_DELETED_MESSAGE = 'Statement removed.'

/**
 * The status detail of a statement whose import could not be queued.
 */
export const STATEMENT_QUEUE_FAILED_DETAIL =
  'We could not start reading this statement. Retry it in a moment.'

/**
 * Which way money moved on a transaction.
 */
export const FINANCE_TRANSACTION_DIRECTIONS = ['debit', 'credit'] as const

/**
 * One of `FINANCE_TRANSACTION_DIRECTIONS`.
 */
export type FinanceTransactionDirection = (typeof FINANCE_TRANSACTION_DIRECTIONS)[number]

/**
 * The marks a transaction can carry: a move between the household's own
 * accounts, a card bill payment, a refund, a fee, interest, and a foreign
 * exchange charge.
 */
export const FINANCE_TRANSACTION_FLAGS = [
  'transfer',
  'card_payment',
  'refund',
  'fee',
  'interest',
  'fx',
] as const

/**
 * One of `FINANCE_TRANSACTION_FLAGS`.
 */
export type FinanceTransactionFlag = (typeof FINANCE_TRANSACTION_FLAGS)[number]

/**
 * Who set a transaction's category: a rule, the AI, or a person.
 */
export const FINANCE_CATEGORY_SOURCES = ['rule', 'ai', 'user'] as const

/**
 * One of `FINANCE_CATEGORY_SOURCES`.
 */
export type FinanceCategorySource = (typeof FINANCE_CATEGORY_SOURCES)[number]

/**
 * How long the API waits for the parser, in milliseconds: above the parser's
 * own 60-second parse limit, so the parser answers `parse_timeout` first.
 */
export const PARSER_REQUEST_TIMEOUT_MS = 90_000

/**
 * The parser's error codes that decide a statement's status, as
 * parser/README.md lists them. Any other answer is retried.
 */
export const PARSER_DECISIVE_CODES = [
  'password_required',
  'password_incorrect',
  'unsupported_format',
  'unreadable_pdf',
  'too_many_pages',
  'parse_timeout',
  'file_too_large',
] as const

/**
 * One of `PARSER_DECISIVE_CODES`.
 */
export type ParserDecisiveCode = (typeof PARSER_DECISIVE_CODES)[number]

/**
 * The status detail of a statement the saved password does not open.
 */
export const STATEMENT_PASSWORD_NEEDED_MESSAGE =
  "We couldn't open this PDF with the saved password. Update the password for this account, then retry."

/**
 * The status detail of a statement no parser recognises.
 */
export const STATEMENT_UNSUPPORTED_MESSAGE =
  "We don't read this statement layout yet. Download the statement again from your bank as a PDF, then retry."

/**
 * The status detail of a statement for another account.
 */
export const STATEMENT_ACCOUNT_MISMATCH_MESSAGE =
  "This statement's account number doesn't end in the digits saved for this account. Upload it to the matching account."

/**
 * The status detail of a statement whose account was removed before it was read.
 */
export const STATEMENT_ACCOUNT_REMOVED_MESSAGE =
  'This account was removed before we read the statement. Add the account again, then upload the statement.'

/**
 * What the uploader's notice says about a statement whose totals don't match.
 * The status detail names the check and the difference; the notice and its
 * email never carry an amount.
 */
export const STATEMENT_REVIEW_EMAIL_MESSAGE =
  "We stored this statement's transactions, but its totals don't match. Open the statement to see which check is off."

/**
 * The status detail of a holdings export whose totals don't match its rows.
 */
export const HOLDINGS_REVIEW_DETAIL =
  "This export's totals don't match its rows. Review the holdings against the broker's report."

/**
 * What the uploader hears when a holdings export was stored but its totals
 * don't match its rows. No symbol, quantity or amount.
 */
export const HOLDINGS_REVIEW_EMAIL_MESSAGE =
  "We stored this holdings export, but its totals don't match its rows. Open the statement to review it."

/**
 * The status detail of each parser answer that ends a statement as `failed`.
 */
export const STATEMENT_FAILED_MESSAGES = {
  unreadable_pdf:
    "This file isn't a readable PDF. Download the statement again from your bank, then upload the new file.",
  too_many_pages:
    'This PDF has over 200 pages. Download a shorter period from your bank, then upload it.',
  parse_timeout:
    'Reading this PDF took over a minute, so we stopped. Download a shorter period from your bank, then upload it.',
  file_too_large:
    'This PDF is over 15 MB. Download a shorter period from your bank, then upload it.',
  rejected:
    "We couldn't read this statement. Retry it, and if it stops again, contact support with the statement's date.",
  exhausted: "We couldn't reach the statement reader after three tries. Retry it in five minutes.",
} as const

/**
 * The reason a statement ends `failed`: one of the parser's own codes, a
 * request the parser refused or an answer the API could not read
 * (`rejected`), or every attempt used up (`exhausted`).
 */
export type StatementFailureReason = keyof typeof STATEMENT_FAILED_MESSAGES

/**
 * What a category is for: spending, income, or money moved between the household's own accounts.
 */
export const FINANCE_CATEGORY_KINDS = ['spend', 'income', 'transfer'] as const

/**
 * One of `FINANCE_CATEGORY_KINDS`.
 */
export type FinanceCategoryKind = (typeof FINANCE_CATEGORY_KINDS)[number]

/**
 * How a rule reads its pattern: as text the merchant contains, or as a regular expression.
 */
export const FINANCE_RULE_PATTERN_TYPES = ['contains', 'regex'] as const

/**
 * One of `FINANCE_RULE_PATTERN_TYPES`.
 */
export type FinanceRulePatternType = (typeof FINANCE_RULE_PATTERN_TYPES)[number]

/**
 * Who made a rule: the household's seed, a person, or an agent.
 */
export const FINANCE_RULE_SOURCES = ['seed', 'user', 'agent'] as const

/**
 * One of `FINANCE_RULE_SOURCES`.
 */
export type FinanceRuleSource = (typeof FINANCE_RULE_SOURCES)[number]

/**
 * The priority of a rule a person made; a lower number is tried first, so
 * these come before every seed rule.
 */
export const USER_RULE_PRIORITY = 100

/**
 * The priority of the first seed rule; each later one takes the next number.
 */
export const SEED_RULE_PRIORITY_BASE = 1000

/**
 * The longest rule pattern a person may save.
 */
export const FINANCE_RULE_PATTERN_MAX_LENGTH = 100

/**
 * How long the AI's answer for a merchant, or its refusal to answer, is kept
 * before the merchant may be asked about again.
 */
export const AI_DECISION_TTL_DAYS = 30

/**
 * The lowest confidence at which the AI's category is applied.
 */
export const AI_CONFIDENCE_THRESHOLD = 0.7

/**
 * The most distinct merchants sent to the AI in one call.
 */
export const AI_BATCH_SIZE = 50

/**
 * Shown when a category does not belong to the household.
 */
export const CATEGORY_INVALID_MESSAGE = 'Choose a category from this household.'

/**
 * Shown when a rule pattern is empty after trimming.
 */
export const RULE_PATTERN_INVALID_MESSAGE =
  'Enter 1 to 100 characters of text the merchant name contains.'

/**
 * Shown when a regular expression rule is too complex to run safely.
 */
export const RULE_REGEX_UNSAFE_MESSAGE =
  'Use a simpler pattern. Leave out repeated groups, lookarounds and backreferences, then try again.'

/**
 * Shown when a person or agent tries to save a regular expression as a rule.
 */
export const RULE_REGEX_NOT_ALLOWED_MESSAGE =
  'Rules match text, not patterns. Enter the words the merchant name contains.'

/**
 * The most characters a note on a transaction may hold.
 */
export const TRANSACTION_NOTE_MAX_LENGTH = 500

/**
 * The kinds of category a person may create; `transfer` belongs to the seed.
 */
export const USER_CATEGORY_KINDS = ['spend', 'income'] as const

/**
 * The 409 code for a second category with the same name.
 */
export const CATEGORY_EXISTS_CODE = 'CATEGORY_EXISTS'

/**
 * The 409 message for a duplicate category name.
 */
export const CATEGORY_EXISTS_MESSAGE =
  'Your household already has a category with this name. Choose another name.'

/**
 * Shown when a parent category does not belong to the household.
 */
export const PARENT_CATEGORY_INVALID_MESSAGE = 'Choose a parent category from this household.'

/**
 * Shown when a transaction edit changes nothing.
 */
export const TRANSACTION_EDIT_EMPTY_MESSAGE = 'Choose a category, a person or a note to change.'

/**
 * Shown when a rule is asked for without a category.
 */
export const RULE_NEEDS_CATEGORY_MESSAGE = 'Choose the category this rule files transactions under.'

/**
 * Shown when a rule is saved as anything but a text match.
 */
export const RULE_TYPE_NOT_ALLOWED_MESSAGE = 'Rules match text. Leave the type out or use contains.'

/**
 * Sent after a transaction edit.
 */
export const TRANSACTION_SAVED_MESSAGE = 'Transaction saved.'

/**
 * Sent after a category is created.
 */
export const CATEGORY_SAVED_MESSAGE = 'Category saved.'

/**
 * Sent after a rule is created.
 */
export const RULE_SAVED_MESSAGE = 'Rule saved.'

/**
 * Sent after a rule is removed.
 */
export const RULE_DELETED_MESSAGE = 'Rule removed.'

/**
 * The card-bill alerts, each sent once per statement: interest was charged,
 * the bill was not paid in full by its due date, the bill is more than the
 * paying account holds, and the bill is due within five days.
 */
const FINANCE_CARD_ALERT_KINDS = [
  'card_interest_charged',
  'card_partial_payment',
  'card_bill_exceeds_balance',
  'card_bill_due',
] as const

/**
 * The budget and spend-target alerts: a budget reached its warning
 * percentage or its full amount in a month, a spend target is behind pace,
 * and a spend target was reached.
 */
export const FINANCE_BUDGET_ALERT_KINDS = [
  'budget_warning',
  'budget_exceeded',
  'spend_target_behind',
  'spend_target_reached',
] as const

/**
 * The forecast alert: a savings account's forecast, with everyday spending,
 * goes below zero within the next 30 days.
 */
export const FINANCE_FORECAST_ALERT_KINDS = ['forecast_shortfall'] as const

/**
 * The statement-overdue alert: an account's latest imported statement is
 * older than the rule allows.
 */
export const FINANCE_STATEMENT_ALERT_KINDS = ['statement_overdue'] as const

/**
 * The unusual-transaction alert: a debit that is larger than the household's
 * large-payment setting, or goes to a merchant not seen in the past year.
 */
export const FINANCE_UNUSUAL_ALERT_KINDS = ['unusual_transaction'] as const

/**
 * Only debits posted within this many days of today can alert, so importing a
 * year of statements raises no alert for old lines.
 */
export const UNUSUAL_TRANSACTION_RECENT_DAYS = 60

/**
 * A line is judged once it has been in the household this many days (by its
 * Asia/Kolkata import day), so an own-account transfer has time to pair with
 * the other account's statement before it can look unusual.
 */
export const UNUSUAL_IMPORT_MIN_AGE_DAYS = 3

/**
 * A line imported more than this many days ago is never judged, so a
 * threshold lowered later does not alert on old lines.
 */
export const UNUSUAL_IMPORT_MAX_AGE_DAYS = 10

/**
 * A merchant is new when no line of the household names it in this many days
 * before the line's date.
 */
export const UNUSUAL_NEW_MERCHANT_LOOKBACK_DAYS = 365

/**
 * A merchant counts as new only once the line's account has history reaching
 * back this many days before the line; an account that has just begun
 * importing has no history to call a merchant new against.
 */
export const UNUSUAL_NEW_MERCHANT_MIN_HISTORY_DAYS = 90

/**
 * A debit carrying any of these flags is never unusual: it is money moving
 * between the household's own accounts, or a bank or card charge.
 */
export const UNUSUAL_EXCLUDED_FLAGS = [
  'transfer',
  'card_payment',
  'refund',
  'interest',
  'fee',
] as const satisfies readonly FinanceTransactionFlag[]

/**
 * A credit card is overdue for a statement this many days after its latest
 * one ends: a 31-day cycle plus 7 days for the bill to arrive.
 */
export const CARD_STATEMENT_OVERDUE_DAYS = 38

/**
 * The household's alert thresholds before anyone edits them (paise, days).
 */
export const FINANCE_SETTINGS_DEFAULTS = {
  largeTransactionMinor: 5_000_000,
  newMerchantMinor: 1_000_000,
  statementOverdueDays: 40,
} as const

/**
 * The fewest days `statementOverdueDays` may hold.
 */
export const STATEMENT_OVERDUE_DAYS_MIN = 20

/**
 * The most days `statementOverdueDays` may hold.
 */
export const STATEMENT_OVERDUE_DAYS_MAX = 120

/**
 * The 400 message for a new-merchant threshold above the large one.
 */
export const SETTINGS_THRESHOLD_ORDER_MESSAGE =
  'newMerchantMinor must not be more than largeTransactionMinor.'

/**
 * The success message for saved alert settings.
 */
export const SETTINGS_SAVED_MESSAGE = 'Alert settings saved.'

/**
 * How many days past today the shortfall alert looks.
 */
export const FORECAST_ALERT_DAYS = 30

/**
 * The oldest balance date, in days before today, the shortfall alert trusts.
 */
export const FORECAST_ALERT_MAX_BALANCE_AGE_DAYS = 60

/**
 * A suggested inflow item holds back the shortfall alert (and reads as
 * income still pending) only when it is at least this many paise (₹10,000)...
 */
export const INCOME_SUGGESTION_MIN_MINOR = 1_000_000

/**
 * ...and was suggested within this many days of today, so a small or
 * long-ignored suggestion never mutes the alert for good.
 */
export const INCOME_SUGGESTION_RECENT_DAYS = 30

/**
 * Every alert kind a `finance_alerts` row may carry.
 */
export const FINANCE_ALERT_KINDS = [
  ...FINANCE_CARD_ALERT_KINDS,
  ...FINANCE_BUDGET_ALERT_KINDS,
  ...FINANCE_FORECAST_ALERT_KINDS,
  ...FINANCE_STATEMENT_ALERT_KINDS,
  ...FINANCE_UNUSUAL_ALERT_KINDS,
] as const

/**
 * One of `FINANCE_CARD_ALERT_KINDS`.
 */
export type FinanceCardAlertKind = (typeof FINANCE_CARD_ALERT_KINDS)[number]

/**
 * One of `FINANCE_BUDGET_ALERT_KINDS`.
 */
export type FinanceBudgetAlertKind = (typeof FINANCE_BUDGET_ALERT_KINDS)[number]

/**
 * One of `FINANCE_FORECAST_ALERT_KINDS`.
 */
export type FinanceForecastAlertKind = (typeof FINANCE_FORECAST_ALERT_KINDS)[number]

/**
 * One of `FINANCE_STATEMENT_ALERT_KINDS`.
 */
export type FinanceStatementAlertKind = (typeof FINANCE_STATEMENT_ALERT_KINDS)[number]

/**
 * One of `FINANCE_UNUSUAL_ALERT_KINDS`.
 */
export type FinanceUnusualAlertKind = (typeof FINANCE_UNUSUAL_ALERT_KINDS)[number]

/**
 * One of `FINANCE_ALERT_KINDS`.
 */
export type FinanceAlertKind = (typeof FINANCE_ALERT_KINDS)[number]

/**
 * The household's day, for the alerts' "days before the due date" and for
 * the daily run's schedule.
 */
export const FINANCE_ALERT_TIME_ZONE = 'Asia/Kolkata'

/**
 * How many days ahead of a due date the reminder and the balance check start.
 */
export const CARD_ALERT_DAYS_AHEAD = 5

/**
 * The days after the statement date a card's due date is assumed to fall
 * when the statement prints none: only to tell a backfilled statement from
 * a current one, never to remind anyone of a date.
 */
export const CARD_DUE_FALLBACK_DAYS = 20

/**
 * How many days after a due date a part-payment alert is still emailed;
 * one found later (a backfill) is in-app only.
 */
export const PARTIAL_PAYMENT_EMAIL_DAYS = 10

/**
 * The 409 code for a second live budget on the same category and person.
 */
export const BUDGET_EXISTS_CODE = 'BUDGET_EXISTS'

/**
 * The 409 message for a duplicate budget.
 */
export const BUDGET_EXISTS_MESSAGE =
  'This household already has a budget for this category and person. Edit that one instead.'

/**
 * Shown when a budget's category is not a spend category of the household.
 */
export const BUDGET_CATEGORY_INVALID_MESSAGE = 'Choose a spending category from this household.'

/**
 * The warning percentage a budget starts with.
 */
export const BUDGET_DEFAULT_WARN_PCT = 80

/**
 * The household's accounts whose statements carry spending, which the
 * budget's data-freshness check watches.
 */
export const BUDGET_SPEND_ACCOUNT_KINDS = ['savings', 'credit_card', 'prepaid'] as const

/**
 * Shown after a budget is saved.
 */
export const BUDGET_SAVED_MESSAGE = 'Budget saved.'

/**
 * The account kinds a spend target may be set on: a card's retention or
 * fee-waiver criterion, or a savings account's.
 */
export const SPEND_TARGET_ACCOUNT_KINDS = ['credit_card', 'savings'] as const

/**
 * Shown when a spend target's account is not a live card or savings account of the household.
 */
export const SPEND_TARGET_ACCOUNT_INVALID_MESSAGE =
  'Choose a credit card or savings account from this household.'

/**
 * Shown when a spend target excludes a category that is not the household's.
 */
export const SPEND_TARGET_CATEGORY_INVALID_MESSAGE =
  'Choose categories from this household to leave out.'

/**
 * Shown when a spend target ends on or before the day it starts.
 */
export const SPEND_TARGET_PERIOD_INVALID_MESSAGE = 'endsOn must be after startsOn.'

/**
 * Most categories one spend target may leave out.
 */
export const SPEND_TARGET_EXCLUDED_MAX = 50

/**
 * Days in the window the recent monthly pace is read over.
 */
export const SPEND_TARGET_RECENT_DAYS = 90

/**
 * The longest spend target name, in characters.
 */
export const SPEND_TARGET_NAME_MAX_LENGTH = 80

/**
 * Shown after a spend target is saved.
 */
export const SPEND_TARGET_SAVED_MESSAGE = 'Spend target saved.'

/**
 * Which way an expected item moves money on its account.
 */
export const EXPECTED_ITEM_DIRECTIONS = ['outflow', 'inflow'] as const

/**
 * One of `EXPECTED_ITEM_DIRECTIONS`.
 */
export type ExpectedItemDirection = (typeof EXPECTED_ITEM_DIRECTIONS)[number]

/**
 * Where an expected item came from: a person added it, or detection suggested it.
 */
export const EXPECTED_ITEM_SOURCES = ['user', 'detected'] as const

/**
 * One of `EXPECTED_ITEM_SOURCES`.
 */
export type ExpectedItemSource = (typeof EXPECTED_ITEM_SOURCES)[number]

/**
 * Whether a person has confirmed an expected item. Only confirmed items count
 * in the forecast.
 */
export const EXPECTED_ITEM_STATUSES = ['suggested', 'confirmed', 'dismissed'] as const

/**
 * One of `EXPECTED_ITEM_STATUSES`.
 */
export type ExpectedItemStatus = (typeof EXPECTED_ITEM_STATUSES)[number]

/**
 * The statuses the expected items list shows when none is asked for.
 */
export const EXPECTED_ITEM_DEFAULT_STATUSES: readonly ExpectedItemStatus[] = [
  'suggested',
  'confirmed',
]

/**
 * The longest an expected item's name may be.
 */
export const EXPECTED_ITEM_NAME_MAX_LENGTH = 80

/**
 * The longest merchant text an expected item matches lines by.
 */
export const EXPECTED_ITEM_MERCHANT_MAX_LENGTH = 120

/**
 * Shown when an expected item's account is not a live savings account of the household.
 */
export const EXPECTED_ITEM_ACCOUNT_INVALID_MESSAGE = 'Choose a savings account from this household.'

/**
 * Shown when an expected item's category is not the household's.
 */
export const EXPECTED_ITEM_CATEGORY_INVALID_MESSAGE = 'Choose a category from this household.'

/**
 * Shown when an expected item ends before it starts.
 */
export const EXPECTED_ITEM_PERIOD_INVALID_MESSAGE = 'endsOn must not be before startsOn.'

/**
 * Shown after an expected item is saved.
 */
export const EXPECTED_ITEM_SAVED_MESSAGE = 'Expected item saved.'

/**
 * Shown when a one-off expected item's day is outside the item's start and end days.
 */
export const EXPECTED_ITEM_ONCE_OUTSIDE_MESSAGE =
  "A one-off date must fall within the item's start and end dates."

/**
 * The fewest, most and default days the forecast runs past today.
 */
export const FORECAST_DAYS = { min: 30, max: 180, default: 90 } as const

/**
 * How many days either side of an expected item's day a line may post and
 * still be that occurrence.
 */
export const FORECAST_MATCH_DAYS = 5

/**
 * How far, in percent of the item's amount, a line's amount may differ and
 * still be an occurrence of an item that names no merchant.
 */
export const FORECAST_MATCH_AMOUNT_PCT = 10

/**
 * The full months before the balance date that everyday spending averages.
 */
export const FORECAST_EVERYDAY_MONTHS = 3

/**
 * The average days in a month, which spreads a monthly amount over days.
 */
export const FORECAST_DAYS_PER_MONTH = 30.44

/**
 * How many recent card bills an estimated bill averages.
 */
export const FORECAST_CARD_BILL_HISTORY = 3
