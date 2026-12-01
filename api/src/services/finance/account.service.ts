/**
 * @file A household's finance people and accounts: the reads, the writes and
 * the sealed statement password. Every write is one transaction that
 * re-reads the actor's role under lock, writes, and records its audit entry.
 * The password is sealed by `encryptString`; only `getAccountPassword` opens
 * it, for the statement import, and no view, audit entry or log carries it.
 */
import {
  OWNER_MEMBER_INVALID_MESSAGE,
  PAYS_FROM_INVALID_MESSAGE,
  PAYS_FROM_KIND,
  PAYS_FROM_OWNER_KIND,
  STATEMENT_FORMAT_MISMATCH_MESSAGE,
} from '@/constants/finance.constants'
import type { FinanceAccount } from '@/database/models/finance-account.model'
import type { FinanceMember } from '@/database/models/finance-member.model'
import { HttpError } from '@/errors/http-error'
import { notFoundError } from '@/errors/not-found-errors'
import { FinanceAccountRepository } from '@/repositories/finance-account.repository'
import {
  FinanceMemberRepository,
  type FinanceMemberChanges,
} from '@/repositories/finance-member.repository'
import { record } from '@/services/audit.service'
import { decryptString, encryptString } from '@/services/crypto.service'
import { withTransaction, type DbTransaction } from '@/services/database.service'
import { lockWriter } from '@/services/finance/finance-access.service'
import { reconcileQuietly } from '@/services/finance/finance-reconcile.service'
import type { Actor } from '@/types/actor'
import {
  normalizeStatementName,
  isFormatForAccount,
  type CreateFinanceAccountInput,
  type UpdateFinanceAccountInput,
  type UpdateFinanceMemberInput,
} from '@/validators/finance.validators'
import { VALIDATION_FAILED_MESSAGE } from '@/validators/parse.validators'

const accountRepository = new FinanceAccountRepository()
const memberRepository = new FinanceMemberRepository()

/**
 * The 400 for one field that names something the household does not have.
 * @param field - The body field.
 * @param message - What to fix.
 * @returns The error.
 */
function fieldError(field: string, message: string): HttpError {
  return new HttpError(VALIDATION_FAILED_MESSAGE, 400, undefined, { [field]: [message] })
}

/**
 * Refuse an owner that is not a person of this household.
 * @param tenantId - The household.
 * @param ownerMemberId - The person named, or null/undefined for none.
 * @param tx - The transaction.
 * @throws {HttpError} 400 on `ownerMemberId`.
 */
async function assertOwnerInHousehold(
  tenantId: string,
  ownerMemberId: string | null | undefined,
  tx: DbTransaction
): Promise<void> {
  if (ownerMemberId === null || ownerMemberId === undefined) return
  await memberRepository.ensureForMemberships(tenantId, tx)
  const member = await memberRepository.findById(tenantId, ownerMemberId, tx)
  if (!member) throw fieldError('ownerMemberId', OWNER_MEMBER_INVALID_MESSAGE)
}

/**
 * Refuse a pay-from account unless the account is a credit card and the one
 * named is a live savings account of this household.
 * @param tenantId - The household.
 * @param accountKind - The kind of the account being written.
 * @param paysFromAccountId - The account named, or null/undefined for none.
 * @param tx - The transaction.
 * @throws {HttpError} 400 on `paysFromAccountId`.
 */
async function assertPaysFromValid(
  tenantId: string,
  accountKind: FinanceAccount['kind'],
  paysFromAccountId: string | null | undefined,
  tx: DbTransaction
): Promise<void> {
  if (paysFromAccountId === null || paysFromAccountId === undefined) return
  if (accountKind !== PAYS_FROM_OWNER_KIND) {
    throw fieldError('paysFromAccountId', PAYS_FROM_INVALID_MESSAGE)
  }
  const target = await accountRepository.findLive(tenantId, paysFromAccountId, tx)
  if (target?.kind !== PAYS_FROM_KIND) {
    throw fieldError('paysFromAccountId', PAYS_FROM_INVALID_MESSAGE)
  }
}

