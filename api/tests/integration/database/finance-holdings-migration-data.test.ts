/**
 * @file Migration 0054 against a database that already holds finance
 * accounts. A throwaway database is migrated to 0053, given a live Zerodha
 * broker account with no statement format (as Stage 3a created them), a
 * removed one, a broker account at another institution, a non-broker Zerodha account and
 * a savings account,
 * then 0054 runs: only the live Zerodha broker account takes the holdings
 * format, so its first .xlsx upload is accepted. Raw SQL; the database is
 * dropped after the tests.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { dropScratchDatabase } from '../../helpers/scratch-database'
import { baseDatabaseUrl } from '../../helpers/worker-database'

const MIGRATIONS_FOLDER = path.resolve(process.cwd(), 'src/database/migrations')
const LAST_PRE_HOLDINGS_MIGRATION = 53

/**
 * The base URL every test database is derived from.
 * @throws {Error} When global setup has not run.
 */
function requireBaseUrl(): string {
  const base = baseDatabaseUrl()
  if (base === undefined)
    throw new Error('TEST_DATABASE_BASE_URL is not set — did global setup run?')
  return base
}

const baseUrl = requireBaseUrl()
const scratchName = `${new URL(baseUrl).pathname.slice(1)}_m0054_w${process.env.VITEST_POOL_ID ?? '0'}`
const scratchUrl = (() => {
  const url = new URL(baseUrl)
  url.pathname = `/${scratchName}`
  return url.href
})()

/**
 * Drizzle's migration journal (`meta/_journal.json`), narrowed to its entries.
 */
interface Journal {
  entries: { idx: number }[]
}

/**
 * A temporary copy of the migrations folder whose journal stops at
 * `lastIndex`, so the migrator applies nothing after it. Returns the copy's path.
 */
function migrationsUpTo(lastIndex: number): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'migrations-'))
  fs.cpSync(MIGRATIONS_FOLDER, folder, { recursive: true })
  const journalPath = path.join(folder, 'meta', '_journal.json')
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as Journal
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIndex)
  fs.writeFileSync(journalPath, JSON.stringify(journal))
  return folder
}

/**
 * Applies a folder's migrations to the scratch database.
 */
async function migrateScratch(folder: string): Promise<void> {
  const client = postgres(scratchUrl, { max: 1, onnotice: () => {} })
  try {
    await migrate(drizzle(client), { migrationsFolder: folder })
  } finally {
    await client.end({ timeout: 5 })
  }
}

const admin = postgres(baseUrl, { max: 1, onnotice: () => {} })
const legacyFolder = migrationsUpTo(LAST_PRE_HOLDINGS_MIGRATION)
// postgres.js connects on the first query, so this client is safe to build before the database exists.
const scratch = postgres(scratchUrl, { max: 1, onnotice: () => {} })
const tenantId = randomUUID()
const liveBrokerId = randomUUID()
const removedBrokerId = randomUUID()
const otherBrokerId = randomUUID()
const savingsId = randomUUID()
const zerodhaOtherId = randomUUID()

beforeAll(async () => {
  // The scratch name is fixed per worker, so a run that died mid-file may have left the database behind.
  await dropScratchDatabase(admin, scratchName)
  await admin.unsafe(`create database "${scratchName}"`)
  await migrateScratch(legacyFolder)
  const legacy = postgres(scratchUrl, { max: 1, onnotice: () => {} })
  try {
    await legacy`insert into tenants (id, name, slug) values (${tenantId}, 'Test Home', 'test-home')`
    await legacy`
      insert into finance_accounts
        (id, tenant_id, institution, kind, statement_format, name, number_mask, deleted_at)
      values
        (${liveBrokerId}, ${tenantId}, 'zerodha', 'broker', null, 'Broker', '1234', null),
        (${removedBrokerId}, ${tenantId}, 'zerodha', 'broker', null, 'Old broker', '5678', now()),
        (${otherBrokerId}, ${tenantId}, 'other', 'broker', null, 'Other broker', '1234', null),
        (${savingsId}, ${tenantId}, 'hdfc', 'savings', 'hdfc_savings', 'Savings', '1234', null),
        (${zerodhaOtherId}, ${tenantId}, 'zerodha', 'other', null, 'Zerodha other', '1234', null)`
  } finally {
    await legacy.end({ timeout: 5 })
  }
  await migrateScratch(MIGRATIONS_FOLDER)
}, 60_000)

afterAll(async () => {
  await scratch.end({ timeout: 5 })
  await dropScratchDatabase(admin, scratchName)
  await admin.end({ timeout: 5 })
  fs.rmSync(legacyFolder, { recursive: true, force: true })
}, 60_000)

describe('migration 0054 over existing accounts', () => {
  it('gives only live Zerodha broker accounts the holdings format', async () => {
    const rows = await scratch<{ id: string; statement_format: string | null }[]>`
      select id, statement_format from finance_accounts where tenant_id = ${tenantId}`
    const formats = Object.fromEntries(rows.map((row) => [row.id, row.statement_format]))

    expect(formats).toEqual({
      [liveBrokerId]: 'zerodha_holdings',
      [removedBrokerId]: null,
      [otherBrokerId]: null,
      [savingsId]: 'hdfc_savings',
      [zerodhaOtherId]: null,
    })
  })
})
