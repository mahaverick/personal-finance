/**
 * @file Who may change a household's finances: the check every finance write
 * runs under lock, shared by the account, statement and category services.
 */
import { notFoundError } from '@/errors/not-found-errors'
import type { DbTransaction } from '@/services/database.service'
import { lockActorRole } from '@/services/tenant-membership.service'
import type { Actor } from '@/types/actor'

/**
 * The lowest role that changes the household's finances; every member reads.
 */
const WRITE_ROLE = 'editor'

/**
 * Re-read the actor's access under lock and admit only a member of the
 * household: staff reaching it through a platform role get the household's 404.
 * @param actor - The signed-in user.
 * @param tenantId - The household.
 * @param tx - The transaction to hold the locks in.
 * @throws {HttpError} 404 when the actor is not a member; 403 below editor.
 */
export async function lockWriter(actor: Actor, tenantId: string, tx: DbTransaction): Promise<void> {
  const { access } = await lockActorRole(actor, tenantId, WRITE_ROLE, tx)
  if (access !== 'member') throw notFoundError('tenant')
}
