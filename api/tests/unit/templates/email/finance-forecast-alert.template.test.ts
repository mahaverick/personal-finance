/**
 * @file The forecast shortfall words: the account, the day as a person reads
 * it and the amount, with no amount in the title and no merchant.
 */
import { describe, expect, it } from 'vite-plus/test'
import { forecastAlertCopy } from '@/templates/email/finance-forecast-alert.template'

describe('forecastAlertCopy', () => {
  it('names the account, the day and the amount, and points to the Planning page', () => {
    expect(
      forecastAlertCopy({
        kind: 'forecast_shortfall',
        accountName: 'Salary account',
        on: '2027-04-05',
        amountMinor: -320_000,
      })
    ).toEqual({
      title: 'Balance forecast below zero',
      lead: 'Salary account may go below zero around 5 April 2027 (forecast −₹3,200).',
      nextStep: 'Check upcoming bills on the Planning page.',
    })
  })
})
