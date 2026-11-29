/**
 * @file Changing passkeys once an account holds one needs a passkey session:
 * an email link or Google session may enrol only the first passkey (trust on
 * first use), and that enrolment notifies the user's fellow workspace members,
 * so mailbox access alone cannot swap in an attacker's passkey unseen. Every
 * session comes from its real sign-in route; a software authenticator makes
 * real WebAuthn responses.
 */
import { randomUUID } from 'node:crypto'
import type { Response } from 'supertest'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import { PASSKEY_SIGN_IN_REQUIRED_CODE } from '@/constants/auth.constants'
import type { NotificationJobData } from '@/jobs/notification.job'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserRepository } from '@/repositories/user.repository'
import { sql } from '@/services/database.service'
import {
  closeQueue,
  getAuthEmailQueue,
  getEmailQueue,
  getNotificationQueue,
} from '@/services/queue.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { SoftwareAuthenticator } from '../../helpers/passkey-authenticator'
import { passkeyCount, seedPasskey } from '../../helpers/passkey-rows'
import { expectNoJob, queuedJobs, waitForJob } from '../../helpers/queue-jobs'
import { request } from '../../helpers/request'
import { clearRateLimiter, signInByLink } from '../../helpers/sign-in'

const app = createApp()
const tenantRepository = new TenantRepository()
const userRepository = new UserRepository()
const PASSKEYS = '/api/v1/auth/passkeys'

const usedEmails: string[] = []
const createdTenantIds: string[] = []

beforeEach(async () => {
  await clearRateLimiter('passkey-manage')
  await clearRateLimiter('passkey-sign-in')
  await clearRateLimiter('passkey-sign-in-options')
  await getNotificationQueue().obliterate({ force: true })
})

afterEach(async () => {
  await truncateAuditLogs()
  if (createdTenantIds.length > 0) {
    await sql`delete from tenants where id = any(${createdTenantIds})`
    createdTenantIds.length = 0
  }
  if (usedEmails.length > 0) {
    await sql`delete from email_messages where recipient = any(${usedEmails})`
    await sql`delete from users where email = any(${usedEmails})`
    usedEmails.length = 0
  }
})

afterAll(async () => {
  await getNotificationQueue().obliterate({ force: true })
  await getEmailQueue().obliterate({ force: true })
  await getAuthEmailQueue().obliterate({ force: true })
  await closeQueue()
})

/**
 * The envelope fields these tests read.
 */
interface Envelope {
  code?: string
  data: {
    challengeId: string
    options: { challenge: string }
    accessToken: string
    passkey: { id: string }
    passkeys: { id: string }[]
  }
}

/**
 * Read a response's JSON body as the envelope.
 * @param response - The supertest response.
 * @returns The typed body.
 */
function envelope(response: Response): Envelope {
  return response.body as Envelope
}

/**
 * A fresh tracked address.
 * @returns The address.
 */
function newEmail(): string {
  const email = `pk-strong-${randomUUID()}@example.test`
  usedEmails.push(email)
  return email
}

/**
 * Assert the strong-session refusal.
 * @param response - The response.
 */
function expectPasskeySignInRequired(response: Response): void {
  expect(response.status).toBe(403)
  expect(envelope(response).code).toBe(PASSKEY_SIGN_IN_REQUIRED_CODE)
}

/**
 * Ask for registration options.
 * @param token - The bearer.
 * @returns The response.
 */
function registrationOptions(token: string): Promise<Response> {
  return request(app)
    .post(`${PASSKEYS}/registration/options`)
    .set('Authorization', `Bearer ${token}`)
    .send({ app: 'web' })
}

/**
 * Post a registration verify.
 * @param token - The bearer.
 * @param challengeId - The challenge id the options answered.
 * @param challenge - The challenge, signed by the authenticator.
 * @param authenticator - The authenticator to register.
 * @returns The response.
 */
function registrationVerify(
  token: string,
  challengeId: string,
  challenge: string,
  authenticator: SoftwareAuthenticator
): Promise<Response> {
  return request(app)
    .post(`${PASSKEYS}/registration/verify`)
    .set('Authorization', `Bearer ${token}`)
    .send({ app: 'web', challengeId, response: authenticator.registrationResponse(challenge) })
}

/**
 * Register a passkey: options, then verify.
 * @param token - The bearer.
 * @param authenticator - The authenticator to register.
 * @returns The verify response.
 */
async function register(token: string, authenticator: SoftwareAuthenticator): Promise<Response> {
  const asked = await registrationOptions(token)
  expect(asked.status).toBe(200)
  return registrationVerify(
    token,
    envelope(asked).data.challengeId,
    envelope(asked).data.options.challenge,
    authenticator
  )
}

/**
 * Delete a passkey.
 * @param token - The bearer.
 * @param passkeyId - The passkey's id.
 * @returns The response.
 */
function deletePasskey(token: string, passkeyId: string): Promise<Response> {
  return request(app)
    .delete(`${PASSKEYS}/${passkeyId}?app=web`)
    .set('Authorization', `Bearer ${token}`)
}

/**
 * Sign in with a passkey through the real routes.
 * @param authenticator - The authenticator holding the passkey.
 * @returns The access token.
 */
