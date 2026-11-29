/**
 * @file The 403 `PASSKEY_SIGN_IN_REQUIRED`: a request that only a session
 * signed in by passkey may make. One builder per refusal, so the middleware
 * and the services that re-check under a lock answer the same body.
 */
import { PASSKEY_SIGN_IN_REQUIRED_CODE } from '@/constants/auth.constants'
import { HttpError } from '@/errors/http-error'

/**
 * The refusal of a finance route to a session that did not sign in by passkey.
 * @returns The error to throw.
 */
export function financePasskeySignInRequired(): HttpError {
  return new HttpError(
    "Sign in with your passkey to see household finances. Add one in Security settings if you haven't.",
    403,
    PASSKEY_SIGN_IN_REQUIRED_CODE
  )
}

/**
 * The refusal to add or delete a passkey, once the account holds one, from a
 * session that did not sign in by passkey: an email link or Google alone must
 * not swap the account's passkeys.
 * @returns The error to throw.
 */
export function passkeyChangePasskeySignInRequired(): HttpError {
  return new HttpError(
    'Sign in with one of your passkeys to add or delete a passkey. If you no longer have any of them, contact support to reset them.',
    403,
    PASSKEY_SIGN_IN_REQUIRED_CODE
  )
}
