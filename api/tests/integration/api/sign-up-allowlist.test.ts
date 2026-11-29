/**
 * @file Invite-only sign-up and the one household: with
 * `SIGNUP_ALLOWED_EMAILS` set, a sign-in link request for an address with no
 * account and no pending invitation gets the usual 202 but no link and no
 * mail, a link minted for such an address creates no account, and Google
 * sign-in creates none either; an allowed address, an existing account and
 * an invitee are unaffected. With `SINGLE_HOUSEHOLD`, `POST /tenants`
 * refuses once a live customer tenant exists.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { Profile as GoogleProfile } from 'passport-google-oauth20'
import { afterAll, afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { createApp } from '@/app'
import { LINK_INVALID_CODE } from '@/constants/auth.constants'
import { RATE_LIMITS } from '@/constants/rate-limit.constants'
import { HOUSEHOLD_EXISTS_CODE } from '@/constants/tenant.constants'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import { completeGoogleSignIn } from '@/services/google-auth.service'
import { closeQueue, getAuthEmailQueue, getEmailQueue } from '@/services/queue.service'
import { requestSignInLink } from '@/services/sign-in-link.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { request } from '../../helpers/request'
import { clearRateLimiter, issueTestLink } from '../../helpers/sign-in'
import { strongSessionToken } from '../../helpers/strong-session'

// Fresh per run: a sign-in link's mail cooldown outlives the run in Redis.
const { ALLOWED } = vi.hoisted(() => ({
  ALLOWED: `owner-allowed-${globalThis.crypto.randomUUID()}@example.test`,
}))

vi.mock('@/configs/env.config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configs/env.config')>()
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      SIGNUP_ALLOWED_EMAILS: ` ${ALLOWED.toUpperCase()} , someone-else@example.test`,
      SINGLE_HOUSEHOLD: true,
    }),
  }
})

const app = createApp()
const tenantRepository = new TenantRepository()
const usedEmails: string[] = [ALLOWED]
const tenantIds: string[] = []

afterEach(async () => {
  await truncateAuditLogs()
  await sql`delete from user_tokens where email = any(${usedEmails})`
  await sql`delete from email_messages where recipient = any(${usedEmails})`
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await sql`delete from users where email = any(${usedEmails})`
  await deleteTrackedUsers()
})

afterAll(async () => {
  await getEmailQueue().obliterate({ force: true })
  await getAuthEmailQueue().obliterate({ force: true })
  await closeQueue()
})

/**
 * A fresh address for one test, recorded for cleanup.
 * @param label - A tag naming the test.
 * @returns The address, lowercase.
 */
function uniqueEmail(label: string): string {
  const email = `signup-${label}-${randomUUID()}@example.test`
  usedEmails.push(email)
  return email
}

/**
 * How many sign-in link rows an address holds.
 * @param email - The address.
 * @returns The count.
 */
async function linkCount(email: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from user_tokens
    where email = ${email.toLowerCase()} and purpose = 'sign_in_link'`
  return row?.count ?? 0
}

/**
 * Whether an account holds an address.
 * @param email - The address.
 * @returns True when a user row has it.
 */
async function hasAccount(email: string): Promise<boolean> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from users where email = ${email.toLowerCase()}`
  return (row?.count ?? 0) > 0
}

/**
 * A Google profile for a verified address.
 * @param email - The address.
 * @returns The profile.
 */
function googleProfile(email: string): GoogleProfile {
  const id = randomUUID()
  const nowSeconds = Math.floor(Date.now() / 1000)
  return {
    provider: 'google',
    id,
    displayName: 'Test User',
    profileUrl: `https://plus.google.com/${id}`,
    emails: [{ value: email, verified: true }],
    _raw: '{}',
    _json: {
      iss: 'https://accounts.google.com',
      aud: 'test-google-client-id',
      sub: id,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
      email,
      email_verified: true,
    },
  }
}

/**
 * A customer tenant owned by a fresh user, recorded for cleanup.
 * @returns The tenant id.
 */
