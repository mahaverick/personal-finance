/**
 * @file The household finance handlers for transactions, categories and
 * rules, behind the finance router's gates. Writes pass the actor; the
 * service re-reads their access under lock. No response carries a
 * fingerprint or the person who made a rule.
 */
import {
  CATEGORY_SAVED_MESSAGE,
  RULE_DELETED_MESSAGE,
  RULE_SAVED_MESSAGE,
  TRANSACTION_SAVED_MESSAGE,
} from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { actorFrom, tenantPrincipal } from '@/controllers/helpers.controller'
import {
  presentFinanceCategory,
  presentFinanceRule,
  presentFinanceTransaction,
} from '@/presenters/finance.presenter'
import { isAiCategorisationEnabled } from '@/services/finance/ai-categoriser.service'
import { createCategory, listCategories } from '@/services/finance/category.service'
import { createRule, deleteRule, listRules } from '@/services/finance/rule.service'
import { listTransactions, updateTransaction } from '@/services/finance/transaction.service'
import { messageResponse, successResponse } from '@/utilities/response.utilities'
import {
  createFinanceCategorySchema,
  createFinanceRuleSchema,
  transactionListSchema,
  updateFinanceTransactionSchema,
} from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'
import { parseIdParameter } from '@/validators/platform.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance` transactions, categories and rules.
 */
class FinanceTransactionController extends BaseController {
  /**
   * `GET /finance/settings`: whether AI categorisation is on, for the disclosure the app shows.
   */
  settings = this.handle((_request, response) => {
    successResponse(response, { aiCategorisationEnabled: isAiCategorisationEnabled() })
  })

  /**
   * `GET /finance/transactions`: one page of the household's transactions.
   */
  list = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(transactionListSchema, request.query)
    const page = await listTransactions(tenantId, query)
    successResponse(response, {
      ...page,
      items: page.items.map((row) => presentFinanceTransaction(row)),
    })
  })

  /**
   * `PATCH /finance/transactions/:id`: set the category (and maybe save a rule), person or note, or say the line is not a transfer.
   */
  update = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const transactionId = parseIdParameter(request.params.id, 'financeTransaction')
    const input = parseBody(updateFinanceTransactionSchema, request.body)
    const row = await updateTransaction(actorFrom(request), tenantId, transactionId, input)
    successResponse(response, presentFinanceTransaction(row), TRANSACTION_SAVED_MESSAGE)
  })

  /**
   * `GET /finance/categories`: the household's categories.
   */
  listCategories = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const categories = await listCategories(tenantId)
    successResponse(
      response,
      categories.map((row) => presentFinanceCategory(row))
    )
  })

  /**
   * `POST /finance/categories`: add a spend or income category.
   */
  createCategory = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const input = parseBody(createFinanceCategorySchema, request.body)
    const row = await createCategory(actorFrom(request), tenantId, input)
    successResponse(response, presentFinanceCategory(row), CATEGORY_SAVED_MESSAGE, 201)
  })

  /**
   * `GET /finance/rules`: the household's rules in the order they are tried.
   */
  listRules = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const rules = await listRules(tenantId)
    successResponse(
      response,
      rules.map((row) => presentFinanceRule(row))
    )
  })

  /**
   * `POST /finance/rules`: save a `contains` rule and apply it to existing rows.
   */
  createRule = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const input = parseBody(createFinanceRuleSchema, request.body)
    const row = await createRule(actorFrom(request), tenantId, input)
    successResponse(response, presentFinanceRule(row), RULE_SAVED_MESSAGE, 201)
  })

  /**
   * `DELETE /finance/rules/:id`: remove a rule and decide its rows again.
   */
  deleteRule = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const ruleId = parseIdParameter(request.params.id, 'financeRule')
    await deleteRule(actorFrom(request), tenantId, ruleId)
    messageResponse(response, RULE_DELETED_MESSAGE)
  })
}

/**
 * The finance transaction controller the finance router mounts.
 */
export const financeTransactionController = new FinanceTransactionController()
