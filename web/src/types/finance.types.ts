import type {
  FinanceAccountKind,
  FinanceInstitution,
  FinanceStatementFormat,
  FinanceStatementStatus,
  FinanceTransactionDirection,
  FinanceTransactionFlag,
} from '@/constants/finance'

/** A person of the household, as `GET /finance/members` lists them. */
export interface FinanceMember {
  id: string
  userId: string | null
  displayName: string
  /** The names their statements print, uppercase. */
  statementNames: string[]
  createdAt: string
  updatedAt: string
}

/**
 * An account. The statement password never comes back: `hasPassword` says only
 * whether one is saved.
 */
export interface FinanceAccount {
  id: string
  institution: FinanceInstitution
  kind: FinanceAccountKind
  statementFormat: FinanceStatementFormat | null
  name: string
  /** The last four digits of the number. */
  numberMask: string
  /** The person who owns it, or null for a joint account. */
  ownerMemberId: string | null
  /** For a credit card, the savings account its bill is paid from. */
  paysFromAccountId: string | null
  /** Whether the household is reminded when its statements fall behind (savings accounts and cards). */
  statementRemindersEnabled: boolean
  hasPassword: boolean
  createdAt: string
  updatedAt: string
}

/** One uploaded statement. `statusDetail` is the text to show a person. */
export interface FinanceStatement {
  id: string
  accountId: string
  uploadedByUserId: string | null
  byteSize: number
  status: FinanceStatementStatus
  statusDetail: string | null
  periodStart: string | null
  periodEnd: string | null
  importedCount: number | null
  /** A later upload for the same account and date replaced this holdings snapshot. */
  superseded: boolean
  createdAt: string
  updatedAt: string
}

/** What an upload answers: the statement, and whether the same file was already imported (HTTP 200 rather than 201). */
export interface UploadedStatement extends FinanceStatement {
  duplicate: boolean
}

/** Money in or out of an account, as `GET /finance/transactions` lists it. Amounts are integer paise. */
export interface FinanceTransaction {
  id: string
  accountId: string
  statementId: string
  memberId: string | null
  postedOn: string
  postedAt: string | null
  description: string
  merchant: string
  amountMinor: number
  direction: FinanceTransactionDirection
  reference: string | null
  balanceMinor: number | null
  isInternational: boolean
  flags: FinanceTransactionFlag[]
  transferGroupId: string | null
  /** A person said this line is not a transfer; it is never paired again. */
  notTransfer: boolean
  categoryId: string | null
  categorySource: 'rule' | 'ai' | 'user' | null
  note: string | null
  createdAt: string
  updatedAt: string
}

/** A category, as `GET /finance/categories` lists it. */
export interface FinanceCategory {
  id: string
  name: string
  parentId: string | null
  kind: 'spend' | 'income' | 'transfer'
  isSystem: boolean
  createdAt: string
}

/** Spending in one category; a null category is the uncategorised lines. */
export interface FinanceCategorySpend {
  categoryId: string | null
  name: string | null
  amountMinor: number
}

/** One person's totals; a null person is the joint lines. */
export interface FinanceMemberTotals {
  memberId: string | null
  name: string | null
  spendMinor: number
  incomeMinor: number
}

/** One calendar month's totals, `YYYY-MM`. */
export interface FinanceMonthTotals {
  month: string
  spendMinor: number
  incomeMinor: number
}

/** Spending at one merchant. */
export interface FinanceMerchantSpend {
  merchant: string
  amountMinor: number
  count: number
}

/** `GET /finance/settings`: whether merchants may be sent to the AI categoriser, and the household's alert thresholds (amounts in paise). */
export interface FinanceSettings {
  aiCategorisationEnabled: boolean
  /** A payment of at least this much raises an unusual-payment alert. */
  largeTransactionMinor: number
  /** A payment of at least this much to a merchant not seen in a year raises a notice. */
  newMerchantMinor: number
  /** Days after a statement ends before a non-card account counts as overdue (20 to 120). */
  statementOverdueDays: number
  updatedAt: string
}

/** What `PATCH /finance/settings` takes: only the fields that changed. */
export type FinanceSettingsChanges = Partial<
  Pick<FinanceSettings, 'largeTransactionMinor' | 'newMerchantMinor' | 'statementOverdueDays'>
>

/** One account whose newest statement is older than it should be (`GET /finance/statements/overdue`). */
export interface OverdueAccount {
  accountId: string
  name: string
  kind: string
  /** The day the newest statement ends, `YYYY-MM-DD`. */
  latestPeriodEnd: string
  /** The first day it counted as overdue. */
  dueSince: string
}

