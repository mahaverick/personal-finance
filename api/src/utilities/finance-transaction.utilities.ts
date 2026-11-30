/**
 * @file The pure parts of a statement import: the merchant a description
 * names, a line's fingerprint, and the marks a card line carries. The
 * fingerprint decides which lines an overlapping statement repeats, so its
 * text form is fixed: changing `normaliseMerchant` or the recipe makes every
 * stored line look new to the next import.
 */
import { createHash } from 'node:crypto'
import type {
  FinanceTransactionDirection,
  FinanceTransactionFlag,
} from '@/constants/finance.constants'

/**
 * The characters a narration separates its fields with, kept by the split.
 */
const FIELD_SPLIT = /([\s/:*|_-]+)/

/**
 * A narration with every field that holds a UPI address (`shop@okhdfcbank`) blanked.
 * @param text - The uppercased narration.
 * @returns The narration without addresses.
 */
function withoutUpiAddresses(text: string): string {
  return text
    .split(FIELD_SPLIT)
    .map((field) => (field.includes('@') ? ' ' : field))
    .join('')
}

/**
 * An Indian bank branch code (IFSC) such as `HDFC0001234`.
 */
const IFSC = /\b[A-Z]{4}0[A-Z0-9]{6}\b/g

/**
 * A masked card or account number such as `414367XXXXXX1234`.
 */
const MASKED_NUMBER = /\b\d*X{3,}\d*\b/g

/**
 * A run of six or more digits: a reference, an account or a phone number.
 */
const LONG_NUMBER = /\d{6,}/g

/**
 * The payment rail a narration starts with, such as `UPI-` or `NEFT DR-`.
 */
const RAIL_PREFIX = /^(?:UPI|NEFT|IMPS|RTGS|POS|ACH|NACH|ECOM)(?:\s+(?:DR|CR))?[-/:\s]+/

/**
 * The separators a narration packs its fields with.
 */
const SEPARATORS = /[-/:*|_]+/g

/**
 * A description as the merchant it names: uppercased, with UPI addresses,
 * branch codes, masked card numbers, long reference numbers and the payment-rail prefix removed,
 * separators read as spaces, and spaces collapsed. A description that is all
 * noise keeps its uppercased, collapsed form.
 * @param description - The line's description as printed.
 * @returns The merchant, never empty for a non-empty description.
 */
