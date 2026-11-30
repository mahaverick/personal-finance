/**
 * @file The monthly budget handlers, behind the finance router's gates.
 */
import { BUDGET_SAVED_MESSAGE } from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { actorFrom, tenantPrincipal } from '@/controllers/helpers.controller'
import { presentFinanceBudget } from '@/presenters/finance.presenter'
import {
  createBudget,
  deleteBudget,
  getBudgetAverage,
  getBudgets,
  updateBudget,
} from '@/services/finance/budget.service'
import { successResponse } from '@/utilities/response.utilities'
import {
  budgetAverageQuerySchema,
  budgetsQuerySchema,
  createBudgetSchema,
  updateBudgetSchema,
} from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'
import { parseIdParameter } from '@/validators/platform.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance/budgets`.
 */
class FinanceBudgetController extends BaseController {
  /**
   * `GET /finance/budgets?month=YYYY-MM`: each budget's progress in the month.
   */
  list = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(budgetsQuerySchema, request.query)
    successResponse(response, await getBudgets(tenantId, query.month))
  })

  /**
   * `GET /finance/budgets/average?categoryId=&memberId=&month=YYYY-MM`: the
   * three-month average a new budget would start from.
   */
  average = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(budgetAverageQuerySchema, request.query)
    successResponse(response, await getBudgetAverage(tenantId, query))
  })

  /**
   * `POST /finance/budgets`: set a budget.
   */
  create = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const input = parseBody(createBudgetSchema, request.body)
    const budget = await createBudget(actorFrom(request), tenantId, input)
    successResponse(response, presentFinanceBudget(budget), BUDGET_SAVED_MESSAGE, 201)
  })

  /**
   * `PATCH /finance/budgets/:id`: change a budget's amount or warning percentage.
   */
  update = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const budgetId = parseIdParameter(request.params.id, 'financeBudget')
    const input = parseBody(updateBudgetSchema, request.body)
    const budget = await updateBudget(actorFrom(request), tenantId, budgetId, input)
    successResponse(response, presentFinanceBudget(budget), BUDGET_SAVED_MESSAGE)
  })

  /**
   * `DELETE /finance/budgets/:id`: remove a budget (soft delete), answering 204.
   */
  remove = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const budgetId = parseIdParameter(request.params.id, 'financeBudget')
    await deleteBudget(actorFrom(request), tenantId, budgetId)
    response.status(204).end()
  })
}

/**
 * The finance budget controller the finance router mounts.
 */
export const financeBudgetController = new FinanceBudgetController()