/**
 * The household's people, making a row for each membership that has none.
 * @param tenantId - The household.
 * @returns The people, oldest first.
 */
export async function listMembers(tenantId: string): Promise<FinanceMember[]> {
  await memberRepository.ensureForMemberships(tenantId)
  return memberRepository.listByTenant(tenantId)
}

/**
 * Change a person's display name or statement names.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param memberId - The person.
 * @param input - The validated changes.
 * @returns The person as saved.
 * @throws {HttpError} 404 when the actor is not a member or the household has no such person; 403 below editor.
 */
export async function updateMember(
  actor: Actor,
  tenantId: string,
  memberId: string,
  input: UpdateFinanceMemberInput
): Promise<FinanceMember> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await memberRepository.lockById(tenantId, memberId, tx)
    if (!current) throw notFoundError('financeMember')
    const changes: FinanceMemberChanges = {}
    if (input.displayName !== undefined && input.displayName !== current.displayName) {
      changes.displayName = input.displayName
    }
    if (
      input.statementNames !== undefined &&
      input.statementNames.join('\n') !== current.statementNames.join('\n')
    ) {
      changes.statementNames = input.statementNames
    }
    const changed = Object.keys(changes)
    if (changed.length === 0) return current
    const updated = await memberRepository.update(tenantId, memberId, changes, tx)
    if (!updated) throw notFoundError('financeMember')
    await record(
      {
        action: 'finance.member_updated',
        actor,
        access: 'member',
        tenantId,
        targetId: memberId,
        metadata: { changed },
      },
      tx
    )
    return updated
  })
}

/**
 * The household's live accounts.
 * @param _actor - The signed-in member; the route has admitted them, and a read needs no lock.
 * @param tenantId - The household.
 * @returns The accounts, oldest first.
 */
export async function listAccounts(_actor: Actor, tenantId: string): Promise<FinanceAccount[]> {
  return accountRepository.listLive(tenantId)
}

/**
 * Add an account.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param input - The validated account.
 * @returns The account as saved.
 * @throws {HttpError} 400 when the owner or the pay-from account is not the household's, or the pay-from account is not a savings account; 409 `ACCOUNT_EXISTS`; 404 when the actor is not a member; 403 below editor.
 */
export async function createAccount(
  actor: Actor,
  tenantId: string,
  input: CreateFinanceAccountInput
): Promise<FinanceAccount> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    await assertOwnerInHousehold(tenantId, input.ownerMemberId, tx)
    await assertPaysFromValid(tenantId, input.kind, input.paysFromAccountId, tx)
    const created = await accountRepository.insert(
      {
        tenantId,
        institution: input.institution,
        kind: input.kind,
        statementFormat: input.statementFormat ?? null,
        name: input.name,
        numberMask: input.numberMask,
        ownerMemberId: input.ownerMemberId ?? null,
        paysFromAccountId: input.paysFromAccountId ?? null,
      },
      tx
    )
    await record(
      {
        action: 'finance.account_created',
        actor,
        access: 'member',
        tenantId,
        targetId: created.id,
        metadata: { institution: created.institution, kind: created.kind },
      },
      tx
    )
    return created
  })
}

/**
 * Change an account's name, owner, pay-from account, statement format or
 * whether its statements are reminded.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param input - The validated changes.
 * @returns The account as saved.
 * @throws {HttpError} 400 as for `createAccount`, or when the format does not fit the account; 404 when the household has no such live account; 403 below editor.
 */
