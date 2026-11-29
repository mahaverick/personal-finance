/**
 * @file A household's categories: the list, and a member adding one. A person
 * can add a spend or income category (the transfer category is the seed's),
 * named uniquely in the household and optionally under a parent of it.
 */
import {
  CATEGORY_EXISTS_CODE,
  CATEGORY_EXISTS_MESSAGE,
  PARENT_CATEGORY_INVALID_MESSAGE,
} from '@/constants/finance.constants'
import type { FinanceCategory } from '@/database/models/finance-category.model'
import { HttpError } from '@/errors/http-error'
import { FinanceCategoryRepository } from '@/repositories/finance-category.repository'
import { record } from '@/services/audit.service'
import { withTransaction } from '@/services/database.service'
import { fieldError } from '@/services/finance/categorisation.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import type { Actor } from '@/types/actor'
import type { CreateFinanceCategoryInput } from '@/validators/finance.validators'

const categoryRepository = new FinanceCategoryRepository()

/**
 * The household's categories, by name.
 * @param tenantId - The household.
 * @returns The categories.
 */
export async function listCategories(tenantId: string): Promise<FinanceCategory[]> {
  return categoryRepository.listByTenant(tenantId)
}

/**
 * Add a category.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param input - The validated category.
 * @returns The category as saved.
 * @throws {HttpError} 400 on `parentId` when it is not the household's; 409 `CATEGORY_EXISTS`; 404 when the actor is not a member; 403 below editor.
 */
export async function createCategory(
  actor: Actor,
  tenantId: string,
  input: CreateFinanceCategoryInput
): Promise<FinanceCategory> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const parentId = input.parentId ?? null
    if (parentId !== null && !(await categoryRepository.findById(tenantId, parentId, tx))) {
      throw fieldError('parentId', PARENT_CATEGORY_INVALID_MESSAGE)
    }
    const created = await categoryRepository.insertOne(
      {
        tenantId,
        name: input.name,
        kind: input.kind,
        parentId,
        isSystem: false,
      },
      tx
    )
    if (!created) throw new HttpError(CATEGORY_EXISTS_MESSAGE, 409, CATEGORY_EXISTS_CODE)
    await record(
      {
        action: 'finance.category_created',
        actor,
        access: 'member',
        tenantId,
        targetId: created.id,
        metadata: { kind: input.kind },
      },
      tx
    )
    return created
  })
}
