/**
 * @file The household finance value sets and limits, mirroring express's
 * `finance.constants.ts`. Only rendered copy differs: the API's raw keys
 * (`idfc_first`, `credit_card`) get their labels here.
 */

/** The banks and brokers an account can belong to. */
export const FINANCE_INSTITUTIONS = [
  'hdfc',
  'idfc_first',
  'axis',
  'icici',
  'zerodha',
  'other',
] as const

/** One of `FINANCE_INSTITUTIONS`. */
export type FinanceInstitution = (typeof FINANCE_INSTITUTIONS)[number]

/** What an account is. */
export const FINANCE_ACCOUNT_KINDS = [
  'savings',
  'credit_card',
  'prepaid',
  'broker',
  'loan',
  'other',
] as const

/** One of `FINANCE_ACCOUNT_KINDS`. */
export type FinanceAccountKind = (typeof FINANCE_ACCOUNT_KINDS)[number]

/** The statement layouts a parser exists for. */
export const FINANCE_STATEMENT_FORMATS = [
  'hdfc_savings',
  'hdfc_credit_card',
  'idfc_savings',
  'axis_savings',
  'icici_credit_card',
  'zerodha_holdings',
] as const

/** One of `FINANCE_STATEMENT_FORMATS`. */
export type FinanceStatementFormat = (typeof FINANCE_STATEMENT_FORMATS)[number]

/** The formats read from an `.xlsx` holdings export rather than a PDF statement (the API's `HOLDINGS_FORMATS`). */
export const HOLDINGS_FORMATS = [
  'zerodha_holdings',
] as const satisfies readonly FinanceStatementFormat[]

/** The institution and kind each statement format belongs to. */
export const STATEMENT_FORMAT_ACCOUNTS: Record<
  FinanceStatementFormat,
  { institution: FinanceInstitution; kind: FinanceAccountKind }
> = {
  hdfc_savings: { institution: 'hdfc', kind: 'savings' },
  hdfc_credit_card: { institution: 'hdfc', kind: 'credit_card' },
  idfc_savings: { institution: 'idfc_first', kind: 'savings' },
  axis_savings: { institution: 'axis', kind: 'savings' },
  icici_credit_card: { institution: 'icici', kind: 'credit_card' },
  zerodha_holdings: { institution: 'zerodha', kind: 'broker' },
}

/** Where an uploaded statement stands. */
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

/** One of `FINANCE_STATEMENT_STATUSES`. */
export type FinanceStatementStatus = (typeof FINANCE_STATEMENT_STATUSES)[number]

/** The statuses the API lets a person retry (`parsing` only once it has stalled for 15 minutes). */
export const RETRYABLE_STATEMENT_STATUSES: readonly FinanceStatementStatus[] = [
  'password_needed',
  'failed',
  'unsupported',
]

/** How long a statement may sit in `parsing` before the API lets it be retried. */
export const STATEMENT_STUCK_AFTER_MS = 15 * 60_000

/** The longest person, account or statement name, in characters. */
export const FINANCE_NAME_MAX_LENGTH = 100
/** The digits of an account number that are kept: the last four. */
export const FINANCE_NUMBER_MASK_LENGTH = 4
/** The longest statement PDF password, in characters. */
export const FINANCE_PASSWORD_MAX_LENGTH = 128
/** The most names one person may have on their statements. */
export const FINANCE_STATEMENT_NAMES_MAX = 10
/** The largest PDF the API takes, in bytes (15 MB). */
export const STATEMENT_UPLOAD_MAX_BYTES = 15 * 1024 * 1024

/** The media type of a holdings export, an `.xlsx` workbook. */
export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** The upload's own timeout: a 15 MB body on a slow link outlasts the client's 30 s. */
export const STATEMENT_UPLOAD_TIMEOUT_MS = 120_000

/** The notification types that mean a statement's status changed, or that one became overdue. */
export const FINANCE_STATEMENT_NOTIFICATION_TYPES: readonly string[] = [
  'finance_statement_imported',
  'finance_statement_needs_attention',
  'finance_statement_overdue',
]

/** Which way money moved on a transaction. */
export const FINANCE_TRANSACTION_DIRECTIONS = ['debit', 'credit'] as const

/** One of `FINANCE_TRANSACTION_DIRECTIONS`. */
export type FinanceTransactionDirection = (typeof FINANCE_TRANSACTION_DIRECTIONS)[number]

/** The marks a transaction can carry. */
export const FINANCE_TRANSACTION_FLAGS = [
  'transfer',
  'card_payment',
  'refund',
  'fee',
  'interest',
  'fx',
] as const

/** One of `FINANCE_TRANSACTION_FLAGS`. */
export type FinanceTransactionFlag = (typeof FINANCE_TRANSACTION_FLAGS)[number]

/** The flags' tag labels. */
export const FLAG_LABELS: Record<FinanceTransactionFlag, string> = {
  transfer: 'Transfer',
  card_payment: 'Card bill payment',
  refund: 'Refund',
  fee: 'Fee',
  interest: 'Interest',
  fx: 'Foreign currency',
}

/** The flags that move money between the household's own accounts: shown muted, counted in no total. */
export const MUTED_TRANSACTION_FLAGS: readonly FinanceTransactionFlag[] = [
  'transfer',
  'card_payment',
]

/** The longest transaction note, in characters (mirrors express). */
export const TRANSACTION_NOTE_MAX_LENGTH = 500

/** The institutions' labels. */
export const INSTITUTION_LABELS: Record<FinanceInstitution, string> = {
  hdfc: 'HDFC Bank',
  idfc_first: 'IDFC FIRST Bank',
  axis: 'Axis Bank',
  icici: 'ICICI Bank',
  zerodha: 'Zerodha',
  other: 'Other',
}

/** The account kinds' labels. */
export const KIND_LABELS: Record<FinanceAccountKind, string> = {
  savings: 'Savings account',
  credit_card: 'Credit card',
  prepaid: 'Prepaid card',
  broker: 'Broker account',
  loan: 'Loan',
  other: 'Other',
}

/** The statuses' chip labels. */
export const STATUS_LABELS: Record<FinanceStatementStatus, string> = {
  queued: 'Queued',
  parsing: 'Reading',
  imported: 'Imported',
  needs_review: 'Needs review',
  password_needed: 'Password needed',
  unsupported: 'Not supported',
  account_mismatch: 'Wrong account',
  failed: 'Failed',
}

/**
 * The statement format that fits an institution and kind, if a parser exists for it.
 * @param institution - The account's institution.
 * @param kind - The account's kind.
 * @returns The format, or null for an account tracked by hand.
 */
export function statementFormatFor(
  institution: FinanceInstitution,
  kind: FinanceAccountKind
): FinanceStatementFormat | null {
  return (
    FINANCE_STATEMENT_FORMATS.find((format) => {
      const expected = STATEMENT_FORMAT_ACCOUNTS[format]
      return expected.institution === institution && expected.kind === kind
    }) ?? null
  )
}
