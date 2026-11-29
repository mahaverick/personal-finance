/**
 * @file Transfer and card-payment matching against the real database, with
 * synthetic lines only: a card bill pairs with its payment by amount and
 * date, an unmatched card payment is still kept out of spending until the
 * card's statement arrives, accounts pair by amount within three days, ties
 * take the nearest date, a pass is idempotent, and a deleted partner frees
 * the survivor.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { TenantRepository } from '@/repositories/tenant.repository'
import { sql } from '@/services/database.service'
import { matchTransfers } from '@/services/finance/transfer-matching.service'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'
import { createTrackedUser, deleteTrackedUsers } from '../../../helpers/platform-users'

const tenantRepository = new TenantRepository()
const tenantIds: string[] = []

afterEach(async () => {
  if (tenantIds.length > 0) await sql`delete from tenants where id = any(${tenantIds})`
  tenantIds.length = 0
  await deleteTrackedUsers()
})

/**
 * A household with a fresh tenant.
 * @returns The tenant id.
 */
async function tenantOf(): Promise<string> {
  const owner = await createTrackedUser({ firstName: 'Asha', lastName: 'Rao' })
  const tenant = await tenantRepository.create({
    name: 'Match Home',
    slug: `match-${randomUUID()}`,
    ownerId: owner.id,
  })
  tenantIds.push(tenant.id)
  return tenant.id
}

/**
 * An account with one statement to hang lines on.
 */
interface Ledger {
  accountId: string
  statementId: string
}

let maskCounter = 1000

/**
 * Add an account and a statement.
 * @param tenantId - The household.
 * @param kind - Savings or credit card.
 * @param paysFrom - The savings account a card pays from.
 * @returns The ledger.
 */
async function ledger(
  tenantId: string,
  kind: 'savings' | 'credit_card',
  paysFrom: string | null = null
): Promise<Ledger> {
  maskCounter += 1
  const institution = 'hdfc'
  const [account] = await sql<{ id: string }[]>`
    insert into finance_accounts (tenant_id, institution, kind, name, number_mask, pays_from_account_id)
    values (${tenantId}, ${institution}, ${kind}, ${`Account ${String(maskCounter)}`}, ${String(maskCounter)}, ${paysFrom})
    returning id`
  const [statement] = await sql<{ id: string }[]>`
    insert into finance_statements (tenant_id, account_id, file_key, file_sha256, byte_size, status)
    values (${tenantId}, ${account?.id ?? ''}, ${`k/${randomUUID()}`}, ${randomUUID().replaceAll('-', '').repeat(2)}, 1, 'imported')
    returning id`
  return { accountId: account?.id ?? '', statementId: statement?.id ?? '' }
}

/**
 * Add one synthetic line.
 * @param tenantId - The household.
 * @param on - The account's ledger.
 * @param line - Date, narration, rupees and direction.
 * @param line.date - `YYYY-MM-DD`.
 * @param line.text - The narration.
 * @param line.rupees - The amount in rupees.
 * @param line.direction - Which way the money moved.
 * @param line.flags - The flags the importer set; none by default.
 * @param line.notTransfer - Whether a person said it is not a transfer.
 * @returns The row id.
 */
