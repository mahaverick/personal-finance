/**
 * @file The unusual-transaction words: the account, the amount and the day,
 * never the merchant or the description.
 */
import { describe, expect, it } from 'vite-plus/test'
import { unusualTransactionAlertCopy } from '@/templates/email/finance-unusual-transaction-alert.template'

describe('unusualTransactionAlertCopy', () => {
  it('says a large payment is larger than usual', () => {
    expect(
      unusualTransactionAlertCopy({
        kind: 'unusual_transaction',
        accountName: 'Card A',
        postedOn: '2027-01-05',
        amountMinor: 6_000_000,
        reason: 'large',
      })
    ).toEqual({
      title: 'Unusual payment',
      lead: 'Card A: a ₹60,000 payment on 5 January 2027 is larger than usual.',
      nextStep: 'Check it on the Transactions page.',
    })
  })

  it('says a new-merchant payment went to a new merchant', () => {
    expect(
      unusualTransactionAlertCopy({
        kind: 'unusual_transaction',
        accountName: 'Card A',
        postedOn: '2027-01-05',
        amountMinor: 1_050_050,
        reason: 'new_merchant',
      }).lead
    ).toBe('Card A: a ₹10,500.50 payment on 5 January 2027 to a new merchant.')
  })
})
