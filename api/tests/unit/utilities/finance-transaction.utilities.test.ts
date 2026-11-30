/**
 * @file The pure parts of a statement import, pinned by golden values: a
 * change to the merchant rule or the fingerprint recipe would make every
 * stored line look new to the next import, so these fail first.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vite-plus/test'
import {
  cardLineFlags,
  fingerprintBase,
  isPersonToPersonLine,
  normaliseMerchant,
  normaliseTime,
  savingsLineFlags,
  transactionFingerprint,
} from '@/utilities/finance-transaction.utilities'

describe('normaliseMerchant', () => {
  it.each([
    ['UPI-Corner Tea-tea@okbank-HDFC0001234-512345678901-PAY', 'CORNER TEA PAY'],
    ['NEFT CR-ACME0001234-ACME PAYROLL-SALARY', 'ACME PAYROLL SALARY'],
    ['  pos   414367xxxxxx1234   book  depot ', 'BOOK DEPOT'],
    ['IMPS-612345678901-RAVI RAO-SBIN0001234-XXXXXXXX5678', 'RAVI RAO'],
    ['FINANCE CHARGES', 'FINANCE CHARGES'],
    ['123456789', '123456789'],
  ])('%s → %s', (description, merchant) => {
    expect(normaliseMerchant(description)).toBe(merchant)
  })
})

describe('isPersonToPersonLine', () => {
  it.each([
    'UPI-RAVI KUMAR-ravi@okbank-HDFC0001234-512345678901-DINNER SHARE',
    'UPI-ASHA RAO-asha@okaxis-UTIB0001234-512345678901-UPI',
    'IMPS-612345678901-RAVI RAO-SBIN0001234-XXXXXXXX5678',
    'NEFT DR-SBIN0001234-MEERA K NAIR-NETBANK-RENT',
    'NEFT CR-ICIC0001234-ANAND PRAKASH SINGH-GIFT',
  ])('reads %s as a payment to a person', (description) => {
    expect(isPersonToPersonLine(description)).toBe(true)
  })

  it.each([
    'UPI-SWIGGY LIMITED-swiggy@icici-ICIC0001234-512345678901-ORDER',
    'UPI-SHREE GANESH STORES-q123@ybl-YESB0001234-512345678901-UPI',
    'UPI-ZEPTO MARKETPLACE PRIVATE LTD-zepto@ybl-YESB0001234-512345678901-UPI',
    'UPI-BHARAT PETROLEUM-bpcl@okhdfc-HDFC0001234-512345678901-FUEL',
    'NEFT CR-ACME0001234-ACME TECHNOLOGIES PVT LTD-SALARY',
    'UPI-NETFLIX-netflix@hdfc-HDFC0001234-512345678901-UPI',
    'POS 414367XXXXXX1234 RAVI KUMAR',
    'BIGBASKET ORDER 1234',
    'UPI-CITY MEDICAL HALL-q1@ybl-YESB0001234-512345678901-UPI',
    'UPI-R2D2 TOYS-q1@ybl-YESB0001234-512345678901-UPI',
  ])('reads %s as a merchant', (description) => {
    expect(isPersonToPersonLine(description)).toBe(false)
  })
})

describe('normaliseTime', () => {
  it.each([
    [null, null],
    ['10:15', '10:15:00'],
    ['10:15:07', '10:15:07'],
    ['10:15:07.250', '10:15:07'],
  ])('%s → %s', (time, normalised) => {
    expect(normaliseTime(time)).toBe(normalised)
  })
})

/**
 * The SHA-256 of a text, lowercase hex. The expected hashes are computed, not
 * pasted, so no high-entropy literal sits in the repo for secret scanners.
 * @param text - The text.
 * @returns 64 hex characters.
 */
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

