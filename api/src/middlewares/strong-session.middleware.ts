/**
 * @file The strong-session gates. Finance routes accept only a session that
 * signed in with a passkey, since they hold the household's bank and card
 * statements. Once an account holds a passkey, adding or deleting one needs
 * such a session too, so an email link or Google sign-in alone can never
 * replace the account's passkeys with its own. An email link or Google still
 * signs a user in, and may enrol the account's first passkey.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { HttpError } from '@/errors/http-error'
import {
  financePasskeySignInRequired,
  passkeyChangePasskeySignInRequired,
} from '@/errors/strong-session-errors'
import { UserPasskeyRepository } from '@/repositories/user-passkey.repository'

const userPasskeyRepository = new UserPasskeyRepository()

/**
 * Let a request through only when its session signed in with a passkey.
 * Reads `request.authMethod`, which `requireAuth` copies from the verified
 * token's `amr` claim, so it runs after `requireAuth`. The claim is the
 * session's stored sign-in method, carried unchanged through every refresh
 * and step-up, so neither upgrades a link or Google session. A token with no
 * claim (one signed before migration 0043, or a malformed or unknown claim
 * that `verifyAccessToken` dropped) is refused too. Without `request.user`
 * the refusal is a plain 401, as `requireRecentAuth` answers; otherwise a 403
 * `PASSKEY_SIGN_IN_REQUIRED`, which is not a verdict on the session, so the
 * client keeps it and offers a passkey sign-in.
 * @param request - The request, after `requireAuth`.
 * @param _response - The response, unused.
 * @param next - Continues, or carries the refusal.
 */
export const requireStrongSession: RequestHandler = (
  request: Request,
  _response: Response,
  next: NextFunction
) => {
  if (!request.user) {
    next(new HttpError('Sign in to continue.', 401))
    return
  }
  if (request.authMethod !== 'passkey') {
    next(financePasskeySignInRequired())
    return
  }
  next()
}

/**
 * The early gate on adding and deleting a passkey: a passkey session always
 * passes; any other session passes only while the account holds no passkey,
 * so a person signed in by link or Google can enrol their first one (trust on
 * first use). It runs after `requireAuth` and `requireRecentAuth`, before the
 * limiter, so a refusal spends no budget. The count here is a read without a
 * lock; `finishPasskeyRegistration` and `deletePasskey` (passkey.service.ts)
 * check again under the user row lock, which is what holds against a passkey
 * created between the options and the verify. Catches and calls `next(error)`
 * itself, as `requireAuth` does.
 * @param request - The request, after `requireAuth`.
 * @param _response - The response, unused.
 * @param next - Continues, or carries the refusal.
 */
export async function requirePasskeySessionOnceEnrolled(
  request: Request,
  _response: Response,
  next: NextFunction
): Promise<void> {
  try {
    const user = request.user
    if (!user) {
      next(new HttpError('Sign in to continue.', 401))
      return
    }
    if (
      request.authMethod !== 'passkey' &&
      (await userPasskeyRepository.countByUser(user.id)) > 0
    ) {
      next(passkeyChangePasskeySignInRequired())
      return
    }
    next()
  } catch (error) {
    next(error)
  }
}