async function customerTenant(): Promise<string> {
  const owner = await createTrackedUser()
  const tenant = await tenantRepository.create({
    name: 'The Household',
    slug: `household-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  return tenant.id
}

describe('sign-in link requests under SIGNUP_ALLOWED_EMAILS', () => {
  it('answers the usual 202 for an unknown address but issues and mails nothing', async () => {
    const email = uniqueEmail('stranger')
    // The route's own follow-up runs unawaited, so the reply is read on another address.
    const replied = uniqueEmail('stranger-reply')

    const response = await request(app).post('/api/v1/auth/link/request').send({ email: replied })
    await requestSignInLink({ email, app: 'web' })()

    expect(response.status).toBe(202)
    expect(response.body).toEqual({
      success: true,
      message: 'Check your inbox for a sign-in link.',
      statusCode: 202,
      data: null,
    })
    expect(await linkCount(email)).toBe(0)
    expect(await hasAccount(email)).toBe(false)
  })

  it('mails a link to an allowed address, compared without case or spaces', async () => {
    await requestSignInLink({ email: ALLOWED, app: 'web' })()

    expect(await linkCount(ALLOWED)).toBe(1)
  })

  it('mails a link to an address that already has an account', async () => {
    const email = uniqueEmail('existing')
    await createTrackedUser({ email })

    await requestSignInLink({ email, app: 'web' })()

    expect(await linkCount(email)).toBe(1)
  })

  it('mails a link to an address with a pending invitation', async () => {
    const email = uniqueEmail('invitee')
    const tenantId = await customerTenant()
    await sql`
      insert into tenant_invitations (tenant_id, email, role, token_hash, expires_at)
      values (${tenantId}, ${email}, 'editor',
              ${createHash('sha256').update(randomUUID()).digest('hex')}, now() + interval '7 days')`

    await requestSignInLink({ email, app: 'web' })()

    expect(await linkCount(email)).toBe(1)
  })

  it('creates no account when a link for an address outside the list is clicked', async () => {
    const email = uniqueEmail('minted')
    const token = await issueTestLink(email)
    await clearRateLimiter(RATE_LIMITS.signInLinkVerify.name)

    const response = await request(app).post('/api/v1/auth/link/verify').send({ token, email })

    expect(response.status).toBe(400)
    expect((response.body as { code: string }).code).toBe(LINK_INVALID_CODE)
    expect(await hasAccount(email)).toBe(false)
  })

  it('creates the account of an allowed address on its first click', async () => {
    const token = await issueTestLink(ALLOWED)
    await clearRateLimiter(RATE_LIMITS.signInLinkVerify.name)

    const response = await request(app)
      .post('/api/v1/auth/link/verify')
      .send({ token, email: ALLOWED })

    expect(response.status).toBe(200)
    expect(await hasAccount(ALLOWED)).toBe(true)
  })
})

describe('Google sign-in under SIGNUP_ALLOWED_EMAILS', () => {
  it('creates no account for an address outside the list', async () => {
    const email = uniqueEmail('google-stranger')

    await expect(completeGoogleSignIn(googleProfile(email), 'web')).rejects.toMatchObject({
      statusCode: 401,
      code: 'google_auth_failed',
    })
    expect(await hasAccount(email)).toBe(false)
  })

  it('creates the account of an allowed address and signs in an existing one', async () => {
    const existing = uniqueEmail('google-existing')
    await createTrackedUser({ email: existing })

    const created = await completeGoogleSignIn(googleProfile(ALLOWED), 'web')
    const signedIn = await completeGoogleSignIn(googleProfile(existing), 'web')

    expect(created.isNewUser).toBe(true)
    expect(signedIn.isNewUser).toBe(false)
  })
})

describe('POST /tenants under SINGLE_HOUSEHOLD', () => {
  it('refuses a second household with a 403 that names the next step', async () => {
    await customerTenant()
    const user = await createTrackedUser()

    const response = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${strongSessionToken(user)}`)
      .send({ name: 'Second Home', slug: `second-${randomUUID()}` })

    expect(response.status).toBe(403)
    expect(response.body).toMatchObject({
      code: HOUSEHOLD_EXISTS_CODE,
      message: 'This app already holds its one household. Ask its owner to invite you.',
    })
  })

  it('creates the first household', async () => {
    const spy = vi
      .spyOn(TenantRepository.prototype, 'hasLiveCustomerTenant')
      .mockResolvedValue(false)
    const user = await createTrackedUser()

    const response = await request(app)
      .post('/api/v1/tenants')
      .set('Authorization', `Bearer ${strongSessionToken(user)}`)
      .send({ name: 'First Home', slug: `first-${randomUUID()}` })

    spy.mockRestore()
    expect(response.status).toBe(201)
    tenantIds.push((response.body as { data: { id: string } }).data.id)
  })
})