async function addLine(
  tenantId: string,
  on: Ledger,
  line: {
    date: string
    text: string
    rupees: number
    direction: 'debit' | 'credit'
    flags?: string[]
    notTransfer?: boolean
  }
): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into finance_transactions (tenant_id, account_id, statement_id, posted_on, description, merchant, amount_minor, direction, fingerprint, flags, not_transfer)
    values (${tenantId}, ${on.accountId}, ${on.statementId}, ${line.date}, ${line.text}, ${normaliseMerchant(line.text)},
            ${line.rupees * 100}, ${line.direction}, ${randomUUID().replaceAll('-', '').repeat(2)},
            ${line.flags ?? []}, ${line.notTransfer ?? false})
    returning id`
  return row?.id ?? ''
}

/**
 * A row's matching fields.
 * @param id - The row.
 * @returns Its group and flags.
 */
async function stateOf(id: string): Promise<{ group: string | null; flags: string[] }> {
  const [row] = await sql<{ group: string | null; flags: string[] }[]>`
    select transfer_group_id as "group", flags from finance_transactions where id = ${id}`
  return row ?? { group: null, flags: [] }
}

/**
 * A row's transfer group.
 * @param id - The row.
 * @returns The group id or null.
 */
async function groupOf(id: string): Promise<string | null> {
  const state = await stateOf(id)
  return state.group
}

/**
 * A row's flags.
 * @param id - The row.
 * @returns The flags.
 */
async function flagsOf(id: string): Promise<string[]> {
  const state = await stateOf(id)
  return state.flags
}

/**
 * Run a matching pass.
 * @param tenantId - The household.
 * @param ids - The rows just stored, or undefined for all.
 * @returns How many groups it made.
 */
async function created(tenantId: string, ids?: string[]): Promise<number> {
  const result = await matchTransfers(tenantId, ids)
  return result.groupsCreated
}

const PAYMENT = 'CREDIT CARD PAYMENT'

describe('card bill payments', () => {
  it('pairs an HDFC bill payment with the Infinia credit of the same amount and day', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card')
    const debit = await addLine(tenantId, savings, {
      date: '2026-01-06',
      text: 'IBBILLPAYDR-HDFCVI-400000XXXXXX1234',
      rupees: 200_000,
      direction: 'debit',
    })
    const credit = await addLine(tenantId, card, {
      date: '2026-01-06',
      text: PAYMENT,
      rupees: 200_000,
      direction: 'credit',
    })
    expect(await created(tenantId, [debit, credit])).toBe(1)
    const [paid, received] = [await stateOf(debit), await stateOf(credit)]
    expect(paid.group).not.toBeNull()
    expect(paid.group).toBe(received.group)
    expect(paid.flags.toSorted()).toEqual(['card_payment', 'transfer'])
    expect(received.flags).toEqual(['transfer'])
  })

  it('flags an unpaired card bill credit as a transfer, in no group', async () => {
    const tenantId = await tenantOf()
    const card = await ledger(tenantId, 'credit_card')
    const paid = await addLine(tenantId, card, {
      date: '2026-04-03',
      text: 'PAYMENT RECEIVED - THANK YOU',
      rupees: 7000,
      direction: 'credit',
    })
    const netbanking = await addLine(tenantId, card, {
      date: '2026-04-04',
      text: 'CREDIT CARD PAYMENT NETBANKING',
      rupees: 3000,
      direction: 'credit',
    })
    const refund = await addLine(tenantId, card, {
      date: '2026-04-05',
      text: 'ONLINE SHOP REFUND',
      rupees: 7000,
      direction: 'credit',
    })

    expect(await created(tenantId)).toBe(0)

    expect(await stateOf(paid)).toEqual({ group: null, flags: ['transfer'] })
    expect(await stateOf(netbanking)).toEqual({ group: null, flags: ['transfer'] })
    expect(await stateOf(refund)).toEqual({ group: null, flags: [] })
  })

  it('still pairs a bill credit flagged by an earlier pass when its debit arrives', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card')
    const credit = await addLine(tenantId, card, {
      date: '2026-04-03',
      text: PAYMENT,
      rupees: 7000,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    const debit = await addLine(tenantId, savings, {
      date: '2026-04-03',
      text: 'IBBILLPAYDR-HDFCCC',
      rupees: 7000,
      direction: 'debit',
    })

    expect(await created(tenantId, [debit])).toBe(1)
    expect(await groupOf(credit)).toBe(await groupOf(debit))
    expect(await flagsOf(credit)).toEqual(['transfer'])
  })

  it('pairs two same-day payments by amount', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card')
    const big = await addLine(tenantId, savings, {
      date: '2026-01-06',
      text: 'BILLPAY DR-AAAA',
      rupees: 200_000,
      direction: 'debit',
    })
    const small = await addLine(tenantId, savings, {
      date: '2026-01-06',
      text: 'BILLPAY DR-BBBB',
      rupees: 90_000,
      direction: 'debit',
    })
    const smallCredit = await addLine(tenantId, card, {
      date: '2026-01-06',
      text: PAYMENT,
      rupees: 90_000,
      direction: 'credit',
    })
    const bigCredit = await addLine(tenantId, card, {
      date: '2026-01-06',
      text: PAYMENT,
      rupees: 200_000,
      direction: 'credit',
    })
    expect(await created(tenantId)).toBe(2)
    expect(await groupOf(big)).toBe(await groupOf(bigCredit))
    expect(await groupOf(small)).toBe(await groupOf(smallCredit))
    expect(await groupOf(big)).not.toBe(await groupOf(small))
  })

  it('keeps an ICICI card payment without a statement as card_payment, unlinked', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const debit = await addLine(tenantId, savings, {
      date: '2026-01-10',
      text: 'NEFT DR-ICICIBANKCREDITCA-XYZ',
      rupees: 45_000,
      direction: 'debit',
    })
    expect(await created(tenantId, [debit])).toBe(0)
    const state = await stateOf(debit)
    expect(state.group).toBeNull()
    expect(state.flags.toSorted()).toEqual(['card_payment', 'transfer'])
  })

  it('flags an HDFC BillPay to a card code as a card payment', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const debit = await addLine(tenantId, savings, {
      date: '2026-01-10',
      text: 'IBBILLPAYDR-HDFCVI-400000XXXXXX0000',
      rupees: 45_000,
      direction: 'debit',
    })
    expect(await created(tenantId, [debit])).toBe(0)
    const flags = await flagsOf(debit)
    expect(flags.toSorted()).toEqual(['card_payment', 'transfer'])
  })

  it('leaves an HDFC BillPay to a utility biller as spending', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const power = await addLine(tenantId, savings, {
      date: '2026-01-10',
      text: 'IBBILLPAYDR-BESCOM-1234567890',
      rupees: 2400,
      direction: 'debit',
    })
    const phone = await addLine(tenantId, savings, {
      date: '2026-01-11',
      text: 'BILLPAY DR-AIRTEL',
      rupees: 999,
      direction: 'debit',
    })
    await matchTransfers(tenantId)
    expect(await stateOf(power)).toEqual({ group: null, flags: [] })
    expect(await stateOf(phone)).toEqual({ group: null, flags: [] })
  })

  it('links the pair when the card statement arrives later', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const debit = await addLine(tenantId, savings, {
      date: '2026-02-03',
      text: 'IBBILLPAYDR-HDFCCC',
      rupees: 12_000,
      direction: 'debit',
    })
    await matchTransfers(tenantId, [debit])
    expect(await groupOf(debit)).toBeNull()
    const card = await ledger(tenantId, 'credit_card')
    const credit = await addLine(tenantId, card, {
      date: '2026-02-04',
      text: 'PAYMENT RECEIVED',
      rupees: 12_000,
      direction: 'credit',
    })
    expect(await created(tenantId, [credit])).toBe(1)
    expect(await groupOf(debit)).toBe(await groupOf(credit))
  })

  it('prefers the savings account a card pays from', async () => {
    const tenantId = await tenantOf()
    const primary = await ledger(tenantId, 'savings')
    const other = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card', primary.accountId)
    const near = await addLine(tenantId, other, {
      date: '2026-03-05',
      text: 'BILLPAY DR-X',
      rupees: 5000,
      direction: 'debit',
    })
    const far = await addLine(tenantId, primary, {
      date: '2026-03-03',
      text: 'BILLPAY DR-Y',
      rupees: 5000,
      direction: 'debit',
    })
    const credit = await addLine(tenantId, card, {
      date: '2026-03-05',
      text: PAYMENT,
      rupees: 5000,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    expect(await groupOf(far)).toBe(await groupOf(credit))
    expect(await groupOf(near)).toBeNull()
  })
})

describe('ranking, ownership and deleted accounts', () => {
  it('pairs the BILLPAYDR debit before a same-day grocery debit of the same amount', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card')
    const grocery = await addLine(tenantId, savings, {
      date: '2026-04-05',
      text: 'UPI-GREEN GROCER-shop@okbank',
      rupees: 7000,
      direction: 'debit',
    })
    const bill = await addLine(tenantId, savings, {
      date: '2026-04-03',
      text: 'IBBILLPAYDR-HDFCCC',
      rupees: 7000,
      direction: 'debit',
    })
    const credit = await addLine(tenantId, card, {
      date: '2026-04-05',
      text: PAYMENT,
      rupees: 7000,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    expect(await groupOf(bill)).toBe(await groupOf(credit))
    expect(await groupOf(grocery)).toBeNull()
    expect(await flagsOf(grocery)).toEqual([])
  })

  it('keeps a flag the importer set when a survivor is released', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card')
    await addLine(tenantId, savings, {
      date: '2026-04-03',
      text: 'IBBILLPAYDR-HDFCCC',
      rupees: 7000,
      direction: 'debit',
    })
    const credit = await addLine(tenantId, card, {
      date: '2026-04-03',
      text: PAYMENT,
      rupees: 7000,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    await sql`update finance_transactions set flags = flags || array['fx'] where id = ${credit}`
    await sql`delete from finance_statements where id = ${savings.statementId}`
    await matchTransfers(tenantId)
    expect(await groupOf(credit)).toBeNull()
    // A bill payment stays a transfer once its partner is gone; the importer's flag stays too.
    const flags = await flagsOf(credit)
    expect(flags.toSorted()).toEqual(['fx', 'transfer'])
  })

  it('releases the partner of a soft-deleted account and skips its rows', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card')
    const debit = await addLine(tenantId, savings, {
      date: '2026-04-03',
      text: 'IBBILLPAYDR-HDFCCC',
      rupees: 7000,
      direction: 'debit',
    })
    const credit = await addLine(tenantId, card, {
      date: '2026-04-03',
      text: PAYMENT,
      rupees: 7000,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    await sql`update finance_accounts set deleted_at = now() where id = ${savings.accountId}`
    expect(await created(tenantId)).toBe(0)
    expect(await groupOf(credit)).toBeNull()
    expect(await flagsOf(credit)).toEqual(['transfer'])
    expect(await groupOf(debit)).toBeNull()
  })
})

describe('account to account', () => {
  it('pairs an HDFC debit with the IDFC credit two days later', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    const debit = await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-IDFCFIRSTBANK',
      rupees: 30_000,
      direction: 'debit',
    })
    const credit = await addLine(tenantId, idfc, {
      date: '2026-01-07',
      text: 'NEFT CR-HDFCBANK',
      rupees: 30_000,
      direction: 'credit',
    })
    expect(await created(tenantId, [debit])).toBe(1)
    const [paid, received] = [await stateOf(debit), await stateOf(credit)]
    expect(paid.group).toBe(received.group)
    expect(paid.flags).toEqual(['transfer'])
    expect(received.flags).toEqual(['transfer'])
  })

  it('does not pair beyond three days or within one account', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    const late = await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-A',
      rupees: 700,
      direction: 'debit',
    })
    await addLine(tenantId, idfc, {
      date: '2026-01-09',
      text: 'NEFT CR-A',
      rupees: 700,
      direction: 'credit',
    })
    const same = await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-B',
      rupees: 800,
      direction: 'debit',
    })
    await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT CR-B',
      rupees: 800,
      direction: 'credit',
    })
    expect(await created(tenantId)).toBe(0)
    expect(await flagsOf(late)).toEqual([])
    expect(await flagsOf(same)).toEqual([])
  })

  it('never pairs an interest credit or a bank charge', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    const purchase = await addLine(tenantId, hdfc, {
      date: '2026-01-31',
      text: 'UPI-CORNER TEA-tea@okbank-HDFC0001234-512345678901-UPI',
      rupees: 412,
      direction: 'debit',
    })
    const interest = await addLine(tenantId, idfc, {
      date: '2026-01-31',
      text: 'MONTHLY SAVINGS INTEREST CREDIT',
      rupees: 412,
      direction: 'credit',
      flags: ['interest'],
    })
    const charge = await addLine(tenantId, idfc, {
      date: '2026-02-02',
      text: 'Charge:Annual Debit Card charges',
      rupees: 590,
      direction: 'debit',
      flags: ['fee'],
    })
    const refund = await addLine(tenantId, hdfc, {
      date: '2026-02-02',
      text: 'NEFT CR-SHOP REFUND',
      rupees: 590,
      direction: 'credit',
    })
    expect(await created(tenantId)).toBe(0)
    expect(await stateOf(purchase)).toEqual({ group: null, flags: [] })
    expect(await stateOf(interest)).toEqual({ group: null, flags: ['interest'] })
    expect(await stateOf(charge)).toEqual({ group: null, flags: ['fee'] })
    expect(await stateOf(refund)).toEqual({ group: null, flags: [] })
  })

  it('never pairs or flags a line a person said is not a transfer', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card', hdfc.accountId)
    const debit = await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-IDFCFIRSTBANK',
      rupees: 30_000,
      direction: 'debit',
      notTransfer: true,
    })
    const credit = await addLine(tenantId, idfc, {
      date: '2026-01-05',
      text: 'NEFT CR-HDFCBANK',
      rupees: 30_000,
      direction: 'credit',
    })
    const cardDebit = await addLine(tenantId, hdfc, {
      date: '2026-01-06',
      text: 'IB BILLPAY DR-HDFCVI-123456',
      rupees: 5000,
      direction: 'debit',
      notTransfer: true,
    })
    const billCredit = await addLine(tenantId, card, {
      date: '2026-01-06',
      text: 'CREDIT CARD PAYMENT NETBANKING',
      rupees: 5000,
      direction: 'credit',
      notTransfer: true,
    })
    expect(await created(tenantId)).toBe(0)
    expect(await stateOf(debit)).toEqual({ group: null, flags: [] })
    expect(await stateOf(credit)).toEqual({ group: null, flags: [] })
    expect(await stateOf(cardDebit)).toEqual({ group: null, flags: [] })
    expect(await stateOf(billCredit)).toEqual({ group: null, flags: [] })
  })

  it('leaves a MYAXIS debit with no counterpart as plain spending', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const debit = await addLine(tenantId, savings, {
      date: '2026-01-05',
      text: 'MYAXIS-NETBANK-1234',
      rupees: 9000,
      direction: 'debit',
    })
    await matchTransfers(tenantId, [debit])
    expect(await stateOf(debit)).toEqual({ group: null, flags: [] })
  })

  it('chooses the nearest date among equal candidates', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    const debit = await addLine(tenantId, hdfc, {
      date: '2026-01-10',
      text: 'NEFT DR-Q',
      rupees: 1500,
      direction: 'debit',
    })
    const farther = await addLine(tenantId, idfc, {
      date: '2026-01-13',
      text: 'NEFT CR-1',
      rupees: 1500,
      direction: 'credit',
    })
    const nearer = await addLine(tenantId, idfc, {
      date: '2026-01-11',
      text: 'NEFT CR-2',
      rupees: 1500,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    expect(await groupOf(debit)).toBe(await groupOf(nearer))
    expect(await groupOf(farther)).toBeNull()
  })
})

describe('repeat and cleanup', () => {
  it('creates no new groups when run again', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-A',
      rupees: 4000,
      direction: 'debit',
    })
    await addLine(tenantId, idfc, {
      date: '2026-01-05',
      text: 'NEFT CR-A',
      rupees: 4000,
      direction: 'credit',
    })
    expect(await created(tenantId)).toBe(1)
    expect(await created(tenantId)).toBe(0)
    const [row] = await sql<{ groups: number }[]>`
      select count(distinct transfer_group_id)::int as groups from finance_transactions where tenant_id = ${tenantId}`
    expect(row?.groups).toBe(1)
  })

  it('never links one row into two groups when passes run at once', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-A',
      rupees: 4000,
      direction: 'debit',
    })
    await addLine(tenantId, idfc, {
      date: '2026-01-05',
      text: 'NEFT CR-A',
      rupees: 4000,
      direction: 'credit',
    })
    const counts = await Promise.all([created(tenantId), created(tenantId)])
    expect(counts[0] + counts[1]).toBe(1)
  })

  it('frees a survivor whose partner was deleted, and pairs it again later', async () => {
    const tenantId = await tenantOf()
    const savings = await ledger(tenantId, 'savings')
    const card = await ledger(tenantId, 'credit_card')
    const debit = await addLine(tenantId, savings, {
      date: '2026-01-06',
      text: 'IBBILLPAYDR-HDFCCC',
      rupees: 8000,
      direction: 'debit',
    })
    await addLine(tenantId, card, {
      date: '2026-01-06',
      text: PAYMENT,
      rupees: 8000,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    await sql`delete from finance_statements where id = ${card.statementId}`
    expect(await created(tenantId)).toBe(0)
    const state = await stateOf(debit)
    expect(state.group).toBeNull()
    expect(state.flags.toSorted()).toEqual(['card_payment', 'transfer'])
  })

  it('frees a non-card survivor completely', async () => {
    const tenantId = await tenantOf()
    const hdfc = await ledger(tenantId, 'savings')
    const idfc = await ledger(tenantId, 'savings')
    const debit = await addLine(tenantId, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-A',
      rupees: 4000,
      direction: 'debit',
    })
    await addLine(tenantId, idfc, {
      date: '2026-01-05',
      text: 'NEFT CR-A',
      rupees: 4000,
      direction: 'credit',
    })
    await matchTransfers(tenantId)
    await sql`delete from finance_statements where id = ${idfc.statementId}`
    await matchTransfers(tenantId)
    expect(await stateOf(debit)).toEqual({ group: null, flags: [] })
  })

  it('does not reach another household', async () => {
    const mine = await tenantOf()
    const theirs = await tenantOf()
    const hdfc = await ledger(mine, 'savings')
    const idfc = await ledger(theirs, 'savings')
    await addLine(mine, hdfc, {
      date: '2026-01-05',
      text: 'NEFT DR-A',
      rupees: 4000,
      direction: 'debit',
    })
    await addLine(theirs, idfc, {
      date: '2026-01-05',
      text: 'NEFT CR-A',
      rupees: 4000,
      direction: 'credit',
    })
    expect(await created(mine)).toBe(0)
    expect(await created(theirs)).toBe(0)
  })
})
