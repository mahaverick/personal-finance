/**
 * @file Finds the money that moves between the household's own accounts and
 * the card bills it pays, and flags both halves so none of it counts as
 * spending. A savings debit and a card's bill-payment credit of the same
 * amount within three days share a transfer group, as do a debit and a credit
 * of the same amount in two other accounts; a savings debit that names a card,
 * or a card credit that says it pays the bill, is still flagged when it has
 * no partner yet, and pairs once the other statement arrives. Interest, fees
 * and the lines a person said are not transfers never take part. A pass is idempotent and holds the household's matching
 * lock, so two imports at once never link one row into two groups.
 */
import { randomUUID } from 'node:crypto'
import {
  CARD_BILL_CREDIT_PATTERNS,
  CARD_PAYMENT_PATTERNS,
  TRANSFER_MAX_DAYS_APART,
} from '@/constants/finance-transfer.constants'
import {
  FinanceTransactionRepository,
  type TransferCandidate,
} from '@/repositories/finance-transaction.repository'
import { withTransaction, type DbTransaction } from '@/services/database.service'
import { logger } from '@/services/logger.service'

const transactionRepository = new FinanceTransactionRepository()

const DAY_MS = 86_400_000

/**
 * A possible pair, debit first.
 */
interface Pair {
  debit: TransferCandidate
  credit: TransferCandidate
  named: boolean
  preferred: boolean
  days: number
}

/**
 * A merchant with its spaces removed, the form the patterns are written in.
 * @param row - The row.
 * @returns The compact merchant.
 */
function compact(row: TransferCandidate): string {
  return row.merchant.replaceAll(/\s+/g, '')
}

/**
 * Whether a debit names a credit card bill.
 * @param row - The row.
 * @returns True when its merchant holds a card-payment pattern.
 */
function isCardPayment(row: TransferCandidate): boolean {
  const merchant = compact(row)
  return CARD_PAYMENT_PATTERNS.some((pattern) => merchant.includes(pattern))
}

/**
 * Whether a credit says it pays a card bill.
 * @param row - The row.
 * @returns True when its merchant holds a bill-payment phrase.
 */
function isBillCredit(row: TransferCandidate): boolean {
  const merchant = compact(row)
  return CARD_BILL_CREDIT_PATTERNS.some((pattern) => merchant.includes(pattern))
}

/**
 * The whole days between two `YYYY-MM-DD` dates.
 * @param from - The first date.
 * @param to - The second date.
 * @returns The absolute difference.
 */
function daysApart(from: string, to: string): number {
  return Math.abs(Math.round((Date.parse(from) - Date.parse(to)) / DAY_MS))
}

/**
 * Every debit/credit pair of the same amount within the window, for the
 * given eligibility test.
 * @param debits - The debits.
 * @param credits - The credits.
 * @param isEligible - Whether this debit and credit may pair.
 * @returns The pairs, best first: debits naming a card, then the card's paying account, then nearest, then earliest.
 */
function rankedPairs(
  debits: TransferCandidate[],
  credits: TransferCandidate[],
  isEligible: (debit: TransferCandidate, credit: TransferCandidate) => boolean
): Pair[] {
  const creditsByAmount = new Map<number, TransferCandidate[]>()
  for (const credit of credits) {
    const same = creditsByAmount.get(credit.amountMinor)
    if (same) same.push(credit)
    else creditsByAmount.set(credit.amountMinor, [credit])
  }
  const pairs: Pair[] = []
  for (const debit of debits) {
    for (const credit of creditsByAmount.get(debit.amountMinor) ?? []) {
      const days = daysApart(debit.postedOn, credit.postedOn)
      if (days > TRANSFER_MAX_DAYS_APART || !isEligible(debit, credit)) continue
      pairs.push({
        debit,
        credit,
        days,
        named: isCardPayment(debit),
        preferred: credit.paysFromAccountId === debit.accountId,
      })
    }
  }
  return pairs.toSorted(
    (a, b) =>
      Number(b.named) - Number(a.named) ||
      Number(b.preferred) - Number(a.preferred) ||
      a.days - b.days ||
      a.debit.postedOn.localeCompare(b.debit.postedOn) ||
      a.credit.postedOn.localeCompare(b.credit.postedOn) ||
      a.debit.id.localeCompare(b.debit.id) ||
      a.credit.id.localeCompare(b.credit.id)
  )
}