describe('transactionFingerprint', () => {
  const base = fingerprintBase({
    accountId: '0199c4a2-0000-7000-8000-000000000001',
    postedOn: '2026-01-05',
    postedAt: '10:15:00',
    direction: 'debit',
    amountMinor: 2000,
    reference: null,
    balanceMinor: 480_000,
    merchant: 'CORNER TEA PAY',
  })

  it('joins the parts with |, a null as empty', () => {
    expect(base).toBe(
      '0199c4a2-0000-7000-8000-000000000001|2026-01-05|10:15:00|debit|2000||480000|CORNER TEA PAY'
    )
  })

  it('hashes the base, a |, and the occurrence index', () => {
    expect(transactionFingerprint(base, 0)).toBe(sha256(`${base}|0`))
    expect(transactionFingerprint(base, 1)).toBe(sha256(`${base}|1`))
    expect(transactionFingerprint(base, 0)).not.toBe(transactionFingerprint(base, 1))
  })
})

describe('cardLineFlags', () => {
  it.each([
    ['FINANCE CHARGES', 'debit', ['interest']],
    ['IGST-VPS2602201234-RATE 18.0 -27 (Ref# 1)', 'debit', ['fee']],
    ['CGST ON FINANCE CHARGES', 'debit', ['fee']],
    ['SGST ON LATE FEE', 'debit', ['fee']],
    ['CONSOLIDATED FCY MARKUP FEE', 'debit', ['fee']],
    ['1% on all DCC Transaction', 'debit', ['fee']],
    ['Interest Charges', 'debit', ['interest']],
    ['SGST-CI@9%', 'debit', ['fee']],
    ['BBPS Payment received', 'credit', []],
    ['BOOK DEPOT', 'debit', []],
    ['ONLINE SHOP REFUND', 'credit', ['refund']],
    ['CREDIT CARD PAYMENT NETBANKING', 'credit', []],
    ['PAYMENT RECEIVED THANK YOU', 'credit', []],
  ] as const)('%s (%s) → %j', (description, direction, flags) => {
    expect(cardLineFlags(description, direction)).toEqual(flags)
  })
})

describe('savingsLineFlags', () => {
  it.each([
    ['MONTHLY SAVINGS INTEREST CREDIT', 'credit', ['interest']],
    ['MONTHLY INTEREST CREDIT', 'credit', ['interest']],
    ['SB:123456789012345:Int.Pd:01-01-2026 to 31- 03-2026', 'credit', ['interest']],
    ['INTERESTPAIDTILL31-MAR-2026', 'credit', ['interest']],
    ['INTEREST PAID TILL 30-JUN-2026', 'credit', ['interest']],
    ['Charge:Annual Debit Card charges/Inv1234567890123456/01 -APR-2026/', 'debit', ['fee']],
    [
      'CGST on Charge:Annual Debit Card charges/Inv1234567890123456/01 -APR-2026/',
      'debit',
      ['fee'],
    ],
    [
      'SGST on Charge:Annual Debit Card charges/Inv1234567890123456/01 -APR-2026/',
      'debit',
      ['fee'],
    ],
    [
      'IGST on Charge:Annual Debit Card charges/Inv1234567890123456/01 -APR-2026/',
      'debit',
      ['fee'],
    ],
    ['Dr Card Charges GST ANNUAL 4321XXXXXXXX1234', 'debit', ['fee']],
    ['ATMFEESINTLW/DINCLST123456-EPR1234 123456789', 'debit', ['fee']],
    ['OCTDEC25INSTAALERTCHG1SMS-EPR12345678 12345', 'debit', ['fee']],
    ['123456BTT12345DPO1234567890123CGST', 'debit', ['fee']],
    ['123456BTT12345DPO1234567890123SGST', 'debit', ['fee']],
    ['MONTHLY INTEREST CREDIT', 'debit', []],
    ['Charge:Annual Debit Card charges', 'credit', []],
    ['UPI-INTEREST CAFE-cafe@okbank-HDFC0001234-512345678901-UPI', 'debit', []],
    ['NEFT CR-ACME0001234-ACME PAYROLL-SALARY', 'credit', []],
    ['IMPS-612345678901-RAVI RAO-SBIN0001234-XXXXXXXX5678', 'debit', []],
  ] as const)('%s (%s) → %j', (description, direction, flags) => {
    expect(savingsLineFlags(description, direction)).toEqual(flags)
  })
})
