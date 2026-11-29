/**
 * @file `requireStrongSession` behind the real `requireAuth`, on a test-only
 * probe router: no finance route exists yet, so the gate is mounted on a bare
 * `express()` app. Every session comes from its real sign-in path (a link
 * verify, a Google sign-in, a passkey sign-in) and is then refreshed or
 * stepped up for real, so a path that stamps the wrong method fails here. The
 * invitation confirm's `email_link` is pinned in invitation-confirm.test.ts.
 * Hand-signed tokens cover forged and malformed `amr` claims only.
 */
import { randomUUID } from 'node:crypto'
import express, { type Express, type Request, type Response } from 'express'
import jwt from 'jsonwebtoken'
import type { Profile as GoogleProfile } from 'passport-google-oauth20'
import type { Response as TestResponse } from 'supertest'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createApp } from '@/app'
import { getEnv } from '@/configs/env.config'
import { PASSKEY_SIGN_IN_REQUIRED_CODE } from '@/constants/auth.constants'
import { RATE_LIMITS } from '@/constants/rate-limit.constants'
import { requireAuth } from '@/middlewares/auth.middleware'
import { errorHandler } from '@/middlewares/error.middleware'
import { requestContext } from '@/middlewares/request-context.middleware'
import { requestId } from '@/middlewares/request-id.middleware'
import { requireStrongSession } from '@/middlewares/strong-session.middleware'
import { UserRepository } from '@/repositories/user.repository'
import { refresh } from '@/services/auth.service'
import { sql } from '@/services/database.service'
import { completeGoogleSignIn } from '@/services/google-auth.service'
import { issueLinkToken } from '@/services/link-token.service'
import { closeQueue, getAuthEmailQueue, getEmailQueue } from '@/services/queue.service'
import { issueRefreshToken, signAccessToken } from '@/services/session.service'
import { confirmStepUpLink } from '@/services/step-up.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { SoftwareAuthenticator } from '../../helpers/passkey-authenticator'
import { testRefreshCookie } from '../../helpers/refresh-cookie'
import { request } from '../../helpers/request'
import { WEB_CLIENT } from '../../helpers/session-client'
import { clearRateLimiter, signInByLink } from '../../helpers/sign-in'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const userRepository = new UserRepository()
const PASSKEYS = '/api/v1/auth/passkeys'
const COPY =
  "Sign in with your passkey to see household finances. Add one in Security settings if you haven't."

afterAll(async () => {
  await getEmailQueue().obliterate({ force: true })
  await getAuthEmailQueue().obliterate({ force: true })
  await closeQueue()
})

const usedEmails: string[] = []

beforeEach(async () => {
  await clearRateLimiter('passkey-sign-in')
  await clearRateLimiter('passkey-sign-in-options')
  await clearRateLimiter('passkey-manage')
  await clearRateLimiter('passkey-step-up')
  await clearRateLimiter(RATE_LIMITS.signInLinkVerify.name)
  await clearRateLimiter('refresh')
})

afterEach(async () => {
  await truncateAuditLogs()
  if (usedEmails.length === 0) return
  await sql`delete from email_messages where recipient = any(${usedEmails})`
  await sql`delete from users where email = any(${usedEmails})`
  usedEmails.length = 0
})

/**
 * A fresh tracked address.
 * @returns The address.
 */
function newEmail(): string {
  const email = `strong-session-${randomUUID()}@example.test`
  usedEmails.push(email)
  return email
}

/**
 * The envelope fields these tests read.
 */
interface Envelope {
  message: string
  code?: string
  data: {
    challengeId: string
    options: { challenge: string }
    accessToken: string
  }
}

/**
 * Read a response's JSON body as the envelope.
 * @param response - The supertest response.
 * @returns The typed body.
 */
function envelope(response: { body: unknown }): Envelope {
  return response.body as Envelope
}

/**
 * The probe app: the real `requireAuth`, then the gate, then a handler that
 * answers 200. Not a production route.
 * @returns The app, not listening.
 */
function probeApp(): Express {
  const probe = express()
  probe.use(requestId)
  probe.use(requestContext)
  probe.get('/finance/probe', requireAuth, requireStrongSession, (_request, response) => {
    response.json({ ok: true })
  })
  probe.use(errorHandler)
  return probe
}

const probe = probeApp()

/**
 * Call the probe with a bearer token.
 * @param token - The access token.
 * @returns The response.
 */
function callProbe(token: string): Promise<TestResponse> {
  return request(probe).get('/finance/probe').set('Authorization', `Bearer ${token}`)
}

/**
 * Call the probe with a bearer token and read its status.
 * @param token - The access token.
 * @returns The status code.
 */
async function probeStatus(token: string): Promise<number> {
  const response = await callProbe(token)
  return response.status
}