/** `GET /finance/summary`: totals and breakdowns over a range, every amount in paise. */
export interface FinanceSummary {
  incomeMinor: number
  spendMinor: number
  savingsMinor: number
  interestAndFeesMinor: number
  byCategory: FinanceCategorySpend[]
  byMember: FinanceMemberTotals[]
  byAccount: {
    accountId: string
    name: string
    kind: string
    spendMinor: number
    incomeMinor: number
  }[]
  byMonth: FinanceMonthTotals[]
  topMerchants: FinanceMerchantSpend[]
}

/** Invested, current and gain for a group of holdings, in paise. */
export interface HoldingsTotals {
  investedMinor: number
  presentMinor: number
  pnlMinor: number
  pnlPct: number
}

/** One account's share of a merged holding. */
export interface HoldingPart {
  accountId: string
  ownerMemberId: string | null
  /** A decimal string. */
  quantity: string
  investedMinor: number
  presentMinor: number
}

/** One holding, merged across the accounts that hold the same ISIN. Quantities are decimal strings. */
export interface Holding {
  isin: string
  symbol: string
  assetClass: 'equity' | 'mutual_fund'
  sector: string | null
  instrumentType: string | null
  quantity: string
  quantityLongTerm: string | null
  quantityPledged: string
  quantityDiscrepant: string
  averagePriceMinor: number
  lastPriceMinor: number
  investedMinor: number
  presentMinor: number
  pnlMinor: number
  pnlPct: number
  /** Share of the view's total; the shares sum to 100. */
  sharePct: number
  parts: HoldingPart[]
}

/** One broker account's snapshot in a holdings view. */
export interface HoldingsAccount {
  accountId: string
  name: string
  ownerMemberId: string | null
  ownerName: string | null
  asOf: string
  /** The snapshot is over 45 days old. */
  stale: boolean
  /** The export did not add up to its own totals. */
  needsReview: boolean
  /** The size of the largest difference, in paise; 0 unless `needsReview`. */
  mismatchMinor: number
}

/** `GET /finance/holdings`. */
export interface HoldingsView {
  asOf: string | null
  /** Snapshot dates to pick from, newest first. */
  dates: string[]
  accounts: HoldingsAccount[]
  totals: { equity: HoldingsTotals; mutual_funds: HoldingsTotals; total: HoldingsTotals }
  rows: Holding[]
}

/** One account's statement coverage in `GET /finance/budgets`. */
export interface BudgetDataThrough {
  accountId: string
  name: string
  /** The day its newest imported statement ends; null when none is imported. */
  periodEnd: string | null
}

/** One budget with the month's progress. */
export interface Budget {
  id: string
  categoryId: string
  categoryName: string
  memberId: string | null
  memberName: string | null
  amountMinor: number
  warnPct: number
  spentMinor: number
  remainingMinor: number
  /** Rounded to one decimal, for display only. */
  pct: number
  /** What a steady pace would have spent by today; null outside the current month. */
  expectedByTodayMinor: number | null
  threeMonthAverageMinor: number
}

/** `GET /finance/budgets?month=`. */
export interface BudgetsOverview {
  month: string
  dataThrough: BudgetDataThrough[]
  /** Accounts with no statement reaching the month's first day. */
  uncoveredAccountIds: string[]
  /** Accounts whose newest statement ends inside the month, before its last day (or today). */
  partialAccountIds: string[]
  budgets: Budget[]
}

/** What a budget create or update returns. */
export interface BudgetRecord {
  id: string
  categoryId: string
  memberId: string | null
  amountMinor: number
  warnPct: number
  createdAt: string
  updatedAt: string
}

/** Where a spend target stands. */
export type SpendTargetStatus = 'not_started' | 'on_track' | 'behind' | 'reached' | 'ended_short'

/** One spend target with its progress. */
export interface SpendTarget {
  id: string
  name: string
  accountId: string
  accountName: string
  /** The account's kind, such as `credit_card` or `savings`. */
  accountKind: string
  amountMinor: number
  startsOn: string
  endsOn: string
  excludedCategoryIds: string[]
  spentMinor: number
  /** Interest and fees charged in the period. */
  interestMinor: number
  dataThrough: string | null
  remainingMinor: number
  /** Rounded to one decimal, for display only. */
  pct: number
  monthsLeft: number
  /** Null once reached or ended; counted from today. */
  requiredMonthlyMinor: number | null
  /** 0 without statement data in the period. */
  recentMonthlyMinor: number
  /** Counted from the day after `dataThrough`; the status follows it. */
  projectedMinor: number
  status: SpendTargetStatus
  /** False while no imported statement reaches into the period. */
  hasPeriodData: boolean
  /** Ended short while the statement reaching the last day is not imported yet. */
  awaitingFinalStatement: boolean
}

