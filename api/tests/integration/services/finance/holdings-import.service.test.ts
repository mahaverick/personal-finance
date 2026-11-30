/**
 * @file The holdings import against the real database, storage and queues,
 * with the parser stubbed by synthetic `HoldingsResult` JSON (fake client id,
 * symbols and round amounts): a snapshot and its rows are stored and made
 * current, a client id that is not the account's stores nothing, failing
 * checks keep the snapshot and ask for review, the latest upload of a date
 * wins whatever order imports run in, and a retry re-reads the stored .xlsx.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  HOLDINGS_REVIEW_EMAIL_MESSAGE,
  STATEMENT_ACCOUNT_MISMATCH_MESSAGE,
} from '@/constants/finance.constants'
import type { FinanceStatement } from '@/database/models/finance-statement.model'
import type { NotificationJobData } from '@/jobs/notification.job'
import { FinanceHoldingRepository } from '@/repositories/finance-holding.repository'
import { FinanceStatementRepository } from '@/repositories/finance-statement.repository'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import * as parserClient from '@/services/finance/parser-client.service'
import type {
  HoldingsResult,
  ParseOutcome,
  ParseResult,
} from '@/services/finance/parser-client.service'
import { importStatement } from '@/services/finance/statement-import.service'
import {
  deleteStatement,
  retryStatement,
  supersededStatementIds,
} from '@/services/finance/statement.service'
import { deleteObject, putObject } from '@/services/object-storage.service'
import { closeQueue, getNotificationQueue, getStatementImportQueue } from '@/services/queue.service'
import { truncateAuditLogs } from '../../../helpers/audit-log'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'
import { queuedJobs } from '../../../helpers/queue-jobs'

const tenantRepository = new TenantRepository()
const statementRepository = new FinanceStatementRepository()
const holdingRepository = new FinanceHoldingRepository()
const tenantIds: string[] = []
const storedKeys: string[] = []

beforeEach(async () => {
  await getNotificationQueue().obliterate({ force: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all(storedKeys.splice(0).map((key) => deleteObject(key)))
  await truncateAuditLogs()
  await getNotificationQueue().obliterate({ force: true })
  await getStatementImportQueue().obliterate({ force: true })
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

afterAll(async () => {
  await closeQueue()
})

/**
 * A household with an owner.
 */
interface Home {
  ownerId: string
  tenantId: string
}

/**
 * Create a household.
 * @returns Its owner and id.
 */
async function household(): Promise<Home> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Holdings Import Home',
    slug: `holdings-import-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  return { ownerId: owner.id, tenantId: tenant.id }
}

/**
 * Add an account.
 * @param home - The household.
 * @param kind - A Zerodha broker account (mask `1234`, the default) or an HDFC savings account (mask `1234`).
 * @returns The account id.
 */
async function addAccount(home: Home, kind: 'broker' | 'savings' = 'broker'): Promise<string> {
  const isBroker = kind === 'broker'
  const [row] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, statement_format, name, number_mask)
    values (${home.tenantId}, ${isBroker ? 'zerodha' : 'hdfc'}, ${kind},
            ${isBroker ? 'zerodha_holdings' : 'hdfc_savings'}, ${isBroker ? 'Zerodha' : 'Savings'}, '1234')
    returning id`
  return row!.id
}

/**
 * Upload a synthetic .xlsx for an account, straight to storage and the table.
 * @param home - The household.
 * @param accountId - The account.
 * @param extension - The stored object's extension.
 * @returns The queued statement.
 */
async function addUpload(
  home: Home,
  accountId: string,
  extension: 'xlsx' | 'pdf' = 'xlsx'
): Promise<FinanceStatement> {
  const id = randomUUID()
  const fileKey = `tenants/${home.tenantId}/statements/${id}.${extension}`
  await putObject(fileKey, Buffer.from(`PK synthetic ${id}`))
  storedKeys.push(fileKey)
  return statementRepository.insert({
    id,
    tenantId: home.tenantId,
    accountId,
    uploadedByUserId: home.ownerId,
    fileKey,
    fileSha256: id.replaceAll('-', '').padEnd(64, '0'),
    byteSize: 64,
    status: 'queued',
  })
}

