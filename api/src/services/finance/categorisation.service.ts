/**
 * @file Gives each imported transaction a category. A transfer-flagged line
 * is always Transfers; a fee or interest line takes its charge category; the
 * household's rules decide the rest in priority order (a person's rules
 * before the seed's); and what no rule knows goes to the AI by merchant name
 * only. A category a person set is never changed. The household is seeded
 * with its categories and rules on first finance access, once, under a lock.
 */
import { getEnv } from '@/configs/env.config'
import {
  AI_BATCH_SIZE,
  AI_DECISION_TTL_DAYS,
  AI_CONFIDENCE_THRESHOLD,
  CATEGORY_INVALID_MESSAGE,
  SEED_RULE_PRIORITY_BASE,
  USER_RULE_PRIORITY,
} from '@/constants/finance.constants'
import {
  DEFAULT_CATEGORIES,
  FEES_CATEGORY,
  INTEREST_INCOME_CATEGORY,
  TRANSFERS_CATEGORY,
} from '@/data/finance-default-categories'
import { DEFAULT_RULES } from '@/data/finance-default-rules'
import type { FinanceCategory } from '@/database/models/finance-category.model'
import type { FinanceTransaction } from '@/database/models/finance-transaction.model'
import { HttpError } from '@/errors/http-error'
import { notFoundError } from '@/errors/not-found-errors'
import { FinanceAiDecisionRepository } from '@/repositories/finance-ai-decision.repository'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import { FinanceRuleRepository } from '@/repositories/finance-rule.repository'
import {
  FinanceTransactionRepository,
  type CategorisationRow,
} from '@/repositories/finance-transaction.repository'
import { record } from '@/services/audit.service'
import { withTransaction, type DbTransaction } from '@/services/database.service'
import { suggestCategories } from '@/services/finance/ai-categoriser.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import { logger } from '@/services/logger.service'
import type { Actor } from '@/types/actor'
import { isMatchingRule, rulePatternProblem } from '@/utilities/finance-rule.utilities'
import { isPersonToPersonLine, normaliseMerchant } from '@/utilities/finance-transaction.utilities'
import { VALIDATION_FAILED_MESSAGE } from '@/validators/parse.validators'

const categoryRepository = new FinanceCategoryRepository()
const ruleRepository = new FinanceRuleRepository()
const decisionRepository = new FinanceAiDecisionRepository()
const transactionRepository = new FinanceTransactionRepository()

/**
 * How many transactions a categorisation pass decided.
 */
export interface CategorisationResult {
  byRule: number
  byAi: number
  left: number
}

/**
 * Options of a categorisation pass.
 */
export interface CategoriseOptions {
  /**
   * Whether merchants no rule or earlier answer knows may be sent to the AI. Defaults to true. An answer remembered from an earlier pass is applied either way.
   */
  useAi?: boolean
}

/**
 * Give a household its categories and rules if it has none. Safe to call on
 * every request and from two requests at once: the second waits for the
 * first's lock, finds the categories, and writes nothing.
 * @param tenantId - The household.
 */
export async function ensureFinanceSeeded(tenantId: string): Promise<void> {
  if (await categoryRepository.hasAny(tenantId)) return
  await withTransaction(async (tx) => {
    await categoryRepository.lockSeeding(tenantId, tx)
    if (await categoryRepository.hasAny(tenantId, tx)) return
    const categories = await categoryRepository.insertMany(
      DEFAULT_CATEGORIES.map((entry) => ({
        tenantId,
        name: entry.name,
        kind: entry.kind,
        isSystem: true,
      })),
      tx
    )
    const idByName = new Map(categories.map((entry) => [entry.name, entry.id]))
    await ruleRepository.insertMany(
      DEFAULT_RULES.map((entry, index) => ({
        tenantId,
        pattern: entry.pattern,
        patternType: entry.patternType,
        categoryId: idByName.get(entry.category) ?? '',
        priority: SEED_RULE_PRIORITY_BASE + index,
        source: 'seed' as const,
      })),
      tx
    )
  })
}

/**
 * The household's categories as the passes read them.
 */
interface CategoryIndex {
  byName: Map<string, FinanceCategory>
  transfersId: string
  transferKindIds: Set<string>
}

/**
 * Index the household's categories.
 * @param categories - Every category of the household.
 * @returns The index.
 */
