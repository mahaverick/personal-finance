/**
 * @file The expected item handlers, behind the finance router's gates.
 */
import { EXPECTED_ITEM_SAVED_MESSAGE } from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { actorFrom, tenantPrincipal } from '@/controllers/helpers.controller'
import { presentFinanceExpectedItem } from '@/presenters/finance.presenter'
import {
  createExpectedItem,
  deleteExpectedItem,
  getExpectedItems,
  updateExpectedItem,
} from '@/services/finance/expected-item.service'
import { detectRecurringForActor } from '@/services/finance/recurring-detection.service'
import { successResponse } from '@/utilities/response.utilities'
import {
  createExpectedItemSchema,
  expectedItemListSchema,
  updateExpectedItemSchema,
} from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'
import { parseIdParameter } from '@/validators/platform.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance/expected-items`.
 */
class FinanceExpectedItemController extends BaseController {
  /**
   * `GET /finance/expected-items`: the items with their next day.
   */
  list = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(expectedItemListSchema, request.query)
    successResponse(response, await getExpectedItems(tenantId, query.status))
  })

  /**
   * `POST /finance/expected-items`: add an item.
   */
  create = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const input = parseBody(createExpectedItemSchema, request.body)
    const item = await createExpectedItem(actorFrom(request), tenantId, input)
    successResponse(response, presentFinanceExpectedItem(item), EXPECTED_ITEM_SAVED_MESSAGE, 201)
  })

  /**
   * `POST /finance/expected-items/detect`: suggest recurring items from past lines.
   */
  detect = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    successResponse(response, await detectRecurringForActor(actorFrom(request), tenantId))
  })

  /**
   * `PATCH /finance/expected-items/:id`: change an item or its status.
   */
  update = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const itemId = parseIdParameter(request.params.id, 'financeExpectedItem')
    const input = parseBody(updateExpectedItemSchema, request.body)
    const item = await updateExpectedItem(actorFrom(request), tenantId, itemId, input)
    successResponse(response, presentFinanceExpectedItem(item), EXPECTED_ITEM_SAVED_MESSAGE)
  })

  /**
   * `DELETE /finance/expected-items/:id`: remove an item (soft delete), answering 204.
   */
  remove = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const itemId = parseIdParameter(request.params.id, 'financeExpectedItem')
    await deleteExpectedItem(actorFrom(request), tenantId, itemId)
    response.status(204).end()
  })
}

/**
 * The finance expected item controller the finance router mounts.
 */
export const financeExpectedItemController = new FinanceExpectedItemController()
