/**
 * @file The household finance handlers for people and accounts, behind the
 * finance router's gates (`requireStrongSession`, `resolveTenant`,
 * `requireMembership`). Writes pass the actor; the service re-reads their
 * access under lock. No response carries a statement password.
 */
import {
  ACCOUNT_DELETED_MESSAGE,
  ACCOUNT_PASSWORD_CLEARED_MESSAGE,
  ACCOUNT_PASSWORD_SAVED_MESSAGE,
  ACCOUNT_SAVED_MESSAGE,
  MEMBER_SAVED_MESSAGE,
} from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { actorFrom, tenantPrincipal } from '@/controllers/helpers.controller'
import { presentFinanceAccount, presentFinanceMember } from '@/presenters/finance.presenter'
import {
  createAccount,
  deleteAccount,
  listAccounts,
  listMembers,
  setAccountPassword,
  updateAccount,
  updateMember,
} from '@/services/finance/account.service'
import { messageResponse, successResponse } from '@/utilities/response.utilities'
import {
  accountPasswordSchema,
  createFinanceAccountSchema,
  updateFinanceAccountSchema,
  updateFinanceMemberSchema,
} from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'
import { parseIdParameter } from '@/validators/platform.validators'

/**
 * Handlers for `/api/v1/tenants/:slug/finance` members and accounts.
 */
class FinanceAccountController extends BaseController {
  /**
   * `GET /finance/members`: the household's people.
   */
  listMembers = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const members = await listMembers(tenantId)
    successResponse(
      response,
      members.map((member) => presentFinanceMember(member))
    )
  })

  /**
   * `PATCH /finance/members/:id`: a person's display name and statement names.
   */
  updateMember = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const memberId = parseIdParameter(request.params.id, 'financeMember')
    const input = parseBody(updateFinanceMemberSchema, request.body)
    const member = await updateMember(actorFrom(request), tenantId, memberId, input)
    successResponse(response, presentFinanceMember(member), MEMBER_SAVED_MESSAGE)
  })

  /**
   * `GET /finance/accounts`: the household's live accounts.
   */
  listAccounts = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const accounts = await listAccounts(actorFrom(request), tenantId)
    successResponse(
      response,
      accounts.map((account) => presentFinanceAccount(account))
    )
  })

  /**
   * `POST /finance/accounts`: add an account.
   */
  createAccount = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const input = parseBody(createFinanceAccountSchema, request.body)
    const account = await createAccount(actorFrom(request), tenantId, input)
    successResponse(response, presentFinanceAccount(account), ACCOUNT_SAVED_MESSAGE, 201)
  })

  /**
   * `PATCH /finance/accounts/:id`: change an account.
   */
  updateAccount = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const accountId = parseIdParameter(request.params.id, 'financeAccount')
    const input = parseBody(updateFinanceAccountSchema, request.body)
    const account = await updateAccount(actorFrom(request), tenantId, accountId, input)
    successResponse(response, presentFinanceAccount(account), ACCOUNT_SAVED_MESSAGE)
  })

  /**
   * `DELETE /finance/accounts/:id`: remove an account from the lists (soft delete).
   */
  deleteAccount = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const accountId = parseIdParameter(request.params.id, 'financeAccount')
    await deleteAccount(actorFrom(request), tenantId, accountId)
    messageResponse(response, ACCOUNT_DELETED_MESSAGE)
  })

  /**
   * `PUT /finance/accounts/:id/password`: save or clear the statement password.
   * The response is the account with `hasPassword`, never the password.
   */
  setPassword = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const accountId = parseIdParameter(request.params.id, 'financeAccount')
    const { password } = parseBody(accountPasswordSchema, request.body)
    const account = await setAccountPassword(actorFrom(request), tenantId, accountId, password)
    successResponse(
      response,
      presentFinanceAccount(account),
      password === null ? ACCOUNT_PASSWORD_CLEARED_MESSAGE : ACCOUNT_PASSWORD_SAVED_MESSAGE
    )
  })
}

/**
 * The finance account controller the finance router mounts.
 */
export const financeAccountController = new FinanceAccountController()
