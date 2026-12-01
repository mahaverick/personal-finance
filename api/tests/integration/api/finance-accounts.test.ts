/**
 * @file The household finance members and accounts API: any strong-session
 * member reads, an editor or above writes, a non-member gets 404, a statement
 * password is stored sealed and never returned or audited, and an account's
 * pay-from account must be a savings account of the same household.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import type { FinanceAccountView, FinanceMemberView } from '@/presenters/finance.presenter'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import {
  getAccountPassword,
  resolveMemberByStatementName,
} from '@/services/finance/account.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers, tokenFor } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const userMembershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []
const SECRET = 'Sup3r-Secret-Pdf-Pass'

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A response envelope, read with `data` as `T`.
 */
interface Envelope<T> {
  data: T
  code?: string
  errors?: Record<string, string[]>
}

/**
 * A response's parsed envelope.
 * @param response - The supertest response.
 * @returns The envelope, with `data` typed as `T`.
 */
function envelope<T>(response: Response): Envelope<T> {
  return response.body as Envelope<T>
}

/**
 * The account a response carries.
 * @param response - The supertest response.
 * @returns The account view.
 */
function accountOf(response: Response): FinanceAccountView {
  return envelope<FinanceAccountView>(response).data
}

/**
 * The accounts a list response carries.
 * @param response - The supertest response.
 * @returns The account views.
 */
function accountsOf(response: Response): FinanceAccountView[] {
  return envelope<FinanceAccountView[]>(response).data
}

/**
 * The people a list response carries.
 * @param response - The supertest response.
 * @returns The member views.
 */
function membersOf(response: Response): FinanceMemberView[] {
  return envelope<FinanceMemberView[]>(response).data
}

/**
 * A tracked tenant, its owner and the owner's strong-session token.
 */