function indexCategories(categories: FinanceCategory[]): CategoryIndex {
  const byName = new Map(categories.map((entry) => [entry.name, entry]))
  return {
    byName,
    transfersId: byName.get(TRANSFERS_CATEGORY)?.id ?? '',
    transferKindIds: new Set(
      categories.filter((entry) => entry.kind === 'transfer').map((entry) => entry.id)
    ),
  }
}

/**
 * The category a row takes without a rule or the AI: Transfers for a
 * transfer, the charge category for a fee or interest line.
 * @param row - The row.
 * @param index - The household's categories.
 * @returns The category id, or undefined.
 */
function flagCategoryId(row: CategorisationRow, index: CategoryIndex): string | undefined {
  if (row.flags.includes('transfer')) return index.transfersId
  const fee = row.flags.includes('fee')
  const interest = row.flags.includes('interest')
  if (!fee && !interest) return undefined
  const name =
    interest && !fee && row.direction === 'credit' ? INTEREST_INCOME_CATEGORY : FEES_CATEGORY
  return index.byName.get(name)?.id
}

/**
 * Apply an update per category and count the rows that changed.
 * @param tenantId - The household.
 * @param byCategory - The row ids for each category id.
 * @param source - Who chose the category.
 * @param isOnlyUncategorised - Skip a row that gained a category meanwhile.
 * @returns How many rows changed.
 */
async function applyGroups(
  tenantId: string,
  byCategory: Map<string, string[]>,
  source: 'rule' | 'ai',
  isOnlyUncategorised: boolean
): Promise<number> {
  let changed = 0
  for (const [categoryId, ids] of byCategory) {
    changed += await transactionRepository.applyCategory(tenantId, ids, {
      categoryId,
      source,
      onlyUncategorised: isOnlyUncategorised,
    })
  }
  return changed
}

/**
 * Add a value to the list a map holds for a key.
 * @param map - The map.
 * @param key - The key.
 * @param value - The value.
 */
function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

const DAY_MS = 86_400_000

/**
 * Apply what the AI said before about these rows' merchants, and pick the
 * merchants worth asking about now: those with no decision, or only a
 * refusal older than 30 days.
 * @param tenantId - The household.
 * @param rowsByMerchant - The uncategorised rows of each merchant.
 * @param allowed - The category ids by name the AI may choose.
 * @returns How many rows a remembered answer categorised, and the merchants to ask about.
 */
async function applyRemembered(
  tenantId: string,
  rowsByMerchant: Map<string, string[]>,
  allowed: Map<string, string>
): Promise<{ applied: number; toAsk: string[] }> {
  const decisions = await decisionRepository.listByMerchants(tenantId, [...rowsByMerchant.keys()])
  const decisionByMerchant = new Map(decisions.map((entry) => [entry.merchant, entry]))
  const allowedIds = new Set(allowed.values())
  const oldest = Date.now() - AI_DECISION_TTL_DAYS * DAY_MS
  const byCategory = new Map<string, string[]>()
  const toAsk: string[] = []
  for (const [merchant, ids] of rowsByMerchant) {
    const known = decisionByMerchant.get(merchant)
    if (known?.categoryId && allowedIds.has(known.categoryId)) {
      byCategory.set(known.categoryId, [...(byCategory.get(known.categoryId) ?? []), ...ids])
    } else if (known === undefined || known.decidedAt.getTime() < oldest) {
      toAsk.push(merchant)
    }
  }
  return { applied: await applyGroups(tenantId, byCategory, 'ai', true), toAsk }
}

/**
 * Categorise the merchants no rule knew. A remembered answer is applied
 * without a request. With `useAi`, up to the per-pass ceiling of the rest
 * are sent, never a merchant whose line looks like a payment to a person
 * (`isPersonToPersonLine`), 50 to a request, and every answer or refusal is remembered so
 * the merchant is not sent again for 30 days. A failed request ends the AI
 * step and remembers nothing for its batch.
 * @param tenantId - The household.
 * @param candidates - The rows still without a category.
 * @param index - The household's categories.
 * @param isAiAllowed - Whether this pass may send merchants out.
 * @returns How many rows were categorised.
 */
