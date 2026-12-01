/**
 * @file The statement-overdue words: the account and the day its latest
 * statement ends, with no merchant, description or amount.
 */
import { describe, expect, it } from 'vite-plus/test'
import { statementOverdueAlertCopy } from '@/templates/email/finance-statement-overdue-alert.template'

describe('statementOverdueAlertCopy', () => {
  it('names the account and the last day, and asks for a newer statement', () => {
    expect(
      statementOverdueAlertCopy({
        kind: 'statement_overdue',
        accountName: 'Card A',
        latestPeriodEnd: '2027-01-05',
      })
    ).toEqual({
      title: 'Statement overdue',
      lead: 'Card A: the latest statement ends 5 January 2027.',
      nextStep: 'Upload a newer one to keep budgets and the forecast up to date.',
    })
  })
})