/**
 * One synthetic holding row.
 * @param lineNo - Its line number in the snapshot (one numbering across both asset classes).
 * @param assetClass - Its asset class.
 * @returns The row.
 */
function holdingRow(lineNo: number, assetClass: 'equity' | 'mutual_fund') {
  return {
    asset_class: assetClass,
    symbol: `TESTCO${String(lineNo)}`,
    isin: `INE00000000${String(lineNo)}`,
    sector: null,
    instrument_type: null,
    quantity: '10.5',
    quantity_available: '10',
    quantity_long_term: null,
    quantity_pledged_margin: '0',
    quantity_pledged_loan: '0',
    quantity_discrepant: '0',
    average_price_minor: 10_000,
    last_price_minor: 12_000,
    invested_minor: 100_000,
    present_minor: 120_000,
    pnl_minor: 20_000,
    line_no: lineNo,
  }
}

/**
 * A synthetic holdings answer: two rows that reconcile.
 * @param overrides - Fields to replace.
 * @returns The result.
 */
function holdingsResult(overrides: Partial<HoldingsResult> = {}): HoldingsResult {
  const totals = { invested_minor: 100_000, present_minor: 120_000, pnl_minor: 20_000 }
  return {
    kind: 'holdings',
    format: 'zerodha_holdings',
    account_ref: 'AB1234',
    as_of: '2026-11-20',
    summary: {
      equity: totals,
      mutual_funds: totals,
      total: { invested_minor: 200_000, present_minor: 240_000, pnl_minor: 40_000 },
    },
    holdings: [holdingRow(1, 'equity'), holdingRow(2, 'mutual_fund')],
    reconciliation: {
      ok: true,
      checks: [{ name: 'total', expected_minor: 1, actual_minor: 1, difference_minor: 0 }],
      quantity_basis: 'held',
    },
    ...overrides,
  }
}

/**
 * Stub the parser with one answer for every call.
 * @param result - The parsed answer.
 * @returns The spy.
 */
function stubParser(result: HoldingsResult | ParseResult) {
  const outcome: ParseOutcome = { kind: 'parsed', result }
  return vi.spyOn(parserClient, 'parseStatement').mockResolvedValue(outcome)
}

/**
 * A statement as it is now.
 * @param home - The household.
 * @param id - The statement.
 * @returns The row.
 */
async function reload(home: Home, id: string): Promise<FinanceStatement> {
  const row = await statementRepository.findById(home.tenantId, id)
  if (!row) throw new Error('expected the statement')
  return row
}

/**
 * The current snapshots of an account, as `[statement id, is current]` pairs by upload.
 * @param accountId - The account.
 * @returns Every snapshot of the account.
 */
async function snapshotsOf(accountId: string) {
  return sql<{ statement_id: string; is_current: boolean; as_of: string }[]>`
    select s.statement_id, s.is_current, s.as_of::text as as_of
    from finance_holding_snapshots s join finance_statements f on f.id = s.statement_id
    where s.account_id = ${accountId} order by f.created_at`
}

