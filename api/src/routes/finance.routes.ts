/**
 * @file The household finance routes, mounted by the tenant router at
 * `/api/v1/tenants/:slug/finance` (so the path's `:slug` reaches
 * `resolveTenant()` through `mergeParams`). The tenant router's `requireAuth`
 * runs first; every finance route then needs a passkey session
 * (`requireStrongSession`) and a member of the household (`resolveTenant()`,
 * then `requireMembership()`, so staff acting through a platform role and
 * non-members alike get the household's 404). Every write adds the JSON gate
 * and one shared write limiter (the statement upload takes a PDF body in place
 * of the JSON gate); the service re-reads the actor's role. A household's
 * categories and rules are seeded on its first finance request (`seedFinance`).
 */
import { Router } from 'express'
import { RATE_LIMITS } from '@/constants/rate-limit.constants'
import { financeAccountController } from '@/controllers/finance-account.controller'
import { financeBudgetController } from '@/controllers/finance-budget.controller'
import { financeExpectedItemController } from '@/controllers/finance-expected-item.controller'
import { financeForecastController } from '@/controllers/finance-forecast.controller'
import { financeHoldingsController } from '@/controllers/finance-holdings.controller'
import { financeSettingsController } from '@/controllers/finance-settings.controller'
import { financeSpendTargetController } from '@/controllers/finance-spend-target.controller'
import { financeStatementController } from '@/controllers/finance-statement.controller'
import { financeSummaryController } from '@/controllers/finance-summary.controller'
import { financeTransactionController } from '@/controllers/finance-transaction.controller'
import { requireJsonContentType, requireStatementBody } from '@/middlewares/content-type.middleware'
import { seedFinance } from '@/middlewares/finance-seed.middleware'
import { createRateLimiter } from '@/middlewares/rate-limit.middleware'
import { requireStrongSession } from '@/middlewares/strong-session.middleware'
import { requireMembership, resolveTenant } from '@/middlewares/tenant.middleware'

/**
 * Build the finance router.
 * @returns A router for `/tenants/:slug/finance`, every route behind the strong-session and membership gates.
 */
export function createFinanceRouter(): Router {
  const router = Router({ mergeParams: true })
  router.use(requireStrongSession, resolveTenant(), requireMembership(), seedFinance)

  // One instance: separate ones would split the budget on the in-memory fallback.
  const writeLimiter = createRateLimiter(RATE_LIMITS.authenticatedWrite)

  router.get('/members', financeAccountController.listMembers)
  router.patch(
    '/members/:id',
    requireJsonContentType,
    writeLimiter,
    financeAccountController.updateMember
  )

  router.get('/accounts', financeAccountController.listAccounts)
  router.post(
    '/accounts',
    requireJsonContentType,
    writeLimiter,
    financeAccountController.createAccount
  )
  router.patch(
    '/accounts/:id',
    requireJsonContentType,
    writeLimiter,
    financeAccountController.updateAccount
  )
  router.delete(
    '/accounts/:id',
    requireJsonContentType,
    writeLimiter,
    financeAccountController.deleteAccount
  )
  router.put(
    '/accounts/:id/password',
    requireJsonContentType,
    writeLimiter,
    financeAccountController.setPassword
  )

  // The one write that takes a PDF or XLSX, not JSON: requireStatementBody refuses every other content type.
  router.post(
    '/accounts/:accountId/statements',
    writeLimiter,
    requireStatementBody,
    financeStatementController.upload
  )
  router.get('/statements', financeStatementController.list)
  // Before `/statements/:id`, which would read "overdue" as an id.
  router.get('/statements/overdue', financeSettingsController.overdue)
  router.get('/statements/:id', financeStatementController.get)
  router.post(
    '/statements/:id/retry',
    requireJsonContentType,
    writeLimiter,
    financeStatementController.retry
  )
  router.delete(
    '/statements/:id',
    requireJsonContentType,
    writeLimiter,
    financeStatementController.remove
  )

  router.get('/holdings', financeHoldingsController.get)
  router.get('/summary', financeSummaryController.get)
  router.get('/budgets', financeBudgetController.list)
  router.get('/budgets/average', financeBudgetController.average)
  router.post('/budgets', requireJsonContentType, writeLimiter, financeBudgetController.create)
  router.patch('/budgets/:id', requireJsonContentType, writeLimiter, financeBudgetController.update)
  router.delete(
    '/budgets/:id',
    requireJsonContentType,
    writeLimiter,
    financeBudgetController.remove
  )
  router.get('/spend-targets', financeSpendTargetController.list)
  router.post(
    '/spend-targets',
    requireJsonContentType,
    writeLimiter,
    financeSpendTargetController.create
  )
  router.patch(
    '/spend-targets/:id',
    requireJsonContentType,
    writeLimiter,
    financeSpendTargetController.update
  )
  router.delete(
    '/spend-targets/:id',
    requireJsonContentType,
    writeLimiter,
    financeSpendTargetController.remove
  )
  router.get('/forecast', financeForecastController.get)
  router.get('/expected-items', financeExpectedItemController.list)
  router.post(
    '/expected-items',
    requireJsonContentType,
    writeLimiter,
    financeExpectedItemController.create
  )
  router.post(
    '/expected-items/detect',
    requireJsonContentType,
    writeLimiter,
    financeExpectedItemController.detect
  )
  router.patch(
    '/expected-items/:id',
    requireJsonContentType,
    writeLimiter,
    financeExpectedItemController.update
  )
  router.delete(
    '/expected-items/:id',
    requireJsonContentType,
    writeLimiter,
    financeExpectedItemController.remove
  )
  router.get('/settings', financeSettingsController.get)
  router.patch('/settings', requireJsonContentType, writeLimiter, financeSettingsController.update)

  router.get('/transactions', financeTransactionController.list)
  router.patch(
    '/transactions/:id',
    requireJsonContentType,
    writeLimiter,
    financeTransactionController.update
  )
  router.get('/categories', financeTransactionController.listCategories)
  router.post(
    '/categories',
    requireJsonContentType,
    writeLimiter,
    financeTransactionController.createCategory
  )
  router.get('/rules', financeTransactionController.listRules)
  router.post(
    '/rules',
    requireJsonContentType,
    writeLimiter,
    financeTransactionController.createRule
  )
  router.delete(
    '/rules/:id',
    requireJsonContentType,
    writeLimiter,
    financeTransactionController.deleteRule
  )

  return router
}
