/**
 * @file The spend target handlers, behind the finance router's gates.
 */
import { SPEND_TARGET_SAVED_MESSAGE } from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { actorFrom, tenantPrincipal } from '@/controllers/helpers.controller'
import { presentFinanceSpendTarget } from '@/presenters/finance.presenter'
import {
  createSpendTarget,
  deleteSpendTarget,
  getSpendTargets,
  updateSpendTarget,
} from '@/services/finance/spend-target.service'
import { successResponse } from '@/utilities/response.utilities'
import { createSpendTargetSchema, updateSpendTargetSchema } from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'
import { parseIdParameter } from '@/validators/platform.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance/spend-targets`.
 */
class FinanceSpendTargetController extends BaseController {
  /**
   * `GET /finance/spend-targets`: each target's progress as of today.
   */
  list = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    successResponse(response, await getSpendTargets(tenantId))
  })

  /**
   * `POST /finance/spend-targets`: set a target.
   */
  create = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const input = parseBody(createSpendTargetSchema, request.body)
    const target = await createSpendTarget(actorFrom(request), tenantId, input)
    successResponse(response, presentFinanceSpendTarget(target), SPEND_TARGET_SAVED_MESSAGE, 201)
  })

  /**
   * `PATCH /finance/spend-targets/:id`: change a target.
   */
  update = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const targetId = parseIdParameter(request.params.id, 'financeSpendTarget')
    const input = parseBody(updateSpendTargetSchema, request.body)
    const target = await updateSpendTarget(actorFrom(request), tenantId, targetId, input)
    successResponse(response, presentFinanceSpendTarget(target), SPEND_TARGET_SAVED_MESSAGE)
  })

  /**
   * `DELETE /finance/spend-targets/:id`: remove a target (soft delete), answering 204.
   */
  remove = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const targetId = parseIdParameter(request.params.id, 'financeSpendTarget')
    await deleteSpendTarget(actorFrom(request), tenantId, targetId)
    response.status(204).end()
  })
}

/**
 * The finance spend target controller the finance router mounts.
 */
export const financeSpendTargetController = new FinanceSpendTargetController()
