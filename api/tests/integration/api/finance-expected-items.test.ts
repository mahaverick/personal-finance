/**
 * @file The expected items API: an editor writes and any member reads; an
 * item hits one live savings account; its schedule is validated and its next
 * day is computed in Asia/Kolkata.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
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
const userMembershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []
let maskCounter = 0

afterEach(async () => {
  await truncateAuditLogs()
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * One item of the GET response.
 */
interface ItemRow {
  id: string
  accountId: string
  accountName: string
  name: string
  direction: string
  amountMinor: number
  schedule: Record<string, unknown>
  startsOn: string
  endsOn: string | null
  categoryId: string | null
  categoryName: string | null
  matchMerchant: string | null
  source: string
  status: string
  nextOn: string | null
}

/**
 * A household with an owner and a savings account.
 */
interface Home {
  tenant: Tenant
  token: string
  accountId: string
}

/**
 * A response's data, typed.
 * @param response - The supertest response.
 * @returns The data.
 */
function data<T>(response: Response): T {
  return (response.body as { data: T }).data
}

/**
 * The errors of a 400 response.
 * @param response - The supertest response.
 * @returns The field errors.
 */
function errors(response: Response): Record<string, string[]> {
  return (response.body as { errors: Record<string, string[]> }).errors
}

/**
 * Add an account.
 * @param tenantId - The household.
 * @param kind - The account kind.
 * @param name - The account name.
 * @returns The account id.
 */
async function addAccount(tenantId: string, kind: string, name: string): Promise<string> {
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask)
    values (${tenantId}, 'hdfc', ${kind}, ${name}, ${String(1000 + (maskCounter += 1))}) returning id`
  return account!.id
}

/**
 * A fresh household with seeded categories and a savings account.
 * @returns The household.
 */
async function home(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Expected Home',
    slug: `expected-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  await request(app)
    .get(`/api/v1/tenants/${tenant.slug}/finance/categories`)
    .set('Authorization', `Bearer ${token}`)
  return {
    tenant,
    token,
    accountId: await addAccount(tenant.id, 'savings', 'Salary account'),
  }
}

/**
 * The finance path for a tenant.
 * @param h - The household.
 * @param rest - What follows `/finance`.
 * @returns The full path.
 */
function path(h: Home, rest = ''): string {
  return `/api/v1/tenants/${h.tenant.slug}/finance/expected-items${rest}`
}

/**
 * Create an item through the API.
 * @param h - The household.
 * @param body - The body; defaults fill the rest.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function createItem(h: Home, body: Record<string, unknown> = {}, token = h.token) {
  return request(app)
    .post(path(h))
    .set('Authorization', `Bearer ${token}`)
    .send({
      accountId: h.accountId,
      name: 'TEST RENT',
      direction: 'outflow',
      amountMinor: 2_500_000,
      schedule: { kind: 'monthly', day: 5 },
      startsOn: '2026-01-01',
      ...body,
    })
}

/**
 * Change an item through the API.
 * @param h - The household.
 * @param id - The item.
 * @param body - The changes.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function patchItem(h: Home, id: string, body: Record<string, unknown>, token = h.token) {
  return request(app)
    .patch(path(h, `/${id}`))
    .set('Authorization', `Bearer ${token}`)
    .send(body)
}

/**
 * Read the items.
 * @param h - The household.
 * @param query - The query string, with its `?`.
 * @param token - The caller's token; the owner's by default.
 * @returns The response.
 */
function listItems(h: Home, query = '', token = h.token) {
  return request(app).get(path(h, query)).set('Authorization', `Bearer ${token}`)
}

/**
 * The items of a list response.
 * @param response - The response.
 * @returns The items.
 */
function itemsOf(response: Response): ItemRow[] {
  return data<{ items: ItemRow[] }>(response).items
}