describe('importing a holdings export', () => {
  it('imports_snapshot_and_rows', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const upload = await addUpload(home, accountId)
    stubParser(holdingsResult())

    await importStatement(home.tenantId, upload.id)

    expect(await reload(home, upload.id)).toMatchObject({
      status: 'imported',
      statusDetail: null,
      periodStart: '2026-11-20',
      periodEnd: '2026-11-20',
      parserFormat: 'zerodha_holdings',
      importedCount: 2,
      reconciliation: { ok: true, quantity_basis: 'held' },
    })
    expect(await snapshotsOf(accountId)).toEqual([
      { statement_id: upload.id, is_current: true, as_of: '2026-11-20' },
    ])
    const [view] = await holdingRepository.currentSnapshots(home.tenantId)
    expect(view?.holdings.map((each) => [each.symbol, each.quantity])).toEqual([
      ['TESTCO1', '10.5'],
      ['TESTCO2', '10.5'],
    ])
    const transactions =
      await sql`select 1 from finance_transactions where tenant_id = ${home.tenantId}`
    expect(transactions).toHaveLength(0)
  })

  it('stores both asset classes from one export without line-number collisions', async () => {
    // The parser's real answer for an invented two-equity, two-fund workbook; a parser test keeps it current.
    const body: unknown = JSON.parse(
      readFileSync('tests/fixtures/zerodha-holdings-parser-result.json', 'utf8')
    )
    const home = await household()
    const accountId = await addAccount(home)
    const upload = await addUpload(home, accountId)
    // The real client, so the answer goes through its schema too.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)))

    await importStatement(home.tenantId, upload.id)

    expect(await reload(home, upload.id)).toMatchObject({
      status: 'imported',
      statusDetail: null,
      importedCount: 4,
    })
    const rows = await sql<{ asset_class: string; symbol: string }[]>`
      select h.asset_class, h.symbol
      from finance_holdings h join finance_holding_snapshots s on s.id = h.snapshot_id
      where s.statement_id = ${upload.id} order by h.line_no`
    expect(rows.map((row) => [row.asset_class, row.symbol])).toEqual([
      ['equity', 'TESTCO'],
      ['equity', 'TESTCOB'],
      ['mutual_fund', 'TESTFUND'],
      ['mutual_fund', 'TESTFUNDB'],
    ])
  })

  it('mismatched_client_id_fails', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const upload = await addUpload(home, accountId)
    stubParser(holdingsResult({ account_ref: 'AB9999' }))

    await importStatement(home.tenantId, upload.id)

    expect(await reload(home, upload.id)).toMatchObject({
      status: 'account_mismatch',
      statusDetail: STATEMENT_ACCOUNT_MISMATCH_MESSAGE,
    })
    expect(await snapshotsOf(accountId)).toEqual([])
  })

  it('a holdings answer for a non-broker account stores nothing', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const upload = await addUpload(home, accountId)
    stubParser(holdingsResult())

    await importStatement(home.tenantId, upload.id)

    const after = await reload(home, upload.id)
    expect(after.status).toBe('account_mismatch')
    expect(await snapshotsOf(accountId)).toEqual([])
  })

  it('failed_checks_store_as_needs_review', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const upload = await addUpload(home, accountId)
    stubParser(
      holdingsResult({
        reconciliation: {
          ok: false,
          checks: [{ name: 'total', expected_minor: 5, actual_minor: 1, difference_minor: -4 }],
          quantity_basis: 'available',
        },
      })
    )

    await importStatement(home.tenantId, upload.id)

    const row = await reload(home, upload.id)
    expect(row).toMatchObject({
      status: 'needs_review',
      importedCount: 2,
      reconciliation: { ok: false, quantity_basis: 'available' },
    })
    expect(row.statusDetail).toBeTruthy()
    expect(await snapshotsOf(accountId)).toEqual([
      { statement_id: upload.id, is_current: true, as_of: '2026-11-20' },
    ])
  })

  it('reupload_same_date_supersedes', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const first = await addUpload(home, accountId)
    const second = await addUpload(home, accountId)
    stubParser(holdingsResult())

    await importStatement(home.tenantId, first.id)
    await importStatement(home.tenantId, second.id)

    expect(await snapshotsOf(accountId)).toEqual([
      { statement_id: first.id, is_current: false, as_of: '2026-11-20' },
      { statement_id: second.id, is_current: true, as_of: '2026-11-20' },
    ])
    const superseded = await supersededStatementIds(home.tenantId, [
      await reload(home, first.id),
      await reload(home, second.id),
    ])
    expect([...superseded]).toEqual([first.id])
  })

  it('retry_of_older_upload_does_not_win', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const older = await addUpload(home, accountId)
    const newer = await addUpload(home, accountId)
    await statementRepository.setStatus(home.tenantId, older.id, { status: 'failed' })
    stubParser(holdingsResult())
    await importStatement(home.tenantId, newer.id)

    await retryStatement({ userId: home.ownerId }, home.tenantId, older.id)
    await importStatement(home.tenantId, older.id)

    expect(await snapshotsOf(accountId)).toEqual([
      { statement_id: older.id, is_current: false, as_of: '2026-11-20' },
      { statement_id: newer.id, is_current: true, as_of: '2026-11-20' },
    ])
  })

  it('concurrent imports of one date, in any order, leave the latest upload current', async () => {
    // setCurrent has no lock of its own; the import's account row lock is what keeps these apart.
    const home = await household()
    const accountId = await addAccount(home)
    const uploads = [
      await addUpload(home, accountId),
      await addUpload(home, accountId),
      await addUpload(home, accountId),
    ]
    stubParser(holdingsResult())

    await Promise.all(
      uploads.toReversed().map((upload) => importStatement(home.tenantId, upload.id))
    )

    const rows = await snapshotsOf(accountId)
    expect(rows.map((row) => row.statement_id)).toEqual(uploads.map((upload) => upload.id))
    expect(rows.map((row) => row.is_current)).toEqual([false, false, true])
  })

  it('delete_current_restores_previous', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const older = await addUpload(home, accountId)
    const newer = await addUpload(home, accountId)
    stubParser(holdingsResult())
    await importStatement(home.tenantId, older.id)
    await importStatement(home.tenantId, newer.id)

    await deleteStatement({ userId: home.ownerId }, home.tenantId, newer.id)

    expect(await snapshotsOf(accountId)).toEqual([
      { statement_id: older.id, is_current: true, as_of: '2026-11-20' },
    ])
    expect(await holdingRepository.snapshotDates(home.tenantId)).toEqual(['2026-11-20'])
  })

  it('deleting a superseded upload leaves the current one', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const older = await addUpload(home, accountId)
    const newer = await addUpload(home, accountId)
    stubParser(holdingsResult())
    await importStatement(home.tenantId, older.id)
    await importStatement(home.tenantId, newer.id)

    await deleteStatement({ userId: home.ownerId }, home.tenantId, older.id)

    expect(await snapshotsOf(accountId)).toEqual([
      { statement_id: newer.id, is_current: true, as_of: '2026-11-20' },
    ])
  })

  it('delete_last_removes_date', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const only = await addUpload(home, accountId)
    stubParser(holdingsResult())
    await importStatement(home.tenantId, only.id)
    expect(await holdingRepository.snapshotDates(home.tenantId)).toEqual(['2026-11-20'])

    await deleteStatement({ userId: home.ownerId }, home.tenantId, only.id)

    expect(await holdingRepository.snapshotDates(home.tenantId)).toEqual([])
    expect(await snapshotsOf(accountId)).toEqual([])
  })

  it('a retry re-imports from the stored .xlsx object', async () => {
    const home = await household()
    const accountId = await addAccount(home)
    const upload = await addUpload(home, accountId)
    expect(upload.fileKey.endsWith('.xlsx')).toBe(true)
    const parse = vi
      .spyOn(parserClient, 'parseStatement')
      .mockResolvedValueOnce({ kind: 'rejected', code: 'unsupported_format', status: 422 })
      .mockResolvedValueOnce({ kind: 'parsed', result: holdingsResult() })
    await importStatement(home.tenantId, upload.id)
    const rejected = await reload(home, upload.id)
    expect(rejected.status).toBe('unsupported')

    await retryStatement({ userId: home.ownerId }, home.tenantId, upload.id)
    await importStatement(home.tenantId, upload.id)

    const retried = await reload(home, upload.id)
    expect(retried.status).toBe('imported')
    expect(parse).toHaveBeenCalledTimes(2)
    for (const [request] of parse.mock.calls) {
      expect(request.file.toString()).toBe(`PK synthetic ${upload.id}`)
    }
  })
})

