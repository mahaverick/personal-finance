/**
 * @file `seedFinance`, the finance router's first step after membership: it
 * gives the household its categories and rules on its first finance request,
 * so every finance route finds them. A household that has them costs one
 * indexed read.
 */
import type { NextFunction, Request, Response } from 'express'
import { notFoundError } from '@/errors/not-found-errors'
import { ensureFinanceSeeded } from '@/services/finance/categorisation.service'

/**
 * Seed the household's finance data if it has none, then continue. Mount it
 * after `resolveTenant()` and `requireMembership()`.
 * @param request - The request, after `resolveTenant()`.
 * @param _response - Unused.
 * @param next - Continues the chain, or receives a failure.
 */
export async function seedFinance(
  request: Request,
  _response: Response,
  next: NextFunction
): Promise<void> {
  try {
    const principal = request.principal
    if (principal === undefined) {
      next(notFoundError('tenant'))
      return
    }
    await ensureFinanceSeeded(principal.tenantId)
    next()
  } catch (error) {
    next(error)
  }
}