export function normaliseMerchant(description: string): string {
  const upper = description.toUpperCase().replaceAll(/\s+/g, ' ').trim()
  const merchant = withoutUpiAddresses(upper.replace(RAIL_PREFIX, ''))
    .replaceAll(IFSC, ' ')
    .replaceAll(MASKED_NUMBER, ' ')
    .replaceAll(LONG_NUMBER, ' ')
    .replaceAll(SEPARATORS, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
  return merchant === '' ? upper : merchant
}

/**
 * The rails a payment to a person travels on.
 */
const PERSON_RAIL = /^(?:UPI|IMPS|NEFT)\b/

/**
 * Words that mark a payee as a business, not a person.
 */
const BUSINESS_WORDS = new Set([
  'AGENCIES',
  'AGENCY',
  'AUTO',
  'BAKERS',
  'BAKERY',
  'BANK',
  'BAZAAR',
  'CAFE',
  'CENTRE',
  'CENTER',
  'CHEMIST',
  'CLINIC',
  'CLUB',
  'CO',
  'COFFEE',
  'COMPANY',
  'CORP',
  'CORPORATION',
  'DAIRY',
  'ELECTRICALS',
  'ELECTRONICS',
  'ENTERPRISE',
  'ENTERPRISES',
  'FOOD',
  'FOODS',
  'FUEL',
  'FUELS',
  'GARMENTS',
  'GENERAL',
  'HALL',
  'HOSPITAL',
  'HOTEL',
  'HOTELS',
  'INC',
  'INDIA',
  'INDUSTRIES',
  'INSURANCE',
  'KITCHEN',
  'LIMITED',
  'LLP',
  'LTD',
  'MARKET',
  'MARKETPLACE',
  'MART',
  'MEDICAL',
  'MEDICALS',
  'MOBILES',
  'MOTORS',
  'PAY',
  'PAYMENTS',
  'PETROL',
  'PETROLEUM',
  'PHARMA',
  'PHARMACY',
  'PRIVATE',
  'PVT',
  'RESTAURANT',
  'RETAIL',
  'SALON',
  'SERVICE',
  'SERVICES',
  'SHOP',
  'SOLUTIONS',
  'STATION',
  'STORE',
  'STORES',
  'SUPERMARKET',
  'SWEETS',
  'TEA',
  'TECHNOLOGIES',
  'TECHNOLOGY',
  'TELECOM',
  'TRADERS',
  'TRADING',
  'TRAVELS',
  'TOURS',
])

/**
 * Whether a field of a narration is noise rather than a payee: a branch
 * code, a UPI address, a masked number or a field with no letters.
 * @param field - One `-`/`/`-separated field, trimmed.
 * @returns True when it names no one.
 */
function isNoiseField(field: string): boolean {
  if (field === '' || field.includes('@') || !/[A-Z]/.test(field)) return true
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(field) || /^\d*X{3,}\d*$/.test(field)
}

/**
 * Whether a line looks like money sent to or from a person, whose name and
 * remark must never leave for the AI categoriser. Conservative: the
 * narration travels on UPI, IMPS or NEFT, and its payee (the first field
 * after the rail that is not a branch code, address or number) is two or
 * three alphabetic words, none of them a business word such as LTD or STORE.
 * @param description - The line's description as printed.
 * @returns True when the payee reads as a person's name.
 */
export function isPersonToPersonLine(description: string): boolean {
  const upper = description.toUpperCase().replaceAll(/\s+/g, ' ').trim()
  if (!PERSON_RAIL.test(upper)) return false
  const fields = upper
    .replace(RAIL_PREFIX, '')
    .split(/[-/]/)
    .map((field) => field.trim())
  const payee = fields.find((field) => !isNoiseField(field))
  if (payee === undefined) return false
  const words = payee.split(' ')
  return (
    words.length >= 2 &&
    words.length <= 3 &&
    words.every((word) => /^[A-Z]+\.?$/.test(word) && !BUSINESS_WORDS.has(word.replace('.', '')))
  )
}

/**
 * A printed time as `HH:MM:SS`, the form Postgres reads a `time` back in.
 * @param time - `HH:MM` or `HH:MM:SS` (fractions dropped), or null.
 * @returns The time, or null.
 */
export function normaliseTime(time: string | null): string | null {
  if (time === null) return null
  const [hours = '00', minutes = '00', seconds = '00'] = time.split(':')
  return `${hours}:${minutes}:${seconds.slice(0, 2)}`
}

/**
 * The parts of a line that make its identity within an account.
 */
export interface FingerprintParts {
  accountId: string
  postedOn: string
  postedAt: string | null
  direction: FinanceTransactionDirection
  amountMinor: number
  reference: string | null
  balanceMinor: number | null
  merchant: string
}

/**
 * The fingerprint's text before its occurrence index: the parts joined with
 * `|`, a null as the empty string, numbers in base 10.
 * @param parts - The line's identity.
 * @returns The text.
 */
export function fingerprintBase(parts: FingerprintParts): string {
  return [
    parts.accountId,
    parts.postedOn,
    parts.postedAt ?? '',
    parts.direction,
    String(parts.amountMinor),
    parts.reference ?? '',
    parts.balanceMinor === null ? '' : String(parts.balanceMinor),
    parts.merchant,
  ].join('|')
}

/**
 * A line's fingerprint: the SHA-256, lowercase hex, of
 * `accountId|postedOn|postedAt|direction|amountMinor|reference|balanceMinor|merchant|n`,
 * where `n` counts the earlier lines of the same statement with the same
 * base. Two identical tea purchases on one day are `n` 0 and 1, so both
 * import; the same pair in an overlapping export hashes the same and is skipped.
 * @param base - `fingerprintBase` of the line.
 * @param occurrence - `n`, from 0.
 * @returns 64 hex characters.
 */
export function transactionFingerprint(base: string, occurrence: number): string {
  return createHash('sha256')
    .update(`${base}|${String(occurrence)}`)
    .digest('hex')
}

/**
 * Card interest: HDFC prints it as finance charges, ICICI as interest charges.
 */
const INTEREST = /FINANCE CHARGES|^INTEREST CHARGES\b/i

/**
 * Card fees: GST on a fee or charge, the foreign currency markup, and the
 * dynamic currency conversion (DCC) fee.
 */
const FEES: readonly RegExp[] = [
  /\b(?:IGST|CGST|SGST)\b/i,
  /CONSOLIDATED FCY MARKUP FEE/i,
  /% ON ALL DCC TRANSACTION/i,
]

/**
 * A card credit that pays the bill, not a refund.
 */
const BILL_PAYMENTS: readonly RegExp[] = [/CREDIT CARD PAYMENT/i, /PAYMENT RECEIVED/i]

/**
 * The marks a credit card line carries: a GST, markup or DCC line is a fee
 * (GST on finance charges included), other finance charges are interest, and
 * a credit that is not a bill payment is a refund.
 * @param description - The line's description as printed.
 * @param direction - Which way the money moved.
 * @returns The flags, possibly none.
 */
export function cardLineFlags(
  description: string,
  direction: FinanceTransactionDirection
): FinanceTransactionFlag[] {
  if (direction === 'credit') {
    return BILL_PAYMENTS.some((pattern) => pattern.test(description)) ? [] : ['refund']
  }
  if (FEES.some((pattern) => pattern.test(description))) return ['fee']
  if (INTEREST.test(description)) return ['interest']
  return []
}

/**
 * Savings interest as each bank prints the credit: IDFC FIRST's monthly
 * credit, Axis's `Int.Pd:` period and HDFC's `INTEREST PAID TILL`, which its
 * statement may print without spaces.
 */
const SAVINGS_INTEREST: readonly RegExp[] = [
  /^MONTHLY (?:SAVINGS )?INTEREST CREDIT\b/i,
  /:INT\.PD:/i,
  /^INTEREST\s*PAID\s*TILL/i,
]

/**
 * Savings-account charges as each bank prints the debit: IDFC FIRST's
 * `Charge:` line and the GST on it, Axis's debit card charges, and HDFC's ATM
 * fee, alert charge and the GST lines that end in the tax's name.
 */
const SAVINGS_FEES: readonly RegExp[] = [
  /^(?:[CSI]GST ON )?CHARGE:/i,
  /^DR CARD CHARGES\b/i,
  /^ATM\s*FEES/i,
  /INSTA\s*ALERT\s*CHG/i,
  /^\d+BTT\d+DPO\d+[CSI]GST$/i,
]

/**
 * The marks a savings line carries: the bank's interest credit is interest
 * and its own charges are fees, so neither reads as a transfer between the
 * household's accounts.
 * @param description - The line's description as printed.
 * @param direction - Which way the money moved.
 * @returns The flags, possibly none.
 */
export function savingsLineFlags(
  description: string,
  direction: FinanceTransactionDirection
): FinanceTransactionFlag[] {
  const text = description.trim()
  if (direction === 'credit') {
    return SAVINGS_INTEREST.some((pattern) => pattern.test(text)) ? ['interest'] : []
  }
  return SAVINGS_FEES.some((pattern) => pattern.test(text)) ? ['fee'] : []
}
