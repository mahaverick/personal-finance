/**
 * @file The alert settings and overdue statements API: every member reads the
 * household's thresholds (created with defaults on first read), an editor
 * changes them, a viewer cannot, and the overdue list names the accounts
 * whose latest statement is older than the rule.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import type { Tenant } from '@/database/models/tenant.model'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const membershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A household with an owner, an editor and a viewer.
 */
interface Home {
  tenant: Tenant
  owner: string
  editor: string
  viewer: string
}

/**
 * A fresh household.
 * @returns The household and each member's token.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const editor = await createTrackedUser({ firstName: 'Ravi', lastName: 'Rao' })
  const viewer = await createTrackedUser({ firstName: 'Meera', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Settings Home',
    slug: `settings-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  await membershipRepository.create({ userId: editor.id, tenantId: tenant.id, role: 'editor' })
  await membershipRepository.create({ userId: viewer.id, tenantId: tenant.id, role: 'viewer' })
  return {
    tenant,
    owner: strongSessionToken(owner),
    editor: strongSessionToken(editor),
    viewer: strongSessionToken(viewer),
  }
}

/**
 * The finance path for a household.
 * @param h - The household.
 * @param rest - What follows `/finance`.
 * @returns The full path.
 */
function path(h: Home, rest: string): string {
  return `/api/v1/tenants/${h.tenant.slug}/finance${rest}`
}

/**
 * Patch the settings.
 * @param h - The household.
 * @param token - The caller's token.
 * @param body - The body.
 * @returns The response.
 */
function patchSettings(h: Home, token: string, body: Record<string, unknown>) {
  return request(app).patch(path(h, '/settings')).set('Authorization', `Bearer ${token}`).send(body)
}

/**
 * The status of a settings patch.
 * @param h - The household.
 * @param token - The caller's token.
 * @param body - The body.
 * @returns The status code.
 */
async function patchStatus(h: Home, token: string, body: Record<string, unknown>) {
  const response = await patchSettings(h, token, body)
  return response.status
}

describe('finance settings', () => {
  it('settings_defaults_and_patch', async () => {
    const h = await home()

    const first = await request(app)
      .get(path(h, '/settings'))
      .set('Authorization', `Bearer ${h.viewer}`)
    expect(first.status).toBe(200)
    expect((first.body as { data: unknown }).data).toMatchObject({
      aiCategorisationEnabled: false,
      largeTransactionMinor: 5_000_000,
      newMerchantMinor: 1_000_000,
      statementOverdueDays: 40,
    })

    const changed = await patchSettings(h, h.editor, {
      largeTransactionMinor: 8_000_000,
      statementOverdueDays: 45,
    })
    expect(changed.status).toBe(200)
    expect((changed.body as { data: unknown }).data).toMatchObject({
      largeTransactionMinor: 8_000_000,
      newMerchantMinor: 1_000_000,
      statementOverdueDays: 45,
    })

    const again = await request(app)
      .get(path(h, '/settings'))
      .set('Authorization', `Bearer ${h.owner}`)
    expect((again.body as { data: unknown }).data).toMatchObject({
      largeTransactionMinor: 8_000_000,
      newMerchantMinor: 1_000_000,
      statementOverdueDays: 45,
    })
    const audits = await sql<{ metadata: { changed: string[] } }[]>`
      select metadata from audit_logs where action = 'finance.settings_updated' and tenant_id = ${h.tenant.id}`
    expect(audits.map((row) => row.metadata.changed.toSorted())).toEqual([
      ['largeTransactionMinor', 'statementOverdueDays'],
    ])
  })

  it('refuses_a_viewer_write', async () => {
    const h = await home()
    const response = await patchSettings(h, h.viewer, { statementOverdueDays: 60 })
    expect(response.status).toBe(403)
    const stored =
      await sql`select 1 from finance_settings where tenant_id = ${h.tenant.id} and statement_overdue_days = 60`
    expect(stored).toHaveLength(0)
  })

  it('refuses_a_non_member', async () => {
    const h = await home()
    const stranger = await createTrackedUser({ firstName: 'Zed', lastName: 'Roe' })
    const response = await patchSettings(h, strongSessionToken(stranger), {
      statementOverdueDays: 60,
    })
    expect(response.status).toBe(404)
  })

  it('refuses_new_merchant_above_large_and_days_out_of_range', async () => {
    const h = await home()
    const above = await patchSettings(h, h.editor, { newMerchantMinor: 6_000_000 })
    expect(above.status).toBe(400)
    const both = await patchSettings(h, h.editor, {
      largeTransactionMinor: 500_000,
      newMerchantMinor: 600_000,
    })
    expect(both.status).toBe(400)
    // Lowering the large threshold below the stored new-merchant one is refused too.
    const lowered = await patchSettings(h, h.editor, { largeTransactionMinor: 900_000 })
    expect(lowered.status).toBe(400)
    for (const days of [19, 121, 40.5]) {
      expect(await patchStatus(h, h.editor, { statementOverdueDays: days })).toBe(400)
    }
    expect(await patchStatus(h, h.editor, { largeTransactionMinor: 0 })).toBe(400)
    expect(await patchStatus(h, h.editor, {})).toBe(400)
    expect(await patchStatus(h, h.editor, { unknown: 1 })).toBe(400)
    expect(await patchStatus(h, h.editor, { statementOverdueDays: 20 })).toBe(200)
    expect(await patchStatus(h, h.editor, { statementOverdueDays: 120 })).toBe(200)
  })

  it('overdue_endpoint_lists_accounts', async () => {
    const h = await home()
    const [card] = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
      values (${h.tenant.id}, 'hdfc', 'credit_card', 'Card A', '4001') returning id`
    const [savings] = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
      values (${h.tenant.id}, 'hdfc', 'savings', 'Salary account', '4002') returning id`
    await sql`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
      values (${h.tenant.id}, 'hdfc', 'savings', 'Empty account', '4003')`
    // Reminders turned off: never listed, however old its statement.
    const [quiet] = await sql<{ id: string }[]>`
      insert into finance_accounts (tenant_id, institution, kind, name, number_mask, statement_reminders_enabled)
      values (${h.tenant.id}, 'hdfc', 'credit_card', 'Card B', '4004', false) returning id`
    const today = new Date().toISOString().slice(0, 10)
    for (const [accountId, ago] of [
      [card!.id, 60],
      [savings!.id, 5],
      [quiet!.id, 90],
    ] as const) {
      const end = new Date(Date.parse(`${today}T00:00:00Z`) - ago * 86_400_000)
        .toISOString()
        .slice(0, 10)
      await sql`
        insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status, period_end)
        values (${h.tenant.id}, ${accountId}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported', ${end})`
    }

    const response = await request(app)
      .get(path(h, '/statements/overdue'))
      .set('Authorization', `Bearer ${h.viewer}`)

    expect(response.status).toBe(200)
    const accounts = (
      response.body as { data: { accounts: { accountId: string; name: string; kind: string }[] } }
    ).data.accounts
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({
      accountId: card!.id,
      name: 'Card A',
      kind: 'credit_card',
    })
    expect(Object.keys(accounts[0]!).toSorted()).toEqual([
      'accountId',
      'dueSince',
      'kind',
      'latestPeriodEnd',
      'name',
    ])
  })
})
