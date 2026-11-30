/**
 * @file The household finance handlers for statement PDFs, behind the finance
 * router's gates. An upload's body is the raw PDF or XLSX file (`requireStatementBody`).
 */
import {
  NOT_A_PDF_CODE,
  NOT_A_PDF_MESSAGE,
  PDF_MAGIC,
  STATEMENT_DELETED_MESSAGE,
  STATEMENT_DUPLICATE_MESSAGE,
  STATEMENT_RETRIED_MESSAGE,
  STATEMENT_UPLOADED_MESSAGE,
  XLSX_MAGIC,
  type StatementFileType,
} from '@/constants/finance.constants'
import { BaseController } from '@/controllers/base.controller'
import { actorFrom, tenantPrincipal } from '@/controllers/helpers.controller'
import { HttpError } from '@/errors/http-error'
import { presentFinanceStatement } from '@/presenters/finance.presenter'
import {
  deleteStatement,
  getStatement,
  listStatements,
  retryStatement,
  supersededStatementIds,
  uploadStatement,
} from '@/services/finance/statement.service'
import { messageResponse, successResponse } from '@/utilities/response.utilities'
import { statementListSchema } from '@/validators/finance.validators'
import { parseBody } from '@/validators/parse.validators'
import { parseIdParameter } from '@/validators/platform.validators'

/**
 * The statement file in a request body, once its first bytes are checked.
 * @param body - `request.body` after `requireStatementBody`.
 * @returns The bytes and the kind of file they are.
 * @throws {HttpError} 400 `NOT_A_PDF` when the body is empty or starts as neither a PDF nor an XLSX.
 */
function statementBytesOf(body: unknown): { bytes: Buffer; fileType: StatementFileType } {
  if (Buffer.isBuffer(body)) {
    if (body.subarray(0, PDF_MAGIC.length).equals(Buffer.from(PDF_MAGIC))) {
      return { bytes: body, fileType: 'pdf' }
    }
    if (body.subarray(0, XLSX_MAGIC.length).equals(XLSX_MAGIC)) {
      return { bytes: body, fileType: 'xlsx' }
    }
  }
  throw new HttpError(NOT_A_PDF_MESSAGE, 400, NOT_A_PDF_CODE)
}

/**
 * Handlers for `/api/v1/tenants/:slug/finance` statements.
 */
class FinanceStatementController extends BaseController {
  /**
   * `POST /finance/accounts/:accountId/statements`: store a PDF or XLSX and queue its
   * import. A file the account already holds answers 200, not 201.
   */
  upload = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const accountId = parseIdParameter(request.params.accountId, 'financeAccount')
    const { bytes, fileType } = statementBytesOf(request.body)
    const { statement, duplicate } = await uploadStatement(
      actorFrom(request),
      tenantId,
      accountId,
      bytes,
      fileType
    )
    successResponse(
      response,
      { ...presentFinanceStatement(statement), duplicate },
      duplicate ? STATEMENT_DUPLICATE_MESSAGE : STATEMENT_UPLOADED_MESSAGE,
      duplicate ? 200 : 201
    )
  })

  /**
   * `GET /finance/statements`: one page of the household's statements.
   */
  list = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const query = parseBody(statementListSchema, request.query)
    const page = await listStatements(tenantId, query)
    const superseded = await supersededStatementIds(tenantId, page.items)
    successResponse(response, {
      ...page,
      items: page.items.map((row) => presentFinanceStatement(row, superseded.has(row.id))),
    })
  })

  /**
   * `GET /finance/statements/:id`: one statement.
   */
  get = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const statementId = parseIdParameter(request.params.id, 'financeStatement')
    const statement = await getStatement(tenantId, statementId)
    const superseded = await supersededStatementIds(tenantId, [statement])
    successResponse(response, presentFinanceStatement(statement, superseded.has(statement.id)))
  })

  /**
   * `POST /finance/statements/:id/retry`: queue the import again.
   */
  retry = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const statementId = parseIdParameter(request.params.id, 'financeStatement')
    const statement = await retryStatement(actorFrom(request), tenantId, statementId)
    successResponse(response, presentFinanceStatement(statement), STATEMENT_RETRIED_MESSAGE)
  })

  /**
   * `DELETE /finance/statements/:id`: remove the statement and its stored PDF.
   */
  remove = this.handle(async (request, response) => {
    const { tenantId } = tenantPrincipal(request)
    const statementId = parseIdParameter(request.params.id, 'financeStatement')
    await deleteStatement(actorFrom(request), tenantId, statementId)
    messageResponse(response, STATEMENT_DELETED_MESSAGE)
  })
}

/**
 * The finance statement controller the finance router mounts.
 */
export const financeStatementController = new FinanceStatementController()