async function household(): Promise<{ owner: User; token: string; tenant: Tenant }> {
  const owner = await createTrackedUser({ firstName: 'Arun', lastName: 'Mehta' })
  const tenant = await tenantRepository.create({
    name: 'Finance Home',
    slug: `finance-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  return { owner, token: strongSessionToken(owner), tenant }
}

/**
 * The finance path for a tenant.
 * @param tenant - The household.
 * @param path - What follows `/finance`.
 * @returns The full path.
 */
function financePath(tenant: Tenant, path: string): string {
  return `/api/v1/tenants/${tenant.slug}/finance${path}`
}

/**
 * Create an account through the API; the defaults are an HDFC savings account.
 * @param tenant - The household.
 * @param token - The caller's token.
 * @param body - Fields that override the defaults.
 * @returns The response.
 */
function createAccount(tenant: Tenant, token: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post(financePath(tenant, '/accounts'))
    .set('Authorization', `Bearer ${token}`)
    .send({
      institution: 'hdfc',
      kind: 'savings',
      name: 'HDFC Savings',
      numberMask: '1234',
      ...body,
    })
}

/**
 * Read a path as a caller.
 * @param tenant - The household.
 * @param token - The caller's token.
 * @param path - What follows `/finance`.
 * @returns The response.
 */
function read(tenant: Tenant, token: string, path: string) {
  return request(app).get(financePath(tenant, path)).set('Authorization', `Bearer ${token}`)
}

/**
 * Send a JSON write as a caller.
 * @param method - The HTTP method.
 * @param tenant - The household.
 * @param token - The caller's token.
 * @param path - What follows `/finance`.
 * @param body - The JSON body, if any.
 * @returns The response.
 */
function write(
  method: 'patch' | 'put' | 'delete',
  tenant: Tenant,
  token: string,
  path: string,
  body?: Record<string, unknown>
) {
  return request(app)
    [method](financePath(tenant, path))
    .set('Authorization', `Bearer ${token}`)
    .send(body)
}

describe('finance accounts', () => {
  it('member can create and list an account', async () => {
    const { token, tenant } = await household()

    const created = await createAccount(tenant, token, { statementFormat: 'hdfc_savings' })
    const listed = await read(tenant, token, '/accounts')

    expect(created.status).toBe(201)
    expect(accountOf(created)).toMatchObject({
      institution: 'hdfc',
      kind: 'savings',
      statementFormat: 'hdfc_savings',
      name: 'HDFC Savings',
      numberMask: '1234',
      ownerMemberId: null,
      paysFromAccountId: null,
      hasPassword: false,
    })
    expect(listed.status).toBe(200)
    expect(accountsOf(listed).map((row) => row.id)).toEqual([accountOf(created).id])
  })

  it('non-member gets 404', async () => {
    const { tenant } = await household()
    const stranger = await createTrackedUser()
    const token = strongSessionToken(stranger)

    const responses = [
      await read(tenant, token, '/accounts'),
      await read(tenant, token, '/members'),
      await createAccount(tenant, token),
    ]

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404])
  })

  it('refuses a session that did not sign in with a passkey', async () => {
    const { owner, tenant } = await household()

    const response = await read(tenant, tokenFor(owner), '/accounts')

    expect(response.status).toBe(403)
  })

  it('a viewer reads but cannot write', async () => {
    const { tenant, token } = await household()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: tenant.id,
      role: 'viewer',
    })
    const viewerToken = strongSessionToken(viewer)
    await createAccount(tenant, token)

    const listed = await read(tenant, viewerToken, '/accounts')
    const refused = await createAccount(tenant, viewerToken, { numberMask: '9999' })

    expect(listed.status).toBe(200)
    expect(accountsOf(listed)).toHaveLength(1)
    expect(refused.status).toBe(403)
  })

  it('password is never returned', async () => {
    const { token, tenant } = await household()
    const created = accountOf(await createAccount(tenant, token))

    const set = await write('put', tenant, token, `/accounts/${created.id}/password`, {
      password: SECRET,
    })
    const listed = await read(tenant, token, '/accounts')
    const updated = await write('patch', tenant, token, `/accounts/${created.id}`, {
      name: 'Renamed',
    })

    for (const response of [set, listed, updated]) {
      expect(response.status).toBe(200)
      expect(response.text).not.toContain(SECRET)
      expect(response.text).not.toMatch(/"password"|passwordSealed/)
    }
    expect(accountOf(set).hasPassword).toBe(true)
    expect(accountsOf(listed)[0]?.hasPassword).toBe(true)
    expect(accountOf(updated).hasPassword).toBe(true)
  })

  it('stored password is sealed', async () => {
    const { token, tenant } = await household()
    const created = accountOf(await createAccount(tenant, token))
    await write('put', tenant, token, `/accounts/${created.id}/password`, { password: SECRET })

    const [row] = await sql<
      { password_sealed: string }[]
    >`select password_sealed from finance_accounts where id = ${created.id}`

    expect(row?.password_sealed).toEqual(expect.any(String))
    expect(row?.password_sealed).not.toBe(SECRET)
    expect(row?.password_sealed).not.toContain(SECRET)
    await expect(getAccountPassword(tenant.id, created.id)).resolves.toBe(SECRET)
    await expect(getAccountPassword(randomUUID(), created.id)).resolves.toBeNull()
  })

  it('clears the password with null', async () => {
    const { token, tenant } = await household()
    const created = accountOf(await createAccount(tenant, token))
    const path = `/accounts/${created.id}/password`
    await write('put', tenant, token, path, { password: SECRET })

    const cleared = await write('put', tenant, token, path, { password: null })

    expect(cleared.status).toBe(200)
    expect(accountOf(cleared).hasPassword).toBe(false)
    await expect(getAccountPassword(tenant.id, created.id)).resolves.toBeNull()
  })

  it('audit row on password change has no password in metadata', async () => {
    const { token, tenant } = await household()
    const created = accountOf(await createAccount(tenant, token))
    await write('put', tenant, token, `/accounts/${created.id}/password`, { password: SECRET })

    const rows = await sql<
      { action: string; target_type: string; target_id: string; metadata: string }[]
    >`
      select action, target_type, target_id, metadata::text as metadata
      from audit_logs where tenant_id = ${tenant.id} order by occurred_at, id`

    expect(rows.map((row) => row.action)).toEqual([
      'finance.account_created',
      'finance.account_password_set',
    ])
    const password = rows[1]
    expect(password?.target_type).toBe('finance_account')
    expect(password?.target_id).toBe(created.id)
    expect(password?.metadata).not.toContain(SECRET)
    expect(JSON.parse(password?.metadata ?? '{}')).toEqual({ cleared: false })
  })

  it('duplicate mask for same institution+kind is 409 ACCOUNT_EXISTS', async () => {
    const { token, tenant } = await household()
    const first = accountOf(await createAccount(tenant, token))

    const duplicate = await createAccount(tenant, token, { name: 'Another' })
    const otherKind = await createAccount(tenant, token, { kind: 'loan', name: 'Loan' })
    const removed = await write('delete', tenant, token, `/accounts/${first.id}`)
    const reused = await createAccount(tenant, token, { name: 'Again' })

    expect(duplicate.status).toBe(409)
    expect(envelope<null>(duplicate).code).toBe('ACCOUNT_EXISTS')
    expect(otherKind.status).toBe(201)
    expect(removed.status).toBe(200)
    expect(reused.status).toBe(201)
  })

  it('paysFromAccountId must be a savings account in the same household', async () => {
    const { token, tenant } = await household()
    const other = await household()
    const savings = accountOf(await createAccount(tenant, token))
    const loan = accountOf(await createAccount(tenant, token, { kind: 'loan', name: 'Loan' }))
    const foreign = accountOf(await createAccount(other.tenant, other.token))
    const card = { institution: 'hdfc', kind: 'credit_card', name: 'HDFC Card' }

    const ok = await createAccount(tenant, token, {
      ...card,
      numberMask: '4321',
      paysFromAccountId: savings.id,
    })
    const notSavings = await createAccount(tenant, token, {
      ...card,
      numberMask: '1111',
      paysFromAccountId: loan.id,
    })
    const crossHousehold = await createAccount(tenant, token, {
      ...card,
      numberMask: '2222',
      paysFromAccountId: foreign.id,
    })
    const notACard = await createAccount(tenant, token, {
      numberMask: '3333',
      kind: 'prepaid',
      paysFromAccountId: savings.id,
    })
    const patched = await write('patch', tenant, token, `/accounts/${accountOf(ok).id}`, {
      paysFromAccountId: loan.id,
    })

    expect(ok.status).toBe(201)
    expect(accountOf(ok).paysFromAccountId).toBe(savings.id)
    for (const refused of [notSavings, crossHousehold, notACard, patched]) {
      expect(refused.status).toBe(400)
      expect(envelope<null>(refused).errors).toHaveProperty('paysFromAccountId')
    }
  })

  it('creates an Axis savings account with its statement format', async () => {
    const { token, tenant } = await household()

    const created = await createAccount(tenant, token, {
      institution: 'axis',
      kind: 'savings',
      name: 'Axis Savings',
      statementFormat: 'axis_savings',
    })

    expect(created.status).toBe(201)
    expect(accountOf(created)).toMatchObject({
      institution: 'axis',
      statementFormat: 'axis_savings',
    })
  })

  it('refuses a statement format from another institution', async () => {
    const { token, tenant } = await household()

    const refused = await createAccount(tenant, token, {
      institution: 'hdfc',
      statementFormat: 'idfc_savings',
    })

    expect(refused.status).toBe(400)
    expect(envelope<null>(refused).errors).toHaveProperty('statementFormat')
  })

  it('rejects a number longer than four digits and a mismatched statement format', async () => {
    const { token, tenant } = await household()

    const longNumber = await createAccount(tenant, token, { numberMask: '123456789012' })
    const wrongFormat = await createAccount(tenant, token, {
      institution: 'axis',
      statementFormat: 'hdfc_savings',
    })

    expect(longNumber.status).toBe(400)
    expect(wrongFormat.status).toBe(400)
  })

  it('soft-deleting an account hides it and detaches cards that paid from it', async () => {
    const { token, tenant } = await household()
    const savings = accountOf(await createAccount(tenant, token))
    const card = accountOf(
      await createAccount(tenant, token, {
        kind: 'credit_card',
        numberMask: '4321',
        name: 'Card',
        paysFromAccountId: savings.id,
      })
    )

    const deleted = await write('delete', tenant, token, `/accounts/${savings.id}`)
    const listed = await read(tenant, token, '/accounts')
    const again = await write('delete', tenant, token, `/accounts/${savings.id}`)

    expect(deleted.status).toBe(200)
    expect(accountsOf(listed).map((row) => row.id)).toEqual([card.id])
    expect(accountsOf(listed)[0]?.paysFromAccountId).toBeNull()
    expect(again.status).toBe(404)
  })

  it('sets an owner member and refuses a member of another household', async () => {
    const { token, tenant } = await household()
    const other = await household()
    const mine = membersOf(await read(tenant, token, '/members'))
    const theirs = membersOf(await read(other.tenant, other.token, '/members'))

    const owned = await createAccount(tenant, token, { ownerMemberId: mine[0]?.id })
    const foreign = await createAccount(tenant, token, {
      numberMask: '5555',
      ownerMemberId: theirs[0]?.id,
    })

    expect(owned.status).toBe(201)
    expect(accountOf(owned).ownerMemberId).toBe(mine[0]?.id)
    expect(foreign.status).toBe(400)
    expect(envelope<null>(foreign).errors).toHaveProperty('ownerMemberId')
  })

  it('turns statement reminders off and on', async () => {
    const { token, tenant } = await household()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: tenant.id,
      role: 'viewer',
    })
    const created = accountOf(await createAccount(tenant, token))
    expect(created.statementRemindersEnabled).toBe(true)

    const off = await write('patch', tenant, token, `/accounts/${created.id}`, {
      statementRemindersEnabled: false,
    })
    const refused = await write(
      'patch',
      tenant,
      strongSessionToken(viewer),
      `/accounts/${created.id}`,
      {
        statementRemindersEnabled: true,
      }
    )
    const invalid = await write('patch', tenant, token, `/accounts/${created.id}`, {
      statementRemindersEnabled: 'no',
    })

    expect(off.status).toBe(200)
    expect(accountOf(off).statementRemindersEnabled).toBe(false)
    expect(refused.status).toBe(403)
    expect(invalid.status).toBe(400)
    expect(accountsOf(await read(tenant, token, '/accounts'))[0]?.statementRemindersEnabled).toBe(
      false
    )
    const [audit] = await sql<{ metadata: { changed: string[] } }[]>`
      select metadata from audit_logs where tenant_id = ${tenant.id} and action = 'finance.account_updated'`
    expect(audit?.metadata.changed).toEqual(['statementRemindersEnabled'])
  })

  it('does not touch another household’s account', async () => {
    const { token, tenant } = await household()
    const other = await household()
    const theirs = accountOf(await createAccount(other.tenant, other.token))

    const patch = await write('patch', tenant, token, `/accounts/${theirs.id}`, { name: 'Mine' })
    const password = await write('put', tenant, token, `/accounts/${theirs.id}/password`, {
      password: SECRET,
    })
    const remove = await write('delete', tenant, token, `/accounts/${theirs.id}`)

    expect([patch.status, password.status, remove.status]).toEqual([404, 404, 404])
  })
})

describe('finance members', () => {
  it('a member row exists for each membership', async () => {
    const { owner, token, tenant } = await household()
    const second = await createTrackedUser({ firstName: 'Priya' })
    await userMembershipRepository.create({
      userId: second.id,
      tenantId: tenant.id,
      role: 'editor',
    })

    const first = membersOf(await read(tenant, token, '/members'))
    const again = membersOf(await read(tenant, token, '/members'))

    expect(first.map((row) => row.userId ?? '').toSorted((a, b) => a.localeCompare(b))).toEqual(
      [owner.id, second.id].toSorted((a, b) => a.localeCompare(b))
    )
    expect(again.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
      first.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))
    )
    const ownerRow = first.find((row) => row.userId === owner.id)
    expect(ownerRow?.displayName).toBe('Arun Mehta')
    expect(ownerRow?.statementNames).toEqual(['ARUN MEHTA'])
  })

  it('edits display name and statement names, uppercased, and resolves by statement name', async () => {
    const { owner, token, tenant } = await household()
    const member = membersOf(await read(tenant, token, '/members')).find(
      (row) => row.userId === owner.id
    )

    const patched = await write('patch', tenant, token, `/members/${member?.id}`, {
      displayName: 'Arun M',
      statementNames: ['mr  arun mehta', 'MR ARUN M', 'Mr Arun M'],
    })
    const resolved = await resolveMemberByStatementName(tenant.id, 'Mr Arun  Mehta')
    const missing = await resolveMemberByStatementName(tenant.id, 'SOMEONE ELSE')
    const rows = await sql<{ action: string; target_type: string }[]>`
      select action, target_type from audit_logs where tenant_id = ${tenant.id}`

    expect(patched.status).toBe(200)
    expect(envelope<FinanceMemberView>(patched).data).toMatchObject({
      displayName: 'Arun M',
      statementNames: ['MR ARUN MEHTA', 'MR ARUN M'],
    })
    expect(resolved?.id).toBe(member?.id)
    expect(missing).toBeNull()
    expect([...rows]).toEqual([{ action: 'finance.member_updated', target_type: 'finance_member' }])
  })

  it('404s a member of another household', async () => {
    const { token, tenant } = await household()
    const other = await household()
    const theirs = membersOf(await read(other.tenant, other.token, '/members'))

    const patched = await write('patch', tenant, token, `/members/${theirs[0]?.id}`, {
      displayName: 'Hijack',
    })

    expect(patched.status).toBe(404)
  })
})
