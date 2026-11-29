/**
 * @file Who may get a new account. With `SIGNUP_ALLOWED_EMAILS` unset,
 * anyone may. With it set, only a listed address, or one a tenant holds a
 * redeemable invitation for, may; every other new address is refused
 * silently by the caller, so the answer reveals nothing about who has an
 * account. An existing account is never asked about.
 */
import { getEnv } from '@/configs/env.config'
import { TenantInvitationRepository } from '@/repositories/tenant-invitation.repository'

const invitationRepository = new TenantInvitationRepository()

/**
 * The listed addresses, trimmed and lowercased, or undefined when the list is unset.
 * @returns The addresses.
 */
function allowedAddresses(): Set<string> | undefined {
  const raw = getEnv().SIGNUP_ALLOWED_EMAILS
  if (raw === undefined) return undefined
  return new Set(
    raw
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry !== '')
  )
}

/**
 * Whether an address with no account may get one.
 * @param email - The address, in any case.
 * @returns True when no list is set, the address is listed, or it holds a redeemable invitation.
 */
export async function isSignupAllowed(email: string): Promise<boolean> {
  const allowed = allowedAddresses()
  if (allowed === undefined) return true
  if (allowed.has(email.trim().toLowerCase())) return true
  return invitationRepository.hasRedeemableForEmail(email)
}
