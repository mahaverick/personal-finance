/**
 * @file The rules that tell a move between the household's own accounts, or
 * a card bill payment, from spending.
 */

import type { FinanceInstitution } from '@/constants/finance.constants'

/**
 * The HDFC BillPay biller codes that are HDFC credit cards, as a savings
 * debit prints them (`IBBILLPAYDR-HDFCVI-…`). A BillPay to any other biller,
 * such as an electricity or phone company, is spending. Only codes seen on a
 * statement belong here; a card paid under another code reads as spending
 * until it is added, and a person can move it to Transfers meanwhile.
 */
const HDFC_BILLPAY_CARD_CODES = ['HDFCVI', 'HDFCCC'] as const

/**
 * An HDFC BillPay debit to an HDFC card, compared against the merchant with
 * its spaces removed.
 */
const HDFC_CARD_BILLPAY_PATTERNS = HDFC_BILLPAY_CARD_CODES.map((code) => `BILLPAYDR${code}`)

/**
 * Savings-debit merchants that pay a credit card, compared against the
 * merchant with its spaces removed (`ICICIBANKCREDITCA` reads as `CREDITCA`).
 * `MYAXIS-NETBANK` is left out on purpose: it pays Axis, and whether the
 * target is an Axis savings account or a card is not known, so it can only
 * pair as an account-to-account transfer.
 */
export const CARD_PAYMENT_PATTERNS: readonly string[] = [
  ...HDFC_CARD_BILLPAY_PATTERNS,
  'CREDITCARD',
  'CREDITCA',
  'PAYMENTONCRED',
  'CREDCCBP',
]

/**
 * What an unpaired savings debit that names no card number must say to pay a
 * card of each issuer, compared against the merchant with its spaces
 * removed. Aggregators such as CRED or Google Pay name no issuer, so only a
 * card number ties one of their payments to a card. Axis has no entry: no
 * Axis card narration is known yet, so an Axis card counts only a payment
 * that names its number.
 */
export const CARD_ISSUER_MARKERS: Readonly<Record<FinanceInstitution, readonly string[]>> = {
  hdfc: HDFC_CARD_BILLPAY_PATTERNS,
  icici: ['ICICIBANKCREDITCA'],
  axis: [],
  idfc_first: [],
  zerodha: [],
  other: [],
}

/**
 * What a credit card's bill-payment credit says, compared against the
 * merchant with its spaces removed.
 */
export const CARD_BILL_CREDIT_PATTERNS: readonly string[] = ['CREDITCARDPAYMENT', 'PAYMENTRECEIVED']

/**
 * The most days between the two halves of a transfer.
 */
export const TRANSFER_MAX_DAYS_APART = 3