/**
 * The notices the uploader was sent.
 * @param home - The household.
 * @returns The notification payloads.
 */
async function noticesFor(home: Home): Promise<NotificationJobData[]> {
  const jobs = await queuedJobs<NotificationJobData>(getNotificationQueue())
  return jobs.map((job) => job.data).filter((data) => data.userId === home.ownerId)
}

/**
 * Text that must never reach a notice: a symbol, an ISIN, a quantity or an amount.
 */
const FORBIDDEN_IN_NOTICE = /TESTCO|INE0000|10\.5|120000|1,200|AB1234/

describe('holdings notices', () => {
  it('an imported export tells the uploader the date and count only, in-app', async () => {
    const home = await household()
    const upload = await addUpload(home, await addAccount(home))
    stubParser(holdingsResult())

    await importStatement(home.tenantId, upload.id)

    const [notice, ...rest] = await noticesFor(home)
    expect(rest).toEqual([])
    expect(notice).toMatchObject({
      type: 'finance_statement_imported',
      title: 'Holdings imported',
      body: 'Zerodha, as of 20 November 2026: 2 holdings imported.',
    })
    expect(notice?.email).toBeUndefined()
    expect(JSON.stringify(notice)).not.toMatch(FORBIDDEN_IN_NOTICE)
  })

  it('a needs_review export says its totals do not match its rows, without figures', async () => {
    const home = await household()
    const upload = await addUpload(home, await addAccount(home))
    stubParser(
      holdingsResult({
        reconciliation: {
          ok: false,
          checks: [{ name: 'total', expected_minor: 5, actual_minor: 1, difference_minor: -4 }],
          quantity_basis: 'held',
        },
      })
    )

    await importStatement(home.tenantId, upload.id)

    const [notice, ...rest] = await noticesFor(home)
    expect(rest).toEqual([])
    expect(notice).toMatchObject({
      type: 'finance_statement_needs_attention',
      body: `Zerodha: ${HOLDINGS_REVIEW_EMAIL_MESSAGE}`,
    })
    expect(notice?.body).not.toContain('transactions')
    expect(JSON.stringify(notice)).not.toMatch(FORBIDDEN_IN_NOTICE)
  })

  it('an account mismatch keeps the existing message', async () => {
    const home = await household()
    const upload = await addUpload(home, await addAccount(home))
    stubParser(holdingsResult({ account_ref: 'AB9999' }))

    await importStatement(home.tenantId, upload.id)

    const [notice] = await noticesFor(home)
    expect(notice?.body).toBe(`Zerodha: ${STATEMENT_ACCOUNT_MISMATCH_MESSAGE}`)
  })
})

describe('existing statement imports', () => {
  it('existing_statement_import_unchanged: an answer without kind is a statement', async () => {
    const home = await household()
    const accountId = await addAccount(home, 'savings')
    const upload = await addUpload(home, accountId, 'pdf')
    const body = {
      format: 'hdfc_savings',
      account_mask: '1234',
      period: { start: '2026-01-01', end: '2026-01-31' },
      summary: { opening_minor: 0, closing_minor: 1000 },
      transactions: [
        {
          date: '2026-01-02',
          description: 'SALARY',
          amount_minor: 1000,
          direction: 'credit',
          reference: 'R1',
          balance_minor: 1000,
          line_no: 1,
        },
      ],
      reconciliation: { ok: true, checks: [] },
    }
    // The real client, so the schema's default for `kind` is what runs.
    const answer = Response.json(body)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer))

    await importStatement(home.tenantId, upload.id)

    expect(await reload(home, upload.id)).toMatchObject({ status: 'imported', importedCount: 1 })
    expect(await snapshotsOf(accountId)).toEqual([])
  })
})