/** `GET /finance/spend-targets`. */
export interface SpendTargetsView {
  targets: SpendTarget[]
}

/** What a spend target create or update returns. */
export interface SpendTargetRecord {
  id: string
  accountId: string
  name: string
  amountMinor: number
  startsOn: string
  endsOn: string
  excludedCategoryIds: string[]
  createdAt: string
  updatedAt: string
}

/** When an expected item happens. `every_n_months` counts from the month of the item's `startsOn`. */
export type ExpectedItemSchedule =
  | { kind: 'monthly'; day: number }
  | { kind: 'every_n_months'; n: number; day: number }
  | { kind: 'yearly'; month: number; day: number }
  | { kind: 'once'; on: string }

/** Which way an expected item moves money. */
export type ExpectedItemDirection = 'outflow' | 'inflow'

/** Whether a person has confirmed an item, or it is only a suggestion or was dismissed. */
export type ExpectedItemStatus = 'suggested' | 'confirmed' | 'dismissed'

/** One row of `GET /finance/expected-items`. */
export interface ExpectedItem {
  id: string
  accountId: string
  accountName: string
  name: string
  direction: ExpectedItemDirection
  amountMinor: number
  schedule: ExpectedItemSchedule
  startsOn: string
  endsOn: string | null
  categoryId: string | null
  categoryName: string | null
  matchMerchant: string | null
  source: 'user' | 'detected'
  status: ExpectedItemStatus
  /** The first occurrence from today on; null when there is none. */
  nextOn: string | null
}

/** `GET /finance/expected-items`. */
export interface ExpectedItemsView {
  items: ExpectedItem[]
}

/** What an expected item create or update returns. */
export interface ExpectedItemRecord {
  id: string
  accountId: string
  name: string
  direction: ExpectedItemDirection
  amountMinor: number
  schedule: ExpectedItemSchedule
  startsOn: string
  endsOn: string | null
  categoryId: string | null
  matchMerchant: string | null
  source: 'user' | 'detected'
  status: ExpectedItemStatus
  createdAt: string
  updatedAt: string
}

/** One dated movement in a forecast. A card bill estimate is a guess, not a statement. */
export interface ForecastEvent {
  on: string
  kind: 'expected' | 'card_bill' | 'card_bill_estimate'
  name: string
  itemId: string | null
  cardAccountId: string | null
  direction: ExpectedItemDirection
  amountMinor: number
  /** The balance right after the event, before that day's everyday spending. */
  balanceAfterMinor: number
}

/** A forecast warning; `amountMinor` is the balance then, below zero. */
export interface ForecastWarning {
  kind: 'below_zero' | 'card_bill_not_covered'
  on: string
  amountMinor: number
  cardAccountId: string | null
}

/** One day of a forecast series. */
export interface ForecastDay {
  on: string
  balanceMinor: number
  balanceWithoutEverydayMinor: number
}

/** One savings account's forecast. */
export interface AccountForecast {
  accountId: string
  name: string
  startBalanceMinor: number
  /** The day of the balance: the account's last statement. */
  startOn: string
  lowestMinor: number
  lowestOn: string
  endMinor: number
  everydayDailyMinor: number
  /** How many of the three months before the balance date's month hold any line (0 to 3); the average divides by it. */
  everydayMonths: number
  days: ForecastDay[]
  events: ForecastEvent[]
  warnings: ForecastWarning[]
}

/** A card whose bill cannot be forecast, and why: no usable paying account, or no statement with a due date and total due. */
export interface UnlinkedCard {
  accountId: string
  name: string
  reason: 'no_paying_account' | 'paying_account_not_savings' | 'no_bill_data'
}

/** `GET /finance/forecast`. */
export interface Forecast {
  today: string
  /** Whether the forecast has income to work from: `suggestions_pending` and `none_confirmed` mean it does not yet. */
  incomeStatus: 'ok' | 'suggestions_pending' | 'none_confirmed'
  accounts: AccountForecast[]
  unlinkedCards: UnlinkedCard[]
  /** Savings accounts with no balance yet; they have no forecast. */
  stale: { accountId: string; name: string; startOn: null }[]
}
