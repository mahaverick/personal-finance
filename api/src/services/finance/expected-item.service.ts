/**
 * @file Expected items: the editor's writes and the list with each item's next
 * day. An item hits one live savings account of the household; its schedule
 * is validated at the edge and read by `occurrences`.
 */
import {
  EXPECTED_ITEM_ACCOUNT_INVALID_MESSAGE,
  EXPECTED_ITEM_CATEGORY_INVALID_MESSAGE,
  EXPECTED_ITEM_DEFAULT_STATUSES,
  EXPECTED_ITEM_ONCE_OUTSIDE_MESSAGE,
  EXPECTED_ITEM_PERIOD_INVALID_MESSAGE,
  FINANCE_ALERT_TIME_ZONE,
  type ExpectedItemDirection,
  type ExpectedItemSource,
  type ExpectedItemStatus,
} from '@/constants/finance.constants'
import type { FinanceExpectedItem } from '@/database/models/finance-expected-item.model'
import { notFoundError } from '@/errors/not-found-errors'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import {
  FinanceExpectedItemRepository,
  type FinanceExpectedItemChanges,
} from '@/repositories/finance-expected-item.repository'
import { record } from '@/services/audit.service'
import { withTransaction, type DbExecutor } from '@/services/database.service'
import { fieldError } from '@/services/finance/categorisation.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import type { Actor } from '@/types/actor'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { nextOccurrence, type ExpectedItemSchedule } from '@/utilities/finance-schedule.utilities'
import type {
  CreateExpectedItemInput,
  UpdateExpectedItemInput,
} from '@/validators/finance.validators'

const accountRepository = new FinanceAccountRepository()
const categoryRepository = new FinanceCategoryRepository()
const itemRepository = new FinanceExpectedItemRepository()

/**
 * One expected item of the list.
 */
export interface ExpectedItemView {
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
  source: ExpectedItemSource
  status: ExpectedItemStatus
  /** The first day on or after today the item falls on; null when it never does again. */
  nextOn: string | null
}

/**
 * The household's expected items with their next day.
 * @param tenantId - The household.
 * @param status - One status to list; suggested and confirmed items when omitted.
 * @param now - The moment "today" is read at (Asia/Kolkata). Defaults to now.
 * @returns The items by name.
 */
export async function getExpectedItems(
  tenantId: string,
  status?: ExpectedItemStatus,
  now: Date = new Date()
): Promise<{ items: ExpectedItemView[] }> {
  const today = isoDayInZone(now, FINANCE_ALERT_TIME_ZONE)
  const rows = await itemRepository.listLive(
    tenantId,
    status ? [status] : EXPECTED_ITEM_DEFAULT_STATUSES
  )
  return {
    items: rows.map((row) => ({
      id: row.id,
      accountId: row.accountId,
      accountName: row.accountName,
      name: row.name,
      direction: row.direction,
      amountMinor: row.amountMinor,
      schedule: row.schedule,
      startsOn: row.startsOn,
      endsOn: row.endsOn,
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      matchMerchant: row.matchMerchant,
      source: row.source,
      status: row.status,
      nextOn: nextOccurrence(row, today),
    })),
  }
}

/**
 * Check an item's account is a live savings account of the household.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param executor - The transaction.
 * @throws {HttpError} 400 on `accountId` when it is not.
 */
async function assertAccountValid(
  tenantId: string,
  accountId: string,
  executor: DbExecutor
): Promise<void> {
  const account = await accountRepository.findLive(tenantId, accountId, executor)
  if (account?.kind !== 'savings') {
    throw fieldError('accountId', EXPECTED_ITEM_ACCOUNT_INVALID_MESSAGE)
  }
}

/**
 * Check an item's category belongs to the household.
 * @param tenantId - The household.
 * @param categoryId - The category.
 * @param executor - The transaction.
 * @throws {HttpError} 400 on `categoryId` when it is not the household's.
 */
