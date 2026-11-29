/**
 * @file The household summary handler, behind the finance router's gates.
 */
import { BaseController } from '@/controllers/base.controller'
import { tenantPrincipal } from '@/controllers/helpers.controller'
import { getFinanceSummary } from '@/services/finance/summary.service'
import { successResponse } from '@/utilities/response.utilities'
import { financeSummarySchema } from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance/summary`.
 */
class FinanceSummaryController extends BaseController {
  /**
   * `GET /finance/summary?from&to`: the household's totals and breakdowns for a range.
   */
  get = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(financeSummarySchema, request.query)
    successResponse(response, await getFinanceSummary(tenantId, query))
  })
}

/**
 * The finance summary controller the finance router mounts.
 */
export const financeSummaryController = new FinanceSummaryController()