/**
 * Assert the gate's refusal.
 * @param response - The probe's response.
 */
function expectRefused(response: TestResponse): void {
  expect(response.status).toBe(403)
  expect(envelope(response).code).toBe(PASSKEY_SIGN_IN_REQUIRED_CODE)
  expect(envelope(response).message).toBe(COPY)
}

/**
 * The refresh cookie a response set, as `name=value` for a `Cookie` header.
 * @param response - The supertest response.
 * @returns The pair.
 * @throws {Error} When the response set no refresh cookie.
 */
function refreshCookieOf(response: TestResponse): string {
  const { name } = testRefreshCookie()
  const lines = response.headers['set-cookie'] as unknown as string[] | undefined
  const pair = lines
    ?.map((line) => line.split(';', 1)[0] ?? '')
    .findLast((candidate) => candidate.startsWith(`${name}=`))
  if (pair === undefined) throw new Error('no refresh cookie was set')
  return pair
}

/**
 * Register a passkey for the bearer's user through the real routes.
 * @param token - A recent access token for the user.
 * @param authenticator - The software authenticator to register.
 */
async function registerPasskey(token: string, authenticator: SoftwareAuthenticator): Promise<void> {
  const asked = await request(app)
    .post(`${PASSKEYS}/registration/options`)
    .set('Authorization', `Bearer ${token}`)
    .send({ app: 'web' })
  const created = await request(app)
    .post(`${PASSKEYS}/registration/verify`)
    .set('Authorization', `Bearer ${token}`)
    .send({
      app: 'web',
      challengeId: envelope(asked).data.challengeId,
      response: authenticator.registrationResponse(envelope(asked).data.options.challenge),
    })
  expect(created.status).toBe(201)
}

/**
 * Sign in with a passkey through the real routes.
 * @param authenticator - The authenticator holding the passkey.
 * @returns The access token and the refresh cookie as `name=value`.
 */
async function signInByPasskey(
  authenticator: SoftwareAuthenticator
): Promise<{ accessToken: string; refreshCookie: string }> {
  const asked = await request(app).post(`${PASSKEYS}/sign-in/options`).send({})
  const verified = await request(app)
    .post(`${PASSKEYS}/sign-in/verify`)
    .send({
      app: 'web',
      challengeId: envelope(asked).data.challengeId,
      response: authenticator.assertionResponse(envelope(asked).data.options.challenge),
    })
  expect(verified.status).toBe(200)
  return {
    accessToken: envelope(verified).data.accessToken,
    refreshCookie: refreshCookieOf(verified),
  }
}

/**
 * A user with a passkey, made by a link sign-in that then registers one.
 * @returns The authenticator, the address and the link session.
 */
async function userWithPasskey(): Promise<{
  authenticator: SoftwareAuthenticator
  email: string
  link: { accessToken: string; refreshCookie: string; userId: string }
}> {
  const email = newEmail()
  const link = await signInByLink(email)
  const authenticator = new SoftwareAuthenticator()
  await registerPasskey(link.accessToken, authenticator)
  return { authenticator, email, link }
}

/**
 * Refresh through the real route with a refresh cookie.
 * @param cookie - The refresh cookie as `name=value`.
 * @returns The new access token.
 */
async function refreshOverHttp(cookie: string): Promise<string> {
  const refreshed = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie)
  expect(refreshed.status).toBe(200)
  return envelope(refreshed).data.accessToken
}

/**
 * Step up by passkey through the real routes.
 * @param token - The session's access token.
 * @param authenticator - The authenticator holding the user's passkey.
 * @returns The new access token.
 */
async function stepUpByPasskey(token: string, authenticator: SoftwareAuthenticator) {
  const asked = await request(app)
    .post(`${PASSKEYS}/step-up/options`)
    .set('Authorization', `Bearer ${token}`)
    .send({})
  const verified = await request(app)
    .post(`${PASSKEYS}/step-up/verify`)
    .set('Authorization', `Bearer ${token}`)
    .send({
      challengeId: envelope(asked).data.challengeId,
      response: authenticator.assertionResponse(envelope(asked).data.options.challenge),
    })
  expect(verified.status).toBe(200)
  return envelope(verified).data.accessToken
}

/**
 * The `sid` claim of an access token.
 * @param token - The JWT.
 * @returns The session id.
 */
function sidOf(token: string): string {
  const payload = jwt.decode(token) as { sid: string }
  return payload.sid
}

/**
 * A Google profile for a fresh verified address, the shape
 * `completeGoogleSignIn` receives.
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
 * Sign a token with this server's secret and algorithm, carrying any `amr`.
 * @param userId - The subject.
 * @param amr - The claim's value, of any shape.
 * @returns The signed token.
 */
function signedWithAmr(userId: string, amr: unknown): string {
  return jwt.sign({ sub: userId, sid: randomUUID(), amr }, getEnv().JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: 60,
  })
}