async function assertCategoryValid(
  tenantId: string,
  categoryId: string,
  executor: DbExecutor
): Promise<void> {
  const categories = await categoryRepository.listByTenant(tenantId, executor)
  if (!categories.some((row) => row.id === categoryId)) {
    throw fieldError('categoryId', EXPECTED_ITEM_CATEGORY_INVALID_MESSAGE)
  }
}

/**
 * Add an expected item: the person's own, so confirmed.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param input - The validated item.
 * @returns The item as saved.
 * @throws {HttpError} 400 on an account or category not the household's; 404 when the actor is not a member; 403 below editor.
 */
export async function createExpectedItem(
  actor: Actor,
  tenantId: string,
  input: CreateExpectedItemInput
): Promise<FinanceExpectedItem> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    await assertAccountValid(tenantId, input.accountId, tx)
    if (input.categoryId !== null) await assertCategoryValid(tenantId, input.categoryId, tx)
    const created = await itemRepository.insert(
      { ...input, tenantId, source: 'user', status: 'confirmed', createdByUserId: actor.userId },
      tx
    )
    await record(
      {
        action: 'finance.expected_item_created',
        actor,
        access: 'member',
        tenantId,
        targetId: created.id,
        metadata: { accountId: input.accountId },
      },
      tx
    )
    return created
  })
}

/**
 * Change an expected item, including confirming or dismissing a suggestion.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param itemId - The item.
 * @param input - The validated changes.
 * @returns The item as saved.
 * @throws {HttpError} 400 on an account or category not the household's or a period that ends before it starts; 404 when the household has no such live item or the actor is not a member; 403 below editor.
 */
export async function updateExpectedItem(
  actor: Actor,
  tenantId: string,
  itemId: string,
  input: UpdateExpectedItemInput
): Promise<FinanceExpectedItem> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await itemRepository.findLive(tenantId, itemId, tx)
    if (!current) throw notFoundError('financeExpectedItem')
    const startsOn = input.startsOn ?? current.startsOn
    const endsOn = input.endsOn === undefined ? current.endsOn : input.endsOn
    if (endsOn !== null && endsOn < startsOn) {
      throw fieldError('endsOn', EXPECTED_ITEM_PERIOD_INVALID_MESSAGE)
    }
    const schedule = input.schedule ?? current.schedule
    if (
      schedule.kind === 'once' &&
      (schedule.on < startsOn || (endsOn !== null && schedule.on > endsOn))
    ) {
      throw fieldError('schedule', EXPECTED_ITEM_ONCE_OUTSIDE_MESSAGE)
    }
    if (input.accountId !== undefined && input.accountId !== current.accountId) {
      await assertAccountValid(tenantId, input.accountId, tx)
    }
    if (input.categoryId) await assertCategoryValid(tenantId, input.categoryId, tx)
    const changes: FinanceExpectedItemChanges = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined)
    )
    const updated = await itemRepository.update(tenantId, itemId, changes, tx)
    if (!updated) throw notFoundError('financeExpectedItem')
    await record(
      {
        action: 'finance.expected_item_updated',
        actor,
        access: 'member',
        tenantId,
        targetId: itemId,
        metadata: { changed: Object.keys(changes) },
      },
      tx
    )
    return updated
  })
}

/**
 * Remove an expected item (soft delete).
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param itemId - The item.
 * @throws {HttpError} 404 when the household has no such live item or the actor is not a member; 403 below editor.
 */
export async function deleteExpectedItem(
  actor: Actor,
  tenantId: string,
  itemId: string
): Promise<void> {
  await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    if (!(await itemRepository.softDelete(tenantId, itemId, tx))) {
      throw notFoundError('financeExpectedItem')
    }
    await record(
      {
        action: 'finance.expected_item_deleted',
        actor,
        access: 'member',
        tenantId,
        targetId: itemId,
        metadata: {},
      },
      tx
    )
  })
}