async function categoriseByAi(
  tenantId: string,
  candidates: CategorisationRow[],
  index: CategoryIndex,
  isAiAllowed: boolean
): Promise<number> {
  const allowed = new Map(
    [...index.byName.values()]
      .filter((entry) => entry.kind !== 'transfer')
      .map((entry) => [entry.name, entry.id])
  )
  const rowsByMerchant = new Map<string, string[]>()
  for (const row of candidates) push(rowsByMerchant, row.merchant, row.id)
  const remembered = await applyRemembered(tenantId, rowsByMerchant, allowed)
  let changed = remembered.applied
  if (!isAiAllowed) return changed
  const env = getEnv()
  // A person's name and remark never leave; such a merchant waits for a rule or a person.
  const personal = new Set(
    candidates.filter((row) => isPersonToPersonLine(row.description)).map((row) => row.merchant)
  )
  const merchants = remembered.toAsk
    .filter((merchant) => !personal.has(merchant))
    .slice(0, env.FINANCE_AI_MAX_MERCHANTS_PER_PASS)
  const categoryNames = [...allowed.keys()]
  for (let start = 0; start < merchants.length; start += AI_BATCH_SIZE) {
    const batch = merchants.slice(start, start + AI_BATCH_SIZE)
    let answers: Awaited<ReturnType<typeof suggestCategories>>
    try {
      answers = await suggestCategories(batch, categoryNames)
    } catch (error) {
      logger.error('AI categorisation failed; the merchants stay uncategorised', {
        error,
        tenantId,
      })
      return changed
    }
    const byCategory = new Map<string, string[]>()
    const chosen = new Map<string, string>()
    for (const answer of answers) {
      const categoryId = allowed.get(answer.category)
      if (categoryId === undefined || !(answer.confidence >= AI_CONFIDENCE_THRESHOLD)) continue
      chosen.set(answer.merchant, categoryId)
      for (const id of rowsByMerchant.get(answer.merchant) ?? []) push(byCategory, categoryId, id)
    }
    changed += await applyGroups(tenantId, byCategory, 'ai', true)
    await decisionRepository.upsertMany(
      tenantId,
      batch.map((merchant) => ({ merchant, categoryId: chosen.get(merchant) ?? null })),
      env.ANTHROPIC_MODEL
    )
  }
  return changed
}

/**
 * Categorise a household's transactions: the given rows, or every row a
 * person did not categorise. Rows that are already decided and still right
 * are left as they are; a rule row whose rule changed is decided again, and
 * a row whose transfer flag changed moves into or out of Transfers.
 * @param tenantId - The household.
 * @param transactionIds - The rows to decide, or undefined for all.
 * @param options - Whether to use the AI.
 * @returns How many rows a rule and the AI categorised, and how many are still without a category.
 */
export async function categoriseTransactions(
  tenantId: string,
  transactionIds?: string[],
  options: CategoriseOptions = {}
): Promise<CategorisationResult> {
  await ensureFinanceSeeded(tenantId)
  const [categories, rules, rows] = await Promise.all([
    categoryRepository.listByTenant(tenantId),
    ruleRepository.listInOrder(tenantId),
    transactionRepository.listForCategorising(tenantId, transactionIds),
  ])
  const index = indexCategories(categories)
  const byRule = new Map<string, string[]>()
  const cleared: string[] = []
  const candidates: CategorisationRow[] = []
  for (const row of rows) {
    const target =
      flagCategoryId(row, index) ??
      rules.find((rule) => isMatchingRule(rule, row.merchant))?.categoryId
    if (target !== undefined) {
      if (target !== row.categoryId || row.categorySource !== 'rule') push(byRule, target, row.id)
      continue
    }
    const isAiChoiceKept =
      row.categorySource === 'ai' &&
      row.categoryId !== null &&
      !index.transferKindIds.has(row.categoryId)
    if (isAiChoiceKept) continue
    if (row.categoryId !== null) cleared.push(row.id)
    candidates.push(row)
  }
  if (cleared.length > 0) {
    await transactionRepository.applyCategory(tenantId, cleared, { categoryId: null, source: null })
  }
  const decidedByRule = await applyGroups(tenantId, byRule, 'rule', false)
  const decidedByAi =
    candidates.length === 0
      ? 0
      : await categoriseByAi(tenantId, candidates, index, options.useAi !== false)
  return {
    byRule: decidedByRule,
    byAi: decidedByAi,
    left: candidates.length - decidedByAi,
  }
}

/**
 * Run `categoriseTransactions` after a change that already committed, and
 * never throw: a failed pass is logged without amounts or descriptions and
 * the next pass decides again.
 * @param tenantId - The household.
 * @param transactionIds - The rows just stored, or undefined for every undecided row.
 * @param options - Whether to use the AI.
 */
