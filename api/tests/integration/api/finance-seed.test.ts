/**
 * @file A household's categories and rules are seeded on its first finance
 * request, whichever finance route it is, and a caller who is not a member
 * seeds nothing.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import { DEFAULT_CATEGORIES } from '@/data/finance-default-categories'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const tenantIds: string[] = []

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * How many categories a household has.
 * @param tenantId - The household.
 * @returns The count.
 */
async function categoryCount(tenantId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from finance_categories where tenant_id = ${tenantId}`
  return row?.count ?? 0
}

describe('finance seeding on first access', () => {
  it('seeds the household on its first read, once', async () => {
    const owner = await createTrackedUser()
    const tenant = await tenantRepository.create({
      name: 'Seed Home',
      slug: `seed-${randomUUID()}`,
      ownerId: owner.id,
    })
    tenantIds.push(tenant.id)
    expect(await categoryCount(tenant.id)).toBe(0)
    const token = strongSessionToken(owner)
    const path = `/api/v1/tenants/${tenant.slug}/finance/accounts`
    const responses = await Promise.all([
      request(app).get(path).set('Authorization', `Bearer ${token}`),
      request(app).get(path).set('Authorization', `Bearer ${token}`),
    ])
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    expect(await categoryCount(tenant.id)).toBe(DEFAULT_CATEGORIES.length)
  })

  it('seeds nothing for a caller who is not a member', async () => {
    const owner = await createTrackedUser()
    const stranger = await createTrackedUser()
    const tenant = await tenantRepository.create({
      name: 'Closed Home',
      slug: `closed-${randomUUID()}`,
      ownerId: owner.id,
    })
    tenantIds.push(tenant.id)
    const response = await request(app)
      .get(`/api/v1/tenants/${tenant.slug}/finance/accounts`)
      .set('Authorization', `Bearer ${strongSessionToken(stranger)}`)
    expect(response.status).toBe(404)
    expect(await categoryCount(tenant.id)).toBe(0)
  })
})