export async function updateAccount(
  actor: Actor,
  tenantId: string,
  accountId: string,
  input: UpdateFinanceAccountInput
): Promise<FinanceAccount> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await accountRepository.lockLive(tenantId, accountId, tx)
    if (!current) throw notFoundError('financeAccount')
    const changes: Record<string, unknown> = {}
    for (const field of [
      'statementFormat',
      'name',
      'ownerMemberId',
      'paysFromAccountId',
      'statementRemindersEnabled',
    ] as const) {
      if (input[field] !== undefined && input[field] !== current[field]) {
        changes[field] = input[field]
      }
    }
    const changed = Object.keys(changes)
    if (changed.length === 0) return current
    if (!isFormatForAccount(input.statementFormat, current.institution, current.kind)) {
      throw fieldError('statementFormat', STATEMENT_FORMAT_MISMATCH_MESSAGE)
    }
    await assertOwnerInHousehold(tenantId, changes.ownerMemberId as string | null | undefined, tx)
    await assertPaysFromValid(
      tenantId,
      current.kind,
      changes.paysFromAccountId as string | null | undefined,
      tx
    )
    const updated = await accountRepository.update(tenantId, accountId, changes, tx)
    if (!updated) throw notFoundError('financeAccount')
    await record(
      {
        action: 'finance.account_updated',
        actor,
        access: 'member',
        tenantId,
        targetId: accountId,
        metadata: { changed },
      },
      tx
    )
    return updated
  })
}

/**
 * Remove an account from the household's lists. Its statements and
 * transactions stay; cards that paid from it no longer name an account.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @throws {HttpError} 404 when the household has no such live account; 403 below editor.
 */
export async function deleteAccount(
  actor: Actor,
  tenantId: string,
  accountId: string
): Promise<void> {
  await withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await accountRepository.lockLive(tenantId, accountId, tx)
    if (!current) throw notFoundError('financeAccount')
    await accountRepository.softDelete(tenantId, accountId, tx)
    await record(
      {
        action: 'finance.account_deleted',
        actor,
        access: 'member',
        tenantId,
        targetId: accountId,
        metadata: {},
      },
      tx
    )
  })
  await reconcileQuietly(tenantId, undefined, { useAi: false })
}

/**
 * Save an account's statement password sealed, or clear it. The audit entry
 * says only which of the two happened.
 * @param actor - The signed-in member.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @param password - The PDF password, or null to remove the saved one.
 * @returns The account as saved.
 * @throws {HttpError} 404 when the household has no such live account; 403 below editor.
 */
export async function setAccountPassword(
  actor: Actor,
  tenantId: string,
  accountId: string,
  password: string | null
): Promise<FinanceAccount> {
  return withTransaction(async (tx) => {
    await lockWriter(actor, tenantId, tx)
    const current = await accountRepository.lockLive(tenantId, accountId, tx)
    if (!current) throw notFoundError('financeAccount')
    const updated = await accountRepository.update(
      tenantId,
      accountId,
      { passwordSealed: password === null ? null : encryptString(password) },
      tx
    )
    if (!updated) throw notFoundError('financeAccount')
    await record(
      {
        action: 'finance.account_password_set',
        actor,
        access: 'member',
        tenantId,
        targetId: accountId,
        metadata: { cleared: password === null },
      },
      tx
    )
    return updated
  })
}

/**
 * An account's saved statement password in the clear. Internal: the statement
 * import calls it to open a locked PDF, and no route returns it.
 * @param tenantId - The household.
 * @param accountId - The account.
 * @returns The password; null when none is saved or the household has no such live account.
 */
export async function getAccountPassword(
  tenantId: string,
  accountId: string
): Promise<string | null> {
  const sealed = await accountRepository.findPasswordSealed(tenantId, accountId)
  return sealed === null ? null : decryptString(sealed)
}

/**
 * The person whose statements print a name.
 * @param tenantId - The household.
 * @param name - The name as printed, in any case and spacing.
 * @returns The person; null when no one or more than one person prints that name.
 */
export async function resolveMemberByStatementName(
  tenantId: string,
  name: string
): Promise<FinanceMember | null> {
  await memberRepository.ensureForMemberships(tenantId)
  const matches = await memberRepository.findByStatementName(tenantId, normalizeStatementName(name))
  return matches.length === 1 ? (matches[0] ?? null) : null
}
