/**
 * @file A household's transactions: the list, and a member's edit of a
 * transaction's category, person or note. A category change goes through
 * `recategorise` (which authorises, saves the choice as the person's and may
 * save a rule); the person and note are written here, and one audit row names
 * the fields edited, never the note, description or amount.
 */
import type { FinanceTransaction } from '@/database/models/finance-transaction.model'
import { notFoundError } from '@/errors/not-found-errors'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import { FinanceMemberRepository } from '@/repositories/finance-member.repository'
import { FinanceTransactionRepository } from '@/repositories/finance-transaction.repository'
import { record } from '@/services/audit.service'
import { withTransaction } from '@/services/database.service'
import {
  categoriseTransactionsQuietly,
  checkedPattern,
  ensureFinanceSeeded,
  recategoriseIn,
} from '@/services/finance/categorisation.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import { matchTransfersQuietly } from '@/services/finance/transfer-matching.service'
import type { Actor } from '@/types/actor'
import type { ListPage } from '@/utilities/list-page.utilities'
import type {
  TransactionListQuery,
  UpdateFinanceTransactionInput,
} from '@/validators/finance.validators'

const transactionRepository = new FinanceTransactionRepository()
const categoryRepository = new FinanceCategoryRepository()
const memberRepository = new FinanceMemberRepository()

/**
 * One page of the household's transactions on live accounts.
 * @param tenantId - The household.
 * @param query - The parsed list query.
 * @returns The page.
 * @throws {InvalidCursorError} When the cursor does not verify.
 */
export async function listTransactions(
  tenantId: string,
  query: TransactionListQuery
): Promise<ListPage<FinanceTransaction>> {
  const { filters } = query
  return transactionRepository.list(tenantId, query.params, {
    accountId: filters.accountId,
    memberId: filters.memberId,
    categoryId: filters.categoryId,
    uncategorised: filters.uncategorised,
    flags: filters.flag,
    from: filters.from,
    to: filters.to,
  })
}

/**
 * Edit a transaction's category, person or note, or say it is not a
 * transfer (which also unlinks the other half of its pair), in one transaction: the
 * transaction, category and person must be the household's (a 404 each), and
 * a refusal or a failure anywhere changes nothing. One audit row names the
 * fields that actually changed. A saved rule is then applied to the other
 * rows after commit, without the AI, as are the rows a not-a-transfer edit
 * unlinked; the released partners are then matched again.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param transactionId - The transaction.
 * @param input - The validated edit.
 * @returns The transaction as saved.
 * @throws {HttpError} 404 when the actor is not a member or the household has no such transaction, category or person; 403 below editor; 400 for a bad rule pattern.
 */
export async function updateTransaction(
  actor: Actor,
  tenantId: string,
  transactionId: string,
  input: UpdateFinanceTransactionInput
): Promise<FinanceTransaction> {
  // Authorise before anything else: a caller with no access seeds and learns nothing.
  await withTransaction((tx) => lockWriter(actor, tenantId, tx))
  const { categoryId, memberId } = input
  const pattern =
    input.createRule === undefined
      ? undefined
      : checkedPattern('contains', input.createRule.pattern, 'user')
  await ensureFinanceSeeded(tenantId)
  let unlinked: string[] = []
  const saved = await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    // Unlinking waits for any matching pass, so none re-links the line after.
    if (input.notTransfer === true) await transactionRepository.lockMatching(tenantId, tx)
    const current = await transactionRepository.findById(tenantId, transactionId, tx)
    if (!current) throw notFoundError('financeTransaction')
    if (
      categoryId !== undefined &&
      !(await categoryRepository.findById(tenantId, categoryId, tx))
    ) {
      throw notFoundError('financeCategory')
    }
    if (
      memberId !== undefined &&
      memberId !== null &&
      !(await memberRepository.findById(tenantId, memberId, tx))
    ) {
      throw notFoundError('financeMember')
    }
    const changed = [
      ...(categoryId !== undefined && categoryId !== current.categoryId ? ['categoryId'] : []),
      ...(memberId !== undefined && memberId !== current.memberId ? ['memberId'] : []),
      ...(input.note !== undefined && input.note !== current.note ? ['note'] : []),
      ...(isNewlyNotTransfer(input, current) ? ['notTransfer'] : []),
    ]
    let row = current
    if (isNewlyNotTransfer(input, current)) {
      unlinked = await transactionRepository.markNotTransfer(
        tenantId,
        transactionId,
        current.transferGroupId,
        actor.userId,
        tx
      )
      row = (await transactionRepository.findById(tenantId, transactionId, tx)) ?? row
    }
    if (categoryId !== undefined) {
      row = await recategoriseIn(tx, actor, tenantId, transactionId, categoryId, pattern)
    }
    const edits = {
      ...(memberId === undefined ? {} : { memberId }),
      ...(input.note === undefined ? {} : { note: input.note }),
    }
    if (Object.keys(edits).length > 0) {
      const edited = await transactionRepository.updateEdit(
        tenantId,
        transactionId,
        edits,
        actor.userId,
        tx
      )
      if (!edited) throw notFoundError('financeTransaction')
      row = edited
    }
    if (changed.length > 0 || pattern !== undefined) {
      await record(
        {
          action: 'finance.transaction_updated',
          actor,
          access: 'member',
          tenantId,
          targetId: transactionId,
          metadata: { changed, ruleCreated: pattern !== undefined },
        },
        tx
      )
    }
    return row
  })
  // Released partners may pair with their real match before categories are decided.
  if (unlinked.length > 1) await matchTransfersQuietly(tenantId, unlinked.slice(1))
  if (pattern !== undefined || unlinked.length > 1) {
    await categoriseTransactionsQuietly(tenantId, undefined, { useAi: false })
  } else if (unlinked.length > 0) {
    await categoriseTransactionsQuietly(tenantId, unlinked, { useAi: false })
  }
  if (unlinked.length === 0) return saved
  return (await transactionRepository.findById(tenantId, transactionId)) ?? saved
}

/**
 * Whether an edit says a line counted as a transfer is not one; on any
 * other line `notTransfer` changes nothing.
 * @param input - The validated edit.
 * @param current - The line as stored.
 * @returns True when the line must be unlinked now.
 */
function isNewlyNotTransfer(
  input: UpdateFinanceTransactionInput,
  current: FinanceTransaction
): boolean {
  return input.notTransfer === true && current.flags.includes('transfer')
}
