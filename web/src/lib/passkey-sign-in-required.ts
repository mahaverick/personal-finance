/**
 * @file The app's answer to a finance route that needs a passkey sign-in: the
 * response interceptor that turns a 403 `PASSKEY_SIGN_IN_REQUIRED` into a
 * visit to the passkey sign-in page, carrying the page the user was on. It
 * reaches no component and no WebAuthn code, so the entry chunk stays small:
 * the page loads only when the user is sent there.
 */
import type { AnyRouter } from '@tanstack/react-router'
import type { AxiosInstance } from 'axios'
import { codeFrom, statusFrom } from '@/lib/api-error'

/** `code`: the session did not sign in with a passkey, which the household's finances need. */
export const PASSKEY_SIGN_IN_REQUIRED = 'PASSKEY_SIGN_IN_REQUIRED'

/** The page that lets the user add a passkey and sign in with it. */
export const PASSKEY_SIGN_IN_PATH = '/passkey-sign-in'

/**
 * Whether `error` is the 403 a finance route answers for a session that did
 * not sign in with a passkey.
 * @param error - A rejection from any request.
 * @returns True for a 403 with code `PASSKEY_SIGN_IN_REQUIRED`.
 */
export function isPasskeySignInRequired(error: unknown): boolean {
  return statusFrom(error) === 403 && codeFrom(error) === PASSKEY_SIGN_IN_REQUIRED
}

/**
 * Sends the user to the passkey sign-in page on every 403
 * `PASSKEY_SIGN_IN_REQUIRED` that `client` receives, with the current page as
 * `redirect`, so the sign-in returns there. A refusal while that page is
 * already showing stays put. The refusal still rejects with its own error, and
 * the session is kept: this is not a sign-out. Returns the cleanup.
 * @param client - The axios instance every API call goes through.
 * @param router - The app's router.
 */
export function installPasskeySignInRedirect(client: AxiosInstance, router: AnyRouter): () => void {
  const id = client.interceptors.response.use(undefined, (error: unknown) => {
    if (isPasskeySignInRequired(error)) {
      const { href, pathname } = router.state.location
      if (pathname !== PASSKEY_SIGN_IN_PATH) {
        void router.navigate({ to: PASSKEY_SIGN_IN_PATH, search: { redirect: href } })
      }
    }
    throw error
  })
  return () => {
    client.interceptors.response.eject(id)
  }
}