async function signInByPasskey(authenticator: SoftwareAuthenticator): Promise<string> {
  const asked = await request(app).post(`${PASSKEYS}/sign-in/options`).send({})
  const verified = await request(app)
    .post(`${PASSKEYS}/sign-in/verify`)
    .send({
      app: 'web',
      challengeId: envelope(asked).data.challengeId,
      response: authenticator.assertionResponse(envelope(asked).data.options.challenge),
    })
  expect(verified.status).toBe(200)
  return envelope(verified).data.accessToken
}

/**
 * A user who enrolled one passkey from a link session.
 * @returns The link token, the authenticator, the passkey's id and the user's id.
 */
async function enrolledByLink(): Promise<{
  linkToken: string
  authenticator: SoftwareAuthenticator
  passkeyId: string
  userId: string
}> {
  const { accessToken, userId } = await signInByLink(newEmail())
  const authenticator = new SoftwareAuthenticator()
  const created = await register(accessToken, authenticator)
  expect(created.status).toBe(201)
  return {
    linkToken: accessToken,
    authenticator,
    passkeyId: envelope(created).data.passkey.id,
    userId,
  }
}

/**
 * The member-passkey notification jobs on the queue.
 * @returns Their payloads.
 */
async function memberNotices(): Promise<NotificationJobData[]> {
  const jobs = await queuedJobs<NotificationJobData>(getNotificationQueue())
  return jobs.map((job) => job.data).filter((data) => data.type === 'member_passkey_created')
}

describe('passkey changes once a passkey is enrolled', () => {
  it('a user with zero passkeys can enrol from a link session', async () => {
    const { userId } = await enrolledByLink()

    expect(await passkeyCount(userId)).toBe(1)
  })

  it('a link session for a user with a passkey cannot get registration options', async () => {
    const { linkToken } = await enrolledByLink()

    expectPasskeySignInRequired(await registrationOptions(linkToken))
  })

  it('a link session for a user with a passkey cannot verify a registration', async () => {
    // Options while the account has none, then a passkey appears before the verify: the verify re-checks under the lock.
    const { accessToken, userId } = await signInByLink(newEmail())
    const asked = await registrationOptions(accessToken)
    expect(asked.status).toBe(200)
    await seedPasskey(userId)

    const verified = await registrationVerify(
      accessToken,
      envelope(asked).data.challengeId,
      envelope(asked).data.options.challenge,
      new SoftwareAuthenticator()
    )

    expectPasskeySignInRequired(verified)
    expect(await passkeyCount(userId)).toBe(1)
  })

  it('a link session for a user with a passkey cannot delete a passkey', async () => {
    const { linkToken, passkeyId, userId } = await enrolledByLink()

    expectPasskeySignInRequired(await deletePasskey(linkToken, passkeyId))
    expect(await passkeyCount(userId)).toBe(1)
  })

  it('a passkey session can get options, verify a registration and delete a passkey', async () => {
    const { authenticator, passkeyId, userId } = await enrolledByLink()
    const strong = await signInByPasskey(authenticator)

    const created = await register(strong, new SoftwareAuthenticator())
    expect(created.status).toBe(201)
    expect(await passkeyCount(userId)).toBe(2)

    const deleted = await deletePasskey(strong, passkeyId)
    expect(deleted.status).toBe(200)
    expect(await passkeyCount(userId)).toBe(1)
  })
})

/**
 * A workspace holding the user and one fellow member.
 * @param userId - The user who will enrol.
 * @returns The fellow member's id and address.
 */
async function workspaceWithFellow(userId: string): Promise<{ id: string; email: string }> {
  const fellowEmail = newEmail()
  const fellow = await userRepository.create({ email: fellowEmail, emailVerifiedAt: new Date() })
  const tenant = await tenantRepository.create({
    name: 'Household',
    slug: `pk-strong-${randomUUID()}`,
    ownerId: userId,
  })
  createdTenantIds.push(tenant.id)
  await sql`insert into user_memberships (user_id, tenant_id, role) values (${fellow.id}, ${tenant.id}, 'viewer')`
  return { id: fellow.id, email: fellowEmail }
}

describe('the member notice for a first passkey enrolled without one', () => {
  it('bootstrap enrolment notifies the other workspace member, once, by in-app and email', async () => {
    const { accessToken, userId } = await signInByLink(newEmail())
    const fellow = await workspaceWithFellow(userId)

    const created = await register(accessToken, new SoftwareAuthenticator())
    expect(created.status).toBe(201)

    const job = await waitForJob<NotificationJobData>(
      getNotificationQueue(),
      (data) => data.type === 'member_passkey_created'
    )
    expect(job.data.userId).toBe(fellow.id)
    expect(job.data.email).toMatchObject({
      to: fellow.email,
      templateKey: 'member_passkey_created',
    })
    expect(job.data.metadata).toStrictEqual({
      templateKey: 'member_passkey_created',
      memberUserId: userId,
    })
    const notices = await memberNotices()
    expect(notices).toHaveLength(1)
  })

  it('passkey-session enrolment does not notify members', async () => {
    const { accessToken, userId } = await signInByLink(newEmail())
    const authenticator = new SoftwareAuthenticator()
    const first = await register(accessToken, authenticator)
    expect(first.status).toBe(201)
    await workspaceWithFellow(userId)
    await getNotificationQueue().obliterate({ force: true })
    const strong = await signInByPasskey(authenticator)

    const created = await register(strong, new SoftwareAuthenticator())
    expect(created.status).toBe(201)

    await expectNoJob<NotificationJobData>(
      getNotificationQueue(),
      (data) => data.type === 'member_passkey_created'
    )
  })
})