/**
 * Link pairs best first, each row at most once.
 * @param tenantId - The household.
 * @param pairs - The ranked pairs.
 * @param taken - Ids already linked in this pass; grows as pairs link.
 * @param debitFlags - The flags to add to the debit; the credit gets `transfer`.
 * @param tx - The matching transaction.
 * @returns How many groups were made.
 */
async function linkPairs(
  tenantId: string,
  pairs: Pair[],
  taken: Set<string>,
  debitFlags: ('transfer' | 'card_payment')[],
  tx: DbTransaction
): Promise<number> {
  let groups = 0
  for (const pair of pairs) {
    if (taken.has(pair.debit.id) || taken.has(pair.credit.id)) continue
    taken.add(pair.debit.id)
    taken.add(pair.credit.id)
    const groupId = randomUUID()
    await transactionRepository.link(tenantId, [pair.debit.id], groupId, debitFlags, tx)
    await transactionRepository.link(tenantId, [pair.credit.id], groupId, ['transfer'], tx)
    groups += 1
  }
  return groups
}

/**
 * Match transfers and card payments in a household. Rows already in a group
 * stay; a group whose partner was deleted is undone first and decided again.
 * Account-to-account pairs never involve a credit card, whose credits pair
 * only as bill payments, so a refund of the same amount as a savings debit is
 * not read as a transfer.
 * @param tenantId - The household.
 * @param transactionIds - The rows just stored, or undefined to look at every unmatched row.
 * @returns How many transfer groups were created.
 */
export async function matchTransfers(
  tenantId: string,
  transactionIds?: string[]
): Promise<{ groupsCreated: number }> {
  return withTransaction(async (tx) => {
    await transactionRepository.lockMatching(tenantId, tx)
    const released = await transactionRepository.clearOrphanedGroups(tenantId, tx)
    const seeds = transactionIds === undefined ? undefined : [...transactionIds, ...released]
    const rows = await transactionRepository.listUnmatchedCandidates(
      tenantId,
      seeds,
      TRANSFER_MAX_DAYS_APART,
      tx
    )
    const taken = new Set<string>()
    const debits = rows.filter(
      (row) => row.direction === 'debit' && row.accountKind !== 'credit_card'
    )
    const cardBillCredits = rows.filter(
      (row) => row.direction === 'credit' && row.accountKind === 'credit_card' && isBillCredit(row)
    )
    let groupsCreated = await linkPairs(
      tenantId,
      rankedPairs(debits, cardBillCredits, () => true),
      taken,
      ['transfer', 'card_payment'],
      tx
    )
    const ownAccountCredits = rows.filter(
      (row) => row.direction === 'credit' && row.accountKind !== 'credit_card'
    )
    groupsCreated += await linkPairs(
      tenantId,
      rankedPairs(
        debits.filter((row) => !isCardPayment(row)),
        ownAccountCredits,
        (debit, credit) => debit.accountId !== credit.accountId
      ),
      taken,
      ['transfer'],
      tx
    )
    const unpaired = debits.filter((row) => !taken.has(row.id) && isCardPayment(row))
    await transactionRepository.addFlags(
      tenantId,
      unpaired.map((row) => row.id),
      ['transfer', 'card_payment'],
      tx
    )
    // A card's bill payment is never income, paired or not; it pairs once its debit arrives.
    const unpairedBillCredits = cardBillCredits.filter((row) => !taken.has(row.id))
    await transactionRepository.addFlags(
      tenantId,
      unpairedBillCredits.map((row) => row.id),
      ['transfer'],
      tx
    )
    return { groupsCreated }
  })
}

/**
 * Run `matchTransfers` after a change that already committed, and never throw:
 * a failed pass is logged without amounts or descriptions and the next pass
 * decides again.
 * @param tenantId - The household.
 * @param transactionIds - The rows just stored, or undefined for every unmatched row.
 */
export async function matchTransfersQuietly(
  tenantId: string,
  transactionIds?: string[]
): Promise<void> {
  try {
    await matchTransfers(tenantId, transactionIds)
  } catch (error) {
    logger.error('Transfer matching failed; the next pass decides again', { error, tenantId })
  }
}