describe('requireStrongSession', () => {
  it('link session is refused with PASSKEY_SIGN_IN_REQUIRED', async () => {
    const { accessToken } = await signInByLink(newEmail())

    expectRefused(await callProbe(accessToken))
  })

  it('a refreshed link session is still refused', async () => {
    const { refreshCookie } = await signInByLink(newEmail())

    expectRefused(await callProbe(await refreshOverHttp(refreshCookie)))
  })

  it('google session is refused', async () => {
    const email = newEmail()
    const { refreshToken } = await completeGoogleSignIn(googleProfile(email), 'web')

    // Google signs no access token at sign-in: the client's first refresh does.
    const refreshed = await refresh(refreshToken.raw, 'web')

    expectRefused(await callProbe(refreshed.accessToken))
  })

  it('passkey session passes', async () => {
    const { authenticator } = await userWithPasskey()
    const { accessToken } = await signInByPasskey(authenticator)

    const response = await callProbe(accessToken)

    expect(response.status).toBe(200)
  })

  it('amr survives refresh rotation', async () => {
    const { authenticator } = await userWithPasskey()
    const { refreshCookie } = await signInByPasskey(authenticator)

    const first = await request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie)
    expect(first.status).toBe(200)
    const second = await refreshOverHttp(refreshCookieOf(first))

    expect(await probeStatus(envelope(first).data.accessToken)).toBe(200)
    expect(await probeStatus(second)).toBe(200)
  })

  it('a passkey step-up on a link session does not upgrade it', async () => {
    const { authenticator, link } = await userWithPasskey()

    const stepped = await stepUpByPasskey(link.accessToken, authenticator)

    expectRefused(await callProbe(stepped))
    expectRefused(await callProbe(await refreshOverHttp(link.refreshCookie)))
  })

  it('a passkey session keeps passing after a step-up, by passkey or by link', async () => {
    const { authenticator, email } = await userWithPasskey()
    const session = await signInByPasskey(authenticator)

    const byPasskey = await stepUpByPasskey(session.accessToken, authenticator)
    expect(await probeStatus(byPasskey)).toBe(200)

    const user = await userRepository.findByEmail(email)
    if (!user) throw new Error('no user')
    const sid = sidOf(session.accessToken)
    const { raw } = await issueLinkToken(
      { intent: 'step_up', email, app: 'web', userId: user.id, sessionId: sid },
      60_000
    )
    const byLink = await confirmStepUpLink(user.id, sid, raw)
    expect(await probeStatus(byLink.accessToken)).toBe(200)
  })

  it('a session from before the auth method was stored is refused after refresh', async () => {
    const email = newEmail()
    const user = await userRepository.create({ email, emailVerifiedAt: new Date() })
    const issued = await issueRefreshToken(user.id, randomUUID(), undefined, {
      client: WEB_CLIENT,
      authMethod: 'passkey',
    })
    await sql`update user_tokens set auth_method = null where session_id = ${issued.sessionId}`

    const refreshed = await refresh(issued.raw, 'web')

    expectRefused(await callProbe(refreshed.accessToken))
  })

  it.each([
    ['no amr', undefined],
    ['a string', 'passkey'],
    ['an empty list', []],
    ['an unknown method', ['sms']],
    ['passkey beside an unknown method', ['passkey', 'sms']],
    ['passkey twice', ['passkey', 'passkey']],
    ['a non-string', [1]],
  ])('refuses a correctly signed token with %s', async (_name, amr) => {
    const user = await userRepository.create({ email: newEmail(), emailVerifiedAt: new Date() })

    expectRefused(await callProbe(signedWithAmr(user.id, amr)))
  })

  it('refuses a forged passkey claim with a 401', async () => {
    const user = await userRepository.create({ email: newEmail(), emailVerifiedAt: new Date() })
    const forged = jwt.sign(
      { sub: user.id, sid: randomUUID(), amr: ['passkey'] },
      'ab'.repeat(32),
      {
        algorithm: 'HS256',
        expiresIn: 60,
      }
    )

    expect(await probeStatus(forged)).toBe(401)
  })

  it('answers 401 with no signed-in user', async () => {
    const bare = express()
    bare.get('/probe', requireStrongSession, (_request: Request, response: Response) => {
      response.json({ ok: true })
    })
    bare.use(errorHandler)

    const response = await request(bare).get('/probe')

    expect(response.status).toBe(401)
  })

  it('passes the strongSessionToken test helper, and refuses a plain token', async () => {
    const user = await userRepository.create({ email: newEmail(), emailVerifiedAt: new Date() })

    const plain = signAccessToken(user, randomUUID())

    expect(await probeStatus(strongSessionToken(user))).toBe(200)
    expectRefused(await callProbe(plain))
  })
})
