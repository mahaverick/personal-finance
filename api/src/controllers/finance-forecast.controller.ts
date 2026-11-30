/**
 * @file The balance forecast handler, behind the finance router's gates.
 */
import { FINANCE_ALERT_TIME_ZONE } from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { tenantPrincipal } from '@/controllers/helpers.controller'
import { getForecast } from '@/services/finance/forecast.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { successResponse } from '@/utilities/response.utilities'
import { forecastQuerySchema } from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance/forecast`.
 */
class FinanceForecastController extends BaseController {
  /**
   * `GET /finance/forecast?days=90`: each savings account's daily balance
   * from its last known balance through today plus the days.
   */
  get = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(forecastQuerySchema, request.query)
    const today = isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE)
    successResponse(response, await getForecast(tenantId, today, query.days))
  })
}

/**
 * The forecast controller the finance router mounts.
 */
export const financeForecastController = new FinanceForecastController()
