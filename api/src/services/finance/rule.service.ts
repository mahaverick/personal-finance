import { USER_RULE_PRIORITY } from '@/constants/finance.constants'
/**
 * @file A household's categorisation rules: the list, a member saving a
 * `contains` rule and removing one. Every rule a person writes goes through
 * `checkedPattern`, the one place a pattern is normalised and limited. After
 * either write the household's undecided and rule-decided rows are read
 * again, without the AI; a category a person set is never touched. A seed
 * rule may be removed too: the household owns its rules, and the seed is not
 * run again.
 */
import type { FinanceRule } from '@/database/models/finance-rule.model'
import { notFoundError } from '@/errors/not-found-errors'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import { FinanceRuleRepository } from '@/repositories/finance-rule.repository'
import { record } from '@/services/audit.service'
import { withTransaction } from '@/services/database.service'
import {
  categoriseTransactionsQuietly,
  checkedPattern,
} from '@/services/finance/categorisation.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import type { Actor } from '@/types/actor'
import type { CreateFinanceRuleInput } from '@/validators/finance.validators'

const ruleRepository = new FinanceRuleRepository()
const categoryRepository = new FinanceCategoryRepository()

/**
 * The household's rules in the order they are tried.
 * @param tenantId - The household.
 * @returns The rules.
 */
export async function listRules(tenantId: string): Promise<FinanceRule[]> {
  return ruleRepository.listInOrder(tenantId)
}

/**
 * Save a `contains` rule and apply it to the household's rows that no person categorised.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param input - The validated rule.
 * @returns The rule as saved.
 * @throws {HttpError} 400 on `pattern`; 404 when the actor is not a member or the category is not the household's; 403 below editor.
 */
export async function createRule(
  actor: Actor,
  tenantId: string,
  input: CreateFinanceRuleInput
): Promise<FinanceRule> {
  const saved = await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const pattern = checkedPattern('contains', input.pattern, 'user')
    if (!(await categoryRepository.findById(tenantId, input.categoryId, tx))) {
      throw notFoundError('financeCategory')
    }
    const row = await ruleRepository.upsert(
      {
        tenantId,
        pattern,
        patternType: 'contains',
        categoryId: input.categoryId,
        priority: USER_RULE_PRIORITY,
        createdByUserId: actor.userId,
        source: 'user',
      },
      tx
    )
    await record(
      {
        action: 'finance.rule_created',
        actor,
        access: 'member',
        tenantId,
        targetId: row.id,
        metadata: { categoryId: input.categoryId },
      },
      tx
    )
    return row
  })
  await categoriseTransactionsQuietly(tenantId, undefined, { useAi: false })
  return saved
}

/**
 * Remove a rule and decide again the rows it had categorised.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param ruleId - The rule.
 * @throws {HttpError} 404 when the actor is not a member or the household has no such rule; 403 below editor.
 */
export async function deleteRule(actor: Actor, tenantId: string, ruleId: string): Promise<void> {
  await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const removed = await ruleRepository.deleteById(tenantId, ruleId, tx)
    if (!removed) throw notFoundError('financeRule')
    await record(
      {
        action: 'finance.rule_deleted',
        actor,
        access: 'member',
        tenantId,
        targetId: ruleId,
        metadata: { source: removed.source },
      },
      tx
    )
  })
  await categoriseTransactionsQuietly(tenantId, undefined, { useAi: false })
}
