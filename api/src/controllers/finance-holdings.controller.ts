/**
 * @file The household holdings handler, behind the finance router's gates.
 */
import { BaseController } from '@/controllers/base.controller'
import { tenantPrincipal } from '@/controllers/helpers.controller'
import { getHoldings } from '@/services/finance/holdings.service'
import { successResponse } from '@/utilities/response.utilities'
import { holdingsQuerySchema } from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance/holdings`.
 */
class FinanceHoldingsController extends BaseController {
  /**
   * `GET /finance/holdings?asOf&memberId`: the household's merged holdings.
   */
  get = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(holdingsQuerySchema, request.query)
    successResponse(response, await getHoldings(tenantId, query))
  })
}

/**
 * The finance holdings controller the finance router mounts.
 */
export const financeHoldingsController = new FinanceHoldingsController()
