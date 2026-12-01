/**
 * @file The alert settings and overdue statements handlers, behind the
 * finance router's gates.
 */
import { FINANCE_ALERT_TIME_ZONE, SETTINGS_SAVED_MESSAGE } from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { actorFrom, tenantPrincipal } from '@/controllers/helpers.controller'
import { presentFinanceSettings } from '@/presenters/finance.presenter'
import { isAiCategorisationEnabled } from '@/services/finance/ai-categoriser.service'
import { getSettings, updateSettings } from '@/services/finance/settings.service'
import { overdueAccounts } from '@/services/finance/statement-overdue-alert.service'
import { isoDayInZone } from '@/utilities/date-text.utilities'
import { successResponse } from '@/utilities/response.utilities'
import { updateFinanceSettingsSchema } from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance/settings` and
 * `/finance/statements/overdue`.
 */
class FinanceSettingsController extends BaseController {
  /**
   * `GET /finance/settings`: the alert thresholds, and whether AI
   * categorisation is on (for the disclosure the app shows).
   */
  get = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const row = await getSettings(tenantId)
    successResponse(response, {
      aiCategorisationEnabled: isAiCategorisationEnabled(),
      ...presentFinanceSettings(row),
    })
  })

  /**
   * `PATCH /finance/settings`: change any of the thresholds.
   */
  update = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const input = parseBody(updateFinanceSettingsSchema, request.body)
    const row = await updateSettings(actorFrom(request), tenantId, input)
    successResponse(
      response,
      { aiCategorisationEnabled: isAiCategorisationEnabled(), ...presentFinanceSettings(row) },
      SETTINGS_SAVED_MESSAGE
    )
  })

  /**
   * `GET /finance/statements/overdue`: the accounts whose latest statement
   * is older than the rule allows, for the Statements banner.
   */
  overdue = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const today = isoDayInZone(new Date(), FINANCE_ALERT_TIME_ZONE)
    successResponse(response, { accounts: await overdueAccounts(tenantId, today) })
  })
}

/**
 * The finance settings controller the finance router mounts.
 */
export const financeSettingsController = new FinanceSettingsController()