export async function categoriseTransactionsQuietly(
  tenantId: string,
  transactionIds?: string[],
  options: CategoriseOptions = {}
): Promise<void> {
  try {
    await categoriseTransactions(tenantId, transactionIds, options)
  } catch (error) {
    logger.error('Categorisation failed; the next pass decides again', { error, tenantId })
  }
}

/**
 * The 400 for one field the household cannot accept.
 * @param field - The body field.
 * @param message - What to fix.
 * @returns The error.
 */
export function fieldError(field: string, message: string): HttpError {
  return new HttpError(VALIDATION_FAILED_MESSAGE, 400, undefined, { [field]: [message] })
}

/**
 * A rule pattern as stored. It is refused when `rulePatternProblem` finds
 * fault, which is every regular expression from a person or an agent. A
 * `contains` text is stored the way a merchant is (uppercased, separators
 * read as spaces, spaces collapsed), so it matches the merchants it names.
 * @param patternType - How the pattern is read.
 * @param pattern - What the person typed.
 * @param source - Who is writing the rule.
 * @returns The pattern to store.
 * @throws {HttpError} 400 on `pattern`.
 */
export function checkedPattern(
  patternType: 'contains' | 'regex',
  pattern: string,
  source: 'user' | 'agent'
): string {
  const text = pattern.trim()
  const problem = rulePatternProblem(patternType, text, source)
  if (problem !== null) throw fieldError('pattern', problem)
  return normaliseMerchant(text)
}

/**
 * The writes of `recategorise` inside a transaction the caller holds, after
 * the caller has run `lockWriter` and `ensureFinanceSeeded` and checked the
 * pattern with `checkedPattern`. Writes no audit row: the caller records one.
 * @param tx - The caller's transaction.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param transactionId - The transaction.
 * @param categoryId - The category, one of the household's.
 * @param pattern - The checked rule pattern, or undefined for no rule.
 * @returns The transaction as saved.
 * @throws {HttpError} 404 when the household has no such transaction; 400 for another household's category.
 */
export async function recategoriseIn(
  tx: DbTransaction,
  actor: Actor,
  tenantId: string,
  transactionId: string,
  categoryId: string,
  pattern: string | undefined
): Promise<FinanceTransaction> {
  const target = await categoryRepository.findById(tenantId, categoryId, tx)
  if (!target) throw fieldError('categoryId', CATEGORY_INVALID_MESSAGE)
  const row = await transactionRepository.setUserCategory(
    tenantId,
    transactionId,
    categoryId,
    actor.userId,
    tx
  )
  if (!row) throw notFoundError('financeTransaction')
  if (pattern !== undefined) {
    await ruleRepository.upsert(
      {
        tenantId,
        pattern,
        patternType: 'contains',
        categoryId,
        priority: USER_RULE_PRIORITY,
        createdByUserId: actor.userId,
        source: 'user',
      },
      tx
    )
  }
  return row
}

/**
 * Set a transaction's category by hand. The choice outranks every rule and
 * the AI and survives every later pass. With `createRule`, the pattern also
 * becomes the person's rule for the household, tried before the seed's, and
 * the household's undecided rows are read against it (without the AI).
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param transactionId - The transaction.
 * @param categoryId - The category, one of the household's.
 * @param options - Whether to also save a rule.
 * @param options.createRule - The text the merchant name contains.
 * @param options.createRule.pattern - The text.
 * @returns The transaction as saved.
 * @throws {HttpError} 404 when the actor is not a member or the household has no such transaction; 403 below editor; 400 for another household's category or a bad pattern.
 */
export async function recategorise(
  actor: Actor,
  tenantId: string,
  transactionId: string,
  categoryId: string,
  options: { createRule?: { pattern: string } } = {}
): Promise<FinanceTransaction> {
  // Authorise before anything else: a caller with no access seeds and learns nothing.
  await withTransaction((tx) => lockWriter(actor, tenantId, tx))
  const pattern =
    options.createRule === undefined
      ? undefined
      : checkedPattern('contains', options.createRule.pattern, 'user')
  await ensureFinanceSeeded(tenantId)
  const saved = await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const row = await recategoriseIn(tx, actor, tenantId, transactionId, categoryId, pattern)
    await record(
      {
        action: 'finance.transaction_recategorised',
        actor,
        access: 'member',
        tenantId,
        targetId: transactionId,
        metadata: { categoryId, ruleCreated: pattern !== undefined },
      },
      tx
    )
    return row
  })
  if (pattern !== undefined)
    await categoriseTransactionsQuietly(tenantId, undefined, { useAi: false })
  return saved
}
