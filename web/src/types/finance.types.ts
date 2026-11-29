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

/** `GET /finance/settings`: whether merchants may be sent to the AI categoriser. */
export interface FinanceSettings {
  aiCategorisationEnabled: boolean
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