describe('finance expected items', () => {
  it('creates_lists_updates_deletes', async () => {
    const h = await home()
    const [shopping] = await sql<{ id: string }[]>`
      select id from finance_categories where tenant_id = ${h.tenant.id} and name = 'Shopping'`

    const created = await createItem(h, {
      categoryId: shopping!.id,
      matchMerchant: 'TEST RENT',
    })
    const id = data<{ id: string }>(created).id
    const patched = await patchItem(h, id, {
      name: 'TEST RENT B',
      amountMinor: 2_600_000,
    })
    const listed = await listItems(h)
    const removed = await request(app)
      .delete(path(h, `/${id}`))
      .set('Authorization', `Bearer ${h.token}`)
    const after = await listItems(h)

    expect(created.status).toBe(201)
    expect(patched.status).toBe(200)
    expect(itemsOf(listed)).toEqual([
      {
        id,
        accountId: h.accountId,
        accountName: 'Salary account',
        name: 'TEST RENT B',
        direction: 'outflow',
        amountMinor: 2_600_000,
        schedule: { kind: 'monthly', day: 5 },
        startsOn: '2026-01-01',
        endsOn: null,
        categoryId: shopping!.id,
        categoryName: 'Shopping',
        matchMerchant: 'TEST RENT',
        source: 'user',
        status: 'confirmed',
        nextOn: expect.stringMatching(/^\d{4}-\d{2}-05$/) as string,
      },
    ])
    expect(removed.status).toBe(204)
    expect(itemsOf(after)).toEqual([])
  })

  it('confirm_and_dismiss_via_patch', async () => {
    const h = await home()
    const [suggested] = await sql<{ id: string }[]>`
      insert into finance_expected_items (tenant_id, account_id, name, direction, amount_minor, schedule, starts_on, source, status)
      values (${h.tenant.id}, ${h.accountId}, 'TEST SIP', 'outflow', 500000, '{"kind":"monthly","day":10}'::jsonb, '2026-01-01', 'detected', 'suggested')
      returning id`
    const id = suggested!.id

    const defaultList = await listItems(h)
    const confirmed = await patchItem(h, id, { status: 'confirmed' })
    const dismissed = await patchItem(h, id, { status: 'dismissed' })
    const defaultAfter = await listItems(h)
    const dismissedList = await listItems(h, '?status=dismissed')
    const suggestedList = await listItems(h, '?status=suggested')
    const badStatus = await listItems(h, '?status=nope')

    expect(itemsOf(defaultList).map((item) => item.status)).toEqual(['suggested'])
    expect(confirmed.status).toBe(200)
    expect(data<{ status: string }>(confirmed).status).toBe('confirmed')
    expect(dismissed.status).toBe(200)
    expect(itemsOf(defaultAfter)).toEqual([])
    expect(itemsOf(dismissedList).map((item) => item.id)).toEqual([id])
    expect(itemsOf(suggestedList)).toEqual([])
    expect(badStatus.status).toBe(400)
  })

  it('rejects_card_account', async () => {
    const h = await home()
    const card = await addAccount(h.tenant.id, 'credit_card', 'Card A')
    const removed = await addAccount(h.tenant.id, 'savings', 'Old account')
    await sql`update finance_accounts set deleted_at = now() where id = ${removed}`
    const item = data<{ id: string }>(await createItem(h))

    const onCard = await createItem(h, { accountId: card })
    const onRemoved = await createItem(h, { accountId: removed })
    const onForeign = await createItem(h, { accountId: randomUUID() })
    const moved = await patchItem(h, item.id, { accountId: card })
    const badCategory = await createItem(h, { categoryId: randomUUID() })

    for (const response of [onCard, onRemoved, onForeign, moved]) {
      expect(response.status).toBe(400)
      expect(errors(response).accountId).toHaveLength(1)
    }
    expect(badCategory.status).toBe(400)
    expect(errors(badCategory).categoryId).toHaveLength(1)
  })

  it('rejects_bad_schedule', async () => {
    const h = await home()
    const item = data<{ id: string }>(await createItem(h))
    const bodies: Record<string, unknown>[] = [
      { schedule: { kind: 'monthly', day: 32 } },
      { schedule: { kind: 'monthly', day: 0 } },
      { schedule: { kind: 'every_n_months', n: 1, day: 5 } },
      { schedule: { kind: 'every_n_months', n: 13, day: 5 } },
      { schedule: { kind: 'yearly', month: 13, day: 5 } },
      { schedule: { kind: 'once', on: '2027-02-30' } },
      { schedule: { kind: 'once', on: 'tomorrow' } },
      { schedule: { kind: 'weekly', day: 1 } },
      { schedule: { kind: 'monthly', day: 5, extra: true } },
      { startsOn: '2027-02-30' },
      { name: '' },
      { name: 'x'.repeat(81) },
      { amountMinor: 0 },
      { amountMinor: 1.5 },
      { direction: 'sideways' },
      { startsOn: '2026-06-01', endsOn: '2026-05-31' },
    ]

    for (const body of bodies) {
      const response = await createItem(h, body)
      expect(response.status, JSON.stringify(body)).toBe(400)
    }
    const endsBeforeStored = await patchItem(h, item.id, {
      endsOn: '2025-12-31',
    })
    const sameDay = await createItem(h, {
      startsOn: '2026-06-01',
      endsOn: '2026-06-01',
    })

    expect(endsBeforeStored.status).toBe(400)
    expect(errors(endsBeforeStored).endsOn).toHaveLength(1)
    expect(sameDay.status).toBe(201)
  })

  it('rejects_once_outside_period', async () => {
    const h = await home()
    const once = { kind: 'once', on: '2027-02-10' }
    const ok = await createItem(h, { schedule: once, startsOn: '2027-02-10', endsOn: '2027-02-10' })
    const id = data<{ id: string }>(ok).id

    const before = await createItem(h, { schedule: once, startsOn: '2027-02-11' })
    const after = await createItem(h, {
      schedule: once,
      startsOn: '2027-01-01',
      endsOn: '2027-02-09',
    })
    const movedOut = await patchItem(h, id, { schedule: { kind: 'once', on: '2027-03-01' } })
    const periodMovedOut = await patchItem(h, id, {
      startsOn: '2027-02-10',
      endsOn: '2027-02-10',
      schedule: { kind: 'once', on: '2027-02-10' },
    })
    const endsMoved = await patchItem(h, id, { startsOn: '2027-02-11', endsOn: null })
    const movedIn = await patchItem(h, id, { schedule: { kind: 'once', on: '2027-02-10' } })

    expect(ok.status).toBe(201)
    for (const response of [before, after, movedOut, endsMoved]) {
      expect(response.status).toBe(400)
      expect(errors(response).schedule).toHaveLength(1)
    }
    expect(periodMovedOut.status).toBe(200)
    expect(movedIn.status).toBe(200)
  })

  it('viewer_cannot_write', async () => {
    const h = await home()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: h.tenant.id,
      role: 'viewer',
    })
    const viewerToken = strongSessionToken(viewer)
    const id = data<{ id: string }>(await createItem(h)).id

    const read = await listItems(h, '', viewerToken)
    const refusedCreate = await createItem(h, {}, viewerToken)
    const refusedPatch = await patchItem(h, id, { name: 'Nope' }, viewerToken)
    const refusedDelete = await request(app)
      .delete(path(h, `/${id}`))
      .set('Authorization', `Bearer ${viewerToken}`)

    expect(read.status).toBe(200)
    expect(itemsOf(read)).toHaveLength(1)
    expect(refusedCreate.status).toBe(403)
    expect(refusedPatch.status).toBe(403)
    expect(refusedDelete.status).toBe(403)
  })

  it('non_member_404', async () => {
    const h = await home()
    const id = data<{ id: string }>(await createItem(h)).id
    const stranger = strongSessionToken(await createTrackedUser())

    const read = await listItems(h, '', stranger)
    const create = await createItem(h, {}, stranger)
    const patch = await patchItem(h, id, { name: 'Nope' }, stranger)
    const missing = await patchItem(h, randomUUID(), { name: 'Nope' })

    expect(read.status).toBe(404)
    expect(create.status).toBe(404)
    expect(patch.status).toBe(404)
    expect(missing.status).toBe(404)
  })

  it('next_on_computed', async () => {
    const h = await home()
    await createItem(h, {
      name: 'Past once',
      schedule: { kind: 'once', on: '2020-01-01' },
      startsOn: '2020-01-01',
    })
    await createItem(h, { name: 'Ended', startsOn: '2019-01-01', endsOn: '2020-12-31' })
    await createItem(h, {
      name: 'Far once',
      schedule: { kind: 'once', on: '2099-04-01' },
      startsOn: '2099-04-01',
    })
    await createItem(h, {
      name: 'Yearly',
      schedule: { kind: 'yearly', month: 3, day: 10 },
    })

    const items = itemsOf(await listItems(h))

    const byName = new Map(items.map((item) => [item.name, item.nextOn]))
    expect(byName.get('Past once')).toBeNull()
    expect(byName.get('Ended')).toBeNull()
    expect(byName.get('Far once')).toBe('2099-04-01')
    expect(byName.get('Yearly')).toMatch(/^\d{4}-03-10$/)
    expect((byName.get('Yearly') ?? '') >= new Date().toISOString().slice(0, 10)).toBe(true)
  })
})
