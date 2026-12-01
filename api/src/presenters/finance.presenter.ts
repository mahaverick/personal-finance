/**
 * @file The household finance views. An account never carries its sealed
 * statement password: the view says only whether one is saved.
 */
import type { FinanceAccount } from '@/database/models/finance-account.model'
import type { FinanceBudget } from '@/database/models/finance-budget.model'
import type { FinanceCategory } from '@/database/models/finance-category.model'
import type { FinanceExpectedItem } from '@/database/models/finance-expected-item.model'
import type { FinanceMember } from '@/database/models/finance-member.model'
import type { FinanceRule } from '@/database/models/finance-rule.model'
import type { FinanceSettings } from '@/database/models/finance-settings.model'
import type { FinanceSpendTarget } from '@/database/models/finance-spend-target.model'
import type { FinanceStatement } from '@/database/models/finance-statement.model'
import type { FinanceTransaction } from '@/database/models/finance-transaction.model'

/**
 * A person of the household as the API shows them.
 */
export interface FinanceMemberView {
  id: string
  userId: string | null
  displayName: string
  statementNames: string[]
  createdAt: string
  updatedAt: string
}

/**
 * An account as the API shows it.
 */
export interface FinanceAccountView {
  id: string
  institution: FinanceAccount['institution']
  kind: FinanceAccount['kind']
  statementFormat: FinanceAccount['statementFormat']
  name: string
  numberMask: string
  ownerMemberId: string | null
  paysFromAccountId: string | null
  /**
   * Whether the statement-overdue alert reminds the household about it.
   */
  statementRemindersEnabled: boolean
  hasPassword: boolean
  createdAt: string
  updatedAt: string
}

/**
 * Present a member row.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceMember(row: FinanceMember): FinanceMemberView {
  return {
    id: row.id,
    userId: row.userId,
    displayName: row.displayName,
    statementNames: row.statementNames,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * Present an account row, leaving out the sealed password.
 * @param row - The row.
 * @returns The view, with `hasPassword` in place of the password.
 */
