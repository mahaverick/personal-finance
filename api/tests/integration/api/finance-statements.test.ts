/**
 * @file The statement upload API: a PDF body is stored encrypted and queues an
 * import job, the same file twice is one row, a body that is not a PDF, or is
 * sent as another content type or over 15 MB, is refused, a retry starts only
 * from a state that can recover, and a delete removes the object and the row.
 */
import { randomUUID } from 'node:crypto'
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import type { Response } from 'supertest'
import { afterAll, afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { createApp } from '@/app'
import { getEnv } from '@/configs/env.config'
import {
  HOLDINGS_ACCOUNT_TAKES_XLSX_MESSAGE,
  STATEMENT_ACCOUNT_TAKES_PDF_MESSAGE,
  STATEMENT_FILE_TYPE_MISMATCH_CODE,
} from '@/constants/finance.constants'
import type { Tenant } from '@/database/models/tenant.model'
import type { User } from '@/database/models/user.model'
import { HttpError } from '@/errors/http-error'
import {
  STATEMENT_IMPORT_JOB,
  statementImportJobDefaults,
  type StatementImportJobData,
} from '@/jobs/statement-import.job'
import type { FinanceStatementView } from '@/presenters/finance.presenter'
import { TenantRepository } from '@/repositories/tenant.repository'
import { UserMembershipRepository } from '@/repositories/user-membership.repository'
import { sql } from '@/services/database.service'
import * as parserClient from '@/services/finance/parser-client.service'
import { importStatement } from '@/services/finance/statement-import.service'
import * as objectStorage from '@/services/object-storage.service'
import { deleteObject, getObject } from '@/services/object-storage.service'
import { closeQueue, getStatementImportQueue } from '@/services/queue.service'
import { truncateAuditLogs } from '../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'
import { queuedJobs } from '../../helpers/queue-jobs'
import { request } from '../../helpers/request'
import { strongSessionToken } from '../../helpers/strong-session'

const app = createApp()
const tenantRepository = new TenantRepository()
const userMembershipRepository = new UserMembershipRepository()
const tenantIds: string[] = []
const storedKeys: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(storedKeys.splice(0).map((key) => deleteObject(key)))
  await truncateAuditLogs()
  await getStatementImportQueue().obliterate({ force: true })
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

afterAll(async () => {
  await closeQueue()
})

/**
 * A response envelope, read with `data` as `T`.
 */
interface Envelope<T> {
  data: T
  message?: string
  code?: string
}

/**
 * The statement a response carries.
 * @param response - The supertest response.
 * @returns The view, with the duplicate flag an upload adds.
 */
function statementOf(response: Response): FinanceStatementView & { duplicate?: boolean } {
  return (response.body as Envelope<FinanceStatementView & { duplicate?: boolean }>).data
}

/**
 * A tiny synthetic PDF: the magic bytes and a marker, never a real statement.
 * @param marker - Text that makes the bytes unique.
 * @returns The bytes.
 */
function fakePdf(marker = randomUUID()): Buffer {
  return Buffer.from(`%PDF-1.7\n% synthetic ${marker}\n%%EOF\n`)
}

/**
 * A household, its owner and an HDFC savings account.
 */
async function household(): Promise<{
  owner: User
  token: string
  tenant: Tenant
  accountId: string
}> {
  const owner = await createTrackedUser({ firstName: 'Arun', lastName: 'Mehta' })
  const tenant = await tenantRepository.create({
    name: 'Statement Home',
    slug: `statements-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  const token = strongSessionToken(owner)
  const created = await request(app)
    .post(`/api/v1/tenants/${tenant.slug}/finance/accounts`)
    .set('Authorization', `Bearer ${token}`)
    .send({ institution: 'hdfc', kind: 'savings', name: 'HDFC Savings', numberMask: '1234' })
  const accountId = (created.body as Envelope<{ id: string }>).data.id
  return { owner, token, tenant, accountId }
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
 * Upload a PDF body to an account.
 * @param tenant - The household.
 * @param token - The caller's token.
 * @param accountId - The account.
 * @param body - The raw body.
 * @param contentType - The content type to send.
 * @returns The response.
 */
function upload(
  tenant: Tenant,
  token: string,
  accountId: string,
  body: Buffer,
  contentType = 'application/pdf'
) {
  return request(app)
    .post(financePath(tenant, `/accounts/${accountId}/statements`))
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', contentType)
    .send(body)
}

/**
 * Read the stored object's bytes straight from S3, without decrypting.
 * @param key - The object key.
 * @returns The raw bytes.
 */
async function readRaw(key: string): Promise<Buffer> {
  const env = getEnv()
  const client = new S3Client({
    ...(env.STORAGE_ENDPOINT ? { endpoint: env.STORAGE_ENDPOINT } : {}),
    region: env.STORAGE_REGION,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
  })
  try {
    const out = await client.send(new GetObjectCommand({ Bucket: env.STORAGE_BUCKET, Key: key }))
    return Buffer.from(await out.Body!.transformToByteArray())
  } finally {
    client.destroy()
  }
}

/**
 * The keys in the bucket under a household's statement prefix, listed straight from S3.
 * @param tenantId - The household.
 * @returns The keys.
 */
async function keysUnder(tenantId: string): Promise<string[]> {
  const env = getEnv()
  const client = new S3Client({
    ...(env.STORAGE_ENDPOINT ? { endpoint: env.STORAGE_ENDPOINT } : {}),
    region: env.STORAGE_REGION,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
  })
  try {
    const out = await client.send(
      new ListObjectsV2Command({
        Bucket: env.STORAGE_BUCKET,
        Prefix: `tenants/${tenantId}/statements/`,
      })
    )
    return (out.Contents ?? []).map((object) => object.Key ?? '')
  } finally {
    client.destroy()
  }
}

/**
 * The stored file key of a statement.
 * @param id - The statement id.
 * @returns The key.
 */
async function fileKeyOf(id: string): Promise<string> {
  const [row] = await sql<{ file_key: string }[]>`
    select file_key from finance_statements where id = ${id}`
  return row!.file_key
}

/**
 * Synthetic xlsx bytes: the zip magic and a marker, never a real export.
 * @param marker - Text that makes the bytes unique.
 * @returns The bytes.
 */
function fakeXlsx(marker = randomUUID()): Buffer {
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(marker)])
}

/**
 * Add a Zerodha broker account to a household.
 * @param tenant - The household.
 * @param token - The owner's token.
 * @returns The account id.
 */
async function brokerAccount(tenant: Tenant, token: string): Promise<string> {
  const created = await request(app)
    .post(financePath(tenant, '/accounts'))
    .set('Authorization', `Bearer ${token}`)
    .send({
      institution: 'zerodha',
      kind: 'broker',
      statementFormat: 'zerodha_holdings',
      name: 'Zerodha',
      numberMask: '1234',
    })
  expect(created.status).toBe(201)
  return (created.body as Envelope<{ id: string }>).data.id
}

/**
 * How many statements a household holds.
 * @param tenantId - The household.
 * @returns The count.
 */
async function statementCount(tenantId: string): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    select count(*)::int as count from finance_statements where tenant_id = ${tenantId}`
  return row!.count
}

describe('statement upload', () => {
  it('upload stores encrypted object and queues a job', async () => {
    const { token, tenant, accountId } = await household()
    const bytes = fakePdf()

    const response = await upload(tenant, token, accountId, bytes)

    expect(response.status).toBe(201)
    const statement = statementOf(response)
    expect(statement).toMatchObject({
      accountId,
      status: 'queued',
      byteSize: bytes.length,
      duplicate: false,
    })
    const key = await fileKeyOf(statement.id)
    expect(key).toBe(`tenants/${tenant.id}/statements/${statement.id}.pdf`)
    storedKeys.push(key)
    const stored = await getObject(key)
    const raw = await readRaw(key)
    expect(stored.equals(bytes)).toBe(true)
    expect(raw.includes(Buffer.from('synthetic'))).toBe(false)
    const jobs = await queuedJobs<StatementImportJobData>(getStatementImportQueue())
    expect(jobs.map((job) => [job.id, job.name, job.data])).toEqual([
      [statement.id, STATEMENT_IMPORT_JOB, { tenantId: tenant.id, statementId: statement.id }],
    ])
    expect(jobs[0]?.opts.attempts).toBe(statementImportJobDefaults.attempts)
    expect(JSON.stringify(response.body)).not.toContain(key)
    const audits = await sql<{ action: string; metadata: Record<string, unknown> }[]>`
      select action, metadata from audit_logs where tenant_id = ${tenant.id}
        and action = 'finance.statement_uploaded'`
    expect(audits).toHaveLength(1)
    expect(audits[0]!.metadata).toEqual({ accountId, byteSize: bytes.length })
  })

  it('same file twice returns duplicate and one row', async () => {
    const { token, tenant, accountId } = await household()
    const bytes = fakePdf()

    const first = await upload(tenant, token, accountId, bytes)
    const second = await upload(tenant, token, accountId, bytes)

    expect(second.status).toBe(200)
    expect((second.body as Envelope<unknown>).message).toBe('Already imported')
    expect(statementOf(second)).toMatchObject({ id: statementOf(first).id, duplicate: true })
    const [count] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_statements where tenant_id = ${tenant.id}`
    expect(count!.count).toBe(1)
    const jobs = await queuedJobs<StatementImportJobData>(getStatementImportQueue())
    expect(jobs).toHaveLength(1)
  })

  it('non-PDF bytes are 400 NOT_A_PDF', async () => {
    const { token, tenant, accountId } = await household()

    const response = await upload(tenant, token, accountId, Buffer.from('plain text, not a pdf'))

    expect(response.status).toBe(400)
    expect((response.body as Envelope<unknown>).code).toBe('NOT_A_PDF')
    const [count] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_statements where tenant_id = ${tenant.id}`
    expect(count!.count).toBe(0)
  })

  describe('holdings exports', () => {
    const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

    it('an xlsx to a broker account is stored as .xlsx and queued', async () => {
      const { token, tenant } = await household()
      const brokerId = await brokerAccount(tenant, token)
      const bytes = fakeXlsx()

      const response = await upload(tenant, token, brokerId, bytes, XLSX_TYPE)

      expect(response.status).toBe(201)
      const statement = statementOf(response)
      const key = await fileKeyOf(statement.id)
      storedKeys.push(key)
      expect(key).toBe(`tenants/${tenant.id}/statements/${statement.id}.xlsx`)
      const stored = await getObject(key)
      expect(stored.equals(bytes)).toBe(true)
      const jobs = await queuedJobs<StatementImportJobData>(getStatementImportQueue())
      expect(jobs.map((job) => job.id)).toEqual([statement.id])
    })

    it('an xlsx to a savings account is a 400 file-type mismatch and stores nothing', async () => {
      const { token, tenant, accountId } = await household()

      const response = await upload(tenant, token, accountId, fakeXlsx(), XLSX_TYPE)

      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({
        code: STATEMENT_FILE_TYPE_MISMATCH_CODE,
        message: STATEMENT_ACCOUNT_TAKES_PDF_MESSAGE,
      })
      expect(await statementCount(tenant.id)).toBe(0)
      expect(await keysUnder(tenant.id)).toEqual([])
      expect(await queuedJobs(getStatementImportQueue())).toHaveLength(0)
    })

    it('a PDF to a broker account is a 400 file-type mismatch and stores nothing', async () => {
      const { token, tenant } = await household()
      const brokerId = await brokerAccount(tenant, token)

      const response = await upload(tenant, token, brokerId, fakePdf())

      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({
        code: STATEMENT_FILE_TYPE_MISMATCH_CODE,
        message: HOLDINGS_ACCOUNT_TAKES_XLSX_MESSAGE,
      })
      expect(await statementCount(tenant.id)).toBe(0)
      expect(await keysUnder(tenant.id)).toEqual([])
    })

    it('PK bytes sent as text/plain are 415', async () => {
      const { token, tenant } = await household()
      const brokerId = await brokerAccount(tenant, token)

      const response = await upload(tenant, token, brokerId, fakeXlsx(), 'text/plain')

      expect(response.status).toBe(415)
    })

    it('a body that is neither a PDF nor a zip is 400 NOT_A_PDF', async () => {
      const { token, tenant } = await household()
      const brokerId = await brokerAccount(tenant, token)

      const response = await upload(tenant, token, brokerId, Buffer.from('nope'), XLSX_TYPE)

      expect(response.status).toBe(400)
      expect((response.body as Envelope<unknown>).code).toBe('NOT_A_PDF')
    })
  })

  it('multipart or JSON body is 415', async () => {
    const { token, tenant, accountId } = await household()

    const multipart = await upload(
      tenant,
      token,
      accountId,
      fakePdf(),
      'multipart/form-data; boundary=x'
    )
    const json = await upload(tenant, token, accountId, Buffer.from('{}'), 'application/json')
    const none = await request(app)
      .post(financePath(tenant, `/accounts/${accountId}/statements`))
      .set('Authorization', `Bearer ${token}`)

    expect([multipart.status, json.status, none.status]).toEqual([415, 415, 415])
  })

  it('over 15MB is 413', async () => {
    const { token, tenant, accountId } = await household()
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(15 * 1024 * 1024)])

    const response = await upload(tenant, token, accountId, big)

    expect(response.status).toBe(413)
  })

  it('a storage request that runs out of time is a 503 that keeps no row and no job', async () => {
    const { token, tenant, accountId } = await household()
    const bytes = fakePdf()
    const expired = new DOMException('The operation timed out.', 'TimeoutError')
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(expired))

    const timedOut = await upload(tenant, token, accountId, bytes)

    expect(spy).toHaveBeenCalledWith(getEnv().STORAGE_REQUEST_TIMEOUT_MS)
    expect(timedOut.status).toBe(503)
    expect((timedOut.body as Envelope<unknown>).code).toBe('STORAGE_TIMEOUT')
    expect(timedOut.headers['retry-after']).toBe('5')
    const [count] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_statements where tenant_id = ${tenant.id}`
    expect(count!.count).toBe(0)
    expect(await queuedJobs(getStatementImportQueue())).toHaveLength(0)
    expect(await keysUnder(tenant.id)).toEqual([])
    // Nothing stays locked: the same file uploads once storage answers again.
    spy.mockRestore()
    const retried = await upload(tenant, token, accountId, bytes)
    expect(retried.status).toBe(201)
  })

  it('a put that storage kept but timed out on leaves no object, row or job', async () => {
    const { token, tenant, accountId } = await household()
    const realPut = objectStorage.putObject
    vi.spyOn(objectStorage, 'putObject').mockImplementation(async (key, plain) => {
      await realPut(key, plain)
      throw new HttpError('Storage took too long.', 503, 'STORAGE_TIMEOUT')
    })

    const response = await upload(tenant, token, accountId, fakePdf())

    expect(response.status).toBe(503)
    expect((response.body as Envelope<unknown>).code).toBe('STORAGE_TIMEOUT')
    const [count] = await sql<{ count: number }[]>`
      select count(*)::int as count from finance_statements where tenant_id = ${tenant.id}`
    expect(count!.count).toBe(0)
    expect(await queuedJobs(getStatementImportQueue())).toHaveLength(0)
    expect(await keysUnder(tenant.id)).toEqual([])
  })

  it('a viewer and a non-member cannot upload', async () => {
    const { token, tenant, accountId } = await household()
    const viewer = await createTrackedUser()
    await userMembershipRepository.create({
      userId: viewer.id,
      tenantId: tenant.id,
      role: 'viewer',
    })
    const stranger = await createTrackedUser()

    const asViewer = await upload(tenant, strongSessionToken(viewer), accountId, fakePdf())
    const asStranger = await upload(tenant, strongSessionToken(stranger), accountId, fakePdf())
    const unknownAccount = await upload(tenant, token, randomUUID(), fakePdf())

    expect([asViewer.status, asStranger.status, unknownAccount.status]).toEqual([403, 404, 404])
  })
})

describe('statement retry and delete', () => {
  it('retry only from allowed statuses', async () => {
    const { token, tenant, accountId } = await household()
    const created = statementOf(await upload(tenant, token, accountId, fakePdf()))
    /**
     * Ask for a retry of the uploaded statement.
     * @returns The response.
     */
    const retry = () =>
      request(app)
        .post(financePath(tenant, `/statements/${created.id}/retry`))
        .set('Authorization', `Bearer ${token}`)
        .send({})

    const fromQueued = await retry()
    await sql`update finance_statements set status = 'imported' where id = ${created.id}`
    const fromImported = await retry()
    await sql`update finance_statements set status = 'password_needed',
      status_detail = 'Save the password.' where id = ${created.id}`
    await getStatementImportQueue().obliterate({ force: true })
    const fromPassword = await retry()

    expect([fromQueued.status, fromImported.status, fromPassword.status]).toEqual([409, 409, 200])
    expect(statementOf(fromPassword)).toMatchObject({ status: 'queued', statusDetail: null })
    const jobs = await queuedJobs<StatementImportJobData>(getStatementImportQueue())
    expect(jobs.map((job) => job.data)).toEqual([{ tenantId: tenant.id, statementId: created.id }])
  })

  it('retry from parsing is refused while fresh and accepted once 15 minutes old', async () => {
    const { token, tenant, accountId } = await household()
    const created = statementOf(await upload(tenant, token, accountId, fakePdf()))
    /**
     * Ask for a retry of the uploaded statement.
     * @returns The response.
     */
    const retry = () =>
      request(app)
        .post(financePath(tenant, `/statements/${created.id}/retry`))
        .set('Authorization', `Bearer ${token}`)
        .send({})

    await sql`update finance_statements set status = 'parsing', updated_at = now() where id = ${created.id}`
    const fresh = await retry()
    await sql`update finance_statements set updated_at = now() - interval '16 minutes' where id = ${created.id}`
    const stuck = await retry()

    expect(fresh.status).toBe(409)
    expect((fresh.body as Envelope<unknown>).code).toBe('STATEMENT_NOT_RETRYABLE')
    expect(stuck.status).toBe(200)
    expect(statementOf(stuck)).toMatchObject({ status: 'queued', statusDetail: null })
    const jobs = await queuedJobs<StatementImportJobData>(getStatementImportQueue())
    expect(jobs.map((job) => job.id)).toContainEqual(
      expect.stringMatching(new RegExp(`^${created.id}-`))
    )
    const [audit] = await sql<{ metadata: unknown }[]>`
      select metadata from audit_logs where action = 'finance.statement_retried' and target_id = ${created.id}`
    expect(audit?.metadata).toEqual({ from: 'parsing' })
  })

  it('retry works again after a failed run left its job behind', async () => {
    const { token, tenant, accountId } = await household()
    const created = statementOf(await upload(tenant, token, accountId, fakePdf()))
    await sql`update finance_statements set status = 'failed' where id = ${created.id}`

    const response = await request(app)
      .post(financePath(tenant, `/statements/${created.id}/retry`))
      .set('Authorization', `Bearer ${token}`)
      .send({})

    expect(response.status).toBe(200)
    const jobs = await queuedJobs<StatementImportJobData>(getStatementImportQueue())
    expect(jobs).toHaveLength(2)
  })

  it('delete removes object and row', async () => {
    const { token, tenant, accountId } = await household()
    const created = statementOf(await upload(tenant, token, accountId, fakePdf()))
    const key = await fileKeyOf(created.id)
    await getObject(key)

    const response = await request(app)
      .delete(financePath(tenant, `/statements/${created.id}`))
      .set('Authorization', `Bearer ${token}`)
      .send()

    expect(response.status).toBe(200)
    await expect(getObject(key)).rejects.toThrow()
    const rows = await sql`select id from finance_statements where id = ${created.id}`
    expect(rows).toHaveLength(0)
    const audits = await sql`select id from audit_logs where tenant_id = ${tenant.id}
      and action = 'finance.statement_deleted' and target_id = ${created.id}`
    expect(audits).toHaveLength(1)
  })

  it("another household's statement is 404", async () => {
    const mine = await household()
    const theirs = await household()
    const created = statementOf(
      await upload(theirs.tenant, theirs.token, theirs.accountId, fakePdf())
    )

    const read = await request(app)
      .get(financePath(mine.tenant, `/statements/${created.id}`))
      .set('Authorization', `Bearer ${mine.token}`)
    const remove = await request(app)
      .delete(financePath(mine.tenant, `/statements/${created.id}`))
      .set('Authorization', `Bearer ${mine.token}`)
      .send()

    expect([read.status, remove.status]).toEqual([404, 404])
  })
})

/**
 * A holdings answer with no rows, dated one day.
 * @returns The parser's result.
 */
function emptyHoldings(): parserClient.HoldingsResult {
  const zero = { invested_minor: 0, present_minor: 0, pnl_minor: 0 }
  return {
    kind: 'holdings',
    format: 'zerodha_holdings',
    account_ref: 'AB1234',
    as_of: '2026-11-20',
    summary: { equity: zero, mutual_funds: zero, total: zero },
    holdings: [],
    reconciliation: { ok: true, checks: [], quantity_basis: 'held' },
  }
}

describe('holdings uploads: superseded and delete', () => {
  const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

  it('lists the replaced upload as superseded, and deleting the current one restores it', async () => {
    const { token, tenant } = await household()
    const brokerId = await brokerAccount(tenant, token)
    vi.spyOn(parserClient, 'parseStatement').mockResolvedValue({
      kind: 'parsed',
      result: emptyHoldings(),
    })
    const older = statementOf(await upload(tenant, token, brokerId, fakeXlsx(), XLSX_TYPE))
    const newer = statementOf(await upload(tenant, token, brokerId, fakeXlsx(), XLSX_TYPE))
    storedKeys.push(await fileKeyOf(older.id), await fileKeyOf(newer.id))
    await importStatement(tenant.id, older.id)
    await importStatement(tenant.id, newer.id)
    /**
     * The household's statements, newest first, as `[id, superseded]`.
     * @returns The pairs.
     */
    const listed = async () => {
      const response = await request(app)
        .get(financePath(tenant, `/statements?accountId=${brokerId}`))
        .set('Authorization', `Bearer ${token}`)
      return (response.body as Envelope<{ items: FinanceStatementView[] }>).data.items.map(
        (item) => [item.id, item.superseded]
      )
    }

    expect(await listed()).toEqual([
      [newer.id, false],
      [older.id, true],
    ])
    const removed = await request(app)
      .delete(financePath(tenant, `/statements/${newer.id}`))
      .set('Authorization', `Bearer ${token}`)

    expect(removed.status).toBe(200)
    expect(await listed()).toEqual([[older.id, false]])
    const dates = await sql`
      select 1 from finance_holding_snapshots where account_id = ${brokerId} and is_current`
    expect(dates).toHaveLength(1)
  })

  it('a PDF statement is never superseded', async () => {
    const { token, tenant, accountId } = await household()
    const created = statementOf(await upload(tenant, token, accountId, fakePdf()))

    expect(created.superseded).toBe(false)
  })
})

describe('statement reads', () => {
  it('lists newest first, filtered by account, and gets one', async () => {
    const { token, tenant, accountId } = await household()
    const first = statementOf(await upload(tenant, token, accountId, fakePdf()))
    const second = statementOf(await upload(tenant, token, accountId, fakePdf()))

    const listed = await request(app)
      .get(financePath(tenant, `/statements?accountId=${accountId}`))
      .set('Authorization', `Bearer ${token}`)
    const one = await request(app)
      .get(financePath(tenant, `/statements/${first.id}`))
      .set('Authorization', `Bearer ${token}`)

    expect(listed.status).toBe(200)
    const items = (listed.body as Envelope<{ items: FinanceStatementView[] }>).data.items
    expect(items.map((item) => item.id)).toEqual([second.id, first.id])
    expect(one.status).toBe(200)
    expect(statementOf(one).id).toBe(first.id)
    expect(JSON.stringify(listed.body)).not.toContain('fileKey')
  })
})
