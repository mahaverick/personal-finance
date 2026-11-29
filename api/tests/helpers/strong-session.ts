/**
 * @file Bearer tokens that pass `requireStrongSession`, for every test of a
 * finance route (or a passkey change) that is not about how the session was
 * signed in. Neither token has a refresh row or a live session behind it.
 */
import { randomUUID } from 'node:crypto'
import type { User } from '@/database/models/user.model'
import { signAccessToken } from '@/services/session.service'

/**
 * A bearer token for `user` whose session signed in with a passkey (`amr`
 * `['passkey']`), on a random session id, as `tokenFor` (platform-users.ts)
 * builds. It carries no `auth_time`, so a step-up route still asks to
 * confirm it's you.
 *
 * It has no refresh row: nothing can refresh it, a route that reads or marks
 * the session's refresh rows (a step-up, a sign-out of other sessions, the
 * sessions list) finds none and answers as for an ended session, and a
 * revocation never denies it. Sign in by passkey through the real routes for
 * a test that needs the session itself.
 * @param user - The user.
 * @returns A signed access token.
 */
export function strongSessionToken(user: User): string {
  return signAccessToken(user, randomUUID(), null, 'passkey')
}

/**
 * `strongSessionToken` with `auth_time` now, so it also passes the step-up
 * check (`requireRecentAuth`): what creating or deleting a passkey from a
 * passkey session needs. It has no refresh row either.
 * @param user - The user.
 * @returns A signed access token.
 */
export function recentStrongSessionToken(user: User): string {
  return signAccessToken(user, randomUUID(), new Date(), 'passkey')
}