export function presentFinanceAccount(row: FinanceAccount): FinanceAccountView {
  return {
    id: row.id,
    institution: row.institution,
    kind: row.kind,
    statementFormat: row.statementFormat,
    name: row.name,
    numberMask: row.numberMask,
    ownerMemberId: row.ownerMemberId,
    paysFromAccountId: row.paysFromAccountId,
    statementRemindersEnabled: row.statementRemindersEnabled,
    hasPassword: row.passwordSealed !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * A statement as the API shows it. The object key and the file's hash stay inside.
 */
export interface FinanceStatementView {
  id: string
  accountId: string
  uploadedByUserId: string | null
  byteSize: number
  status: FinanceStatement['status']
  statusDetail: string | null
  periodStart: string | null
  periodEnd: string | null
  summary: FinanceStatement['summary']
  reconciliation: FinanceStatement['reconciliation']
  parserFormat: FinanceStatement['parserFormat']
  importedCount: number | null
  /**
   * True for a holdings export whose snapshot a later upload for the same
   * account and date replaced; always false for a statement.
   */
  superseded: boolean
  createdAt: string
  updatedAt: string
}

/**
 * Present a statement row, leaving out its object key and hash.
 * @param row - The row.
 * @param isSuperseded - Whether its holdings snapshot was replaced; false for anything else.
 * @returns The view.
 */
export function presentFinanceStatement(
  row: FinanceStatement,
  isSuperseded = false
): FinanceStatementView {
  return {
    id: row.id,
    accountId: row.accountId,
    uploadedByUserId: row.uploadedByUserId,
    byteSize: row.byteSize,
    status: row.status,
    statusDetail: row.statusDetail,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    summary: row.summary,
    reconciliation: row.reconciliation,
    parserFormat: row.parserFormat,
    importedCount: row.importedCount,
    superseded: isSuperseded,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * A transaction as the API shows it. Amounts are integer paise. The
 * fingerprint and the person who last edited it stay inside.
 */
export interface FinanceTransactionView {
  id: string
  accountId: string
  statementId: string
  memberId: string | null
  postedOn: string
  postedAt: string | null
  description: string
  merchant: string
  amountMinor: number
  direction: FinanceTransaction['direction']
  reference: string | null
  balanceMinor: number | null
  isInternational: boolean
  flags: FinanceTransaction['flags']
  transferGroupId: string | null
  notTransfer: boolean
  categoryId: string | null
  categorySource: FinanceTransaction['categorySource']
  note: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Present a transaction row.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceTransaction(row: FinanceTransaction): FinanceTransactionView {
  return {
    id: row.id,
    accountId: row.accountId,
    statementId: row.statementId,
    memberId: row.memberId,
    postedOn: row.postedOn,
    postedAt: row.postedAt,
    description: row.description,
    merchant: row.merchant,
    amountMinor: row.amountMinor,
    direction: row.direction,
    reference: row.reference,
    balanceMinor: row.balanceMinor,
    isInternational: row.isInternational,
    flags: row.flags,
    transferGroupId: row.transferGroupId,
    notTransfer: row.notTransfer,
    categoryId: row.categoryId,
    categorySource: row.categorySource,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * A category as the API shows it.
 */
export interface FinanceCategoryView {
  id: string
  name: string
  parentId: string | null
  kind: FinanceCategory['kind']
  isSystem: boolean
  createdAt: string
}

/**
 * Present a category row.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceCategory(row: FinanceCategory): FinanceCategoryView {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parentId,
    kind: row.kind,
    isSystem: row.isSystem,
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * A rule as the API shows it; who made it stays inside.
 */
export interface FinanceRuleView {
  id: string
  pattern: string
  patternType: FinanceRule['patternType']
  categoryId: string
  priority: number
  source: FinanceRule['source']
  createdAt: string
}

/**
 * Present a rule row.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceRule(row: FinanceRule): FinanceRuleView {
  return {
    id: row.id,
    pattern: row.pattern,
    patternType: row.patternType,
    categoryId: row.categoryId,
    priority: row.priority,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * A budget as the API shows it, without its progress.
 */
export interface FinanceBudgetView {
  id: string
  categoryId: string
  memberId: string | null
  amountMinor: number
  warnPct: number
  createdAt: string
  updatedAt: string
}

/**
 * Present a budget.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceBudget(row: FinanceBudget): FinanceBudgetView {
  return {
    id: row.id,
    categoryId: row.categoryId,
    memberId: row.memberId,
    amountMinor: row.amountMinor,
    warnPct: row.warnPct,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * The alert settings as the API shows them.
 */
export interface FinanceSettingsView {
  largeTransactionMinor: number
  newMerchantMinor: number
  statementOverdueDays: number
  updatedAt: string
}

/**
 * Present the alert settings.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceSettings(row: FinanceSettings): FinanceSettingsView {
  return {
    largeTransactionMinor: row.largeTransactionMinor,
    newMerchantMinor: row.newMerchantMinor,
    statementOverdueDays: row.statementOverdueDays,
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * A spend target as the API shows it, without its progress.
 */
export interface FinanceSpendTargetView {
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

/**
 * Present a spend target.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceSpendTarget(row: FinanceSpendTarget): FinanceSpendTargetView {
  return {
    id: row.id,
    accountId: row.accountId,
    name: row.name,
    amountMinor: row.amountMinor,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    excludedCategoryIds: row.excludedCategoryIds,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * An expected item as the API shows it after a write, without the names and
 * next day the list adds.
 */
export interface FinanceExpectedItemView {
  id: string
  accountId: string
  name: string
  direction: FinanceExpectedItem['direction']
  amountMinor: number
  schedule: FinanceExpectedItem['schedule']
  startsOn: string
  endsOn: string | null
  categoryId: string | null
  matchMerchant: string | null
  source: FinanceExpectedItem['source']
  status: FinanceExpectedItem['status']
  createdAt: string
  updatedAt: string
}

/**
 * Present an expected item.
 * @param row - The row.
 * @returns The view.
 */
export function presentFinanceExpectedItem(row: FinanceExpectedItem): FinanceExpectedItemView {
  return {
    id: row.id,
    accountId: row.accountId,
    name: row.name,
    direction: row.direction,
    amountMinor: row.amountMinor,
    schedule: row.schedule,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    categoryId: row.categoryId,
    matchMerchant: row.matchMerchant,
    source: row.source,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}
