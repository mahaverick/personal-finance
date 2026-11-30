/**
 * @file The card-bill alert mail and its words: each kind's title, lead and
 * next step in Indian digit grouping with calendar dates, the mail's exact
 * text, escaping in the HTML part only, and tracking metadata that stores
 * only the title.
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  cardAlertCopy,
  FINANCE_CARD_ALERT_TEMPLATE_KEY,
  FINANCE_CARD_ALERT_TEMPLATE_META,
  renderFinanceCardAlertTemplate,
} from '@/templates/email/finance-card-alert.template'

const CARD = { name: 'Regalia', mask: '2958' }

describe('cardAlertCopy', () => {
  it('states the interest charged and the full amount to pay by the due date', () => {
    expect(
      cardAlertCopy({
        kind: 'card_interest_charged',
        card: CARD,
        statementDate: '2026-11-20',
        chargesMinor: 360_000,
        totalDueMinor: 62_480_000,
        dueDate: '2026-12-10',
      })
    ).toEqual({
      title: 'Interest charged on your card',
      lead: 'Your Regalia ••2958 statement of 20 November 2026 charged ₹3,600 in interest and fees.',
      nextStep: 'Pay the full ₹6,24,800 by 10 December 2026 to stop more interest.',
    })
  })

  it('names no date for a statement that prints no due date', () => {
    const copy = cardAlertCopy({
      kind: 'card_interest_charged',
      card: CARD,
      statementDate: '2026-11-20',
      chargesMinor: 360_050,
      totalDueMinor: 100,
      dueDate: null,
    })
    expect(copy.lead).toContain('₹3,600.50')
    expect(copy.nextStep).toBe('Pay the full ₹1 by the due date to stop more interest.')
  })

  it('asks for the full amount due when the statement prints no total', () => {
    const copy = cardAlertCopy({
      kind: 'card_interest_charged',
      card: CARD,
      statementDate: '2026-11-20',
      chargesMinor: 360_000,
      totalDueMinor: null,
      dueDate: '2026-12-10',
    })
    expect(copy.nextStep).toBe('Pay the full amount due by 10 December 2026 to stop more interest.')
  })

  it('states what was paid, what was due and what is left', () => {
    expect(
      cardAlertCopy({
        kind: 'card_partial_payment',
        card: CARD,
        dueDate: '2026-12-10',
        totalDueMinor: 62_480_000,
        paidMinor: 20_000_000,
      })
    ).toEqual({
      title: 'Card bill not paid in full',
      lead: 'You paid ₹2,00,000 of the ₹6,24,800 due on 10 December 2026 for Regalia ••2958.',
      nextStep: 'Pay the remaining ₹4,24,800 now to limit the interest.',
    })
  })

  it('states the bill, the balance and the gap to move', () => {
    expect(
      cardAlertCopy({
        kind: 'card_bill_exceeds_balance',
        card: CARD,
        dueDate: '2026-12-10',
        remainderMinor: 7_265_000,
        payingAccount: { name: 'Joint Savings', mask: '1234' },
        balanceMinor: 3_500_000,
        balanceAsOf: '2026-12-03',
      })
    ).toEqual({
      title: 'Card bill is more than your balance',
      lead: '₹72,650 is due on 10 December 2026 for Regalia ••2958, and Joint Savings ••1234 held ₹35,000 on 3 December 2026.',
      nextStep: 'Move at least ₹37,650 into Joint Savings ••1234 before 10 December 2026.',
    })
  })

  it('states the amount and the due date of a bill due', () => {
    expect(
      cardAlertCopy({
        kind: 'card_bill_due',
        card: CARD,
        dueDate: '2026-12-10',
        remainderMinor: 7_265_000,
      })
    ).toEqual({
      title: 'Card bill due',
      lead: '₹72,650 is due on 10 December 2026 for Regalia ••2958.',
      nextStep: 'Pay it in full by then to avoid interest.',
    })
  })
})

describe('renderFinanceCardAlertTemplate', () => {
  it('closes with the statement line unless a closing line is given', () => {
    const base = { firstName: 'Ada', title: 'T', lead: 'L', nextStep: 'N', appName: 'Acme' }
    expect(renderFinanceCardAlertTemplate(base).text).toContain('Open Acme to see the statement.')
    const rendered = renderFinanceCardAlertTemplate({
      ...base,
      closing: 'Open Acme to see your budgets.',
    })
    expect(rendered.text).toContain('Open Acme to see your budgets.')
    expect(rendered.text).not.toContain('see the statement')
  })

  it('renders the exact subject and text, and escapes the HTML part only', () => {
    const rendered = renderFinanceCardAlertTemplate({
      firstName: 'Ada',
      title: 'Card bill due',
      lead: '₹72,650 is due on 10 December 2026 for <Regalia> ••2958.',
      nextStep: 'Pay it in full by then to avoid interest.',
      appName: 'Acme',
    })

    expect(rendered.templateKey).toBe(FINANCE_CARD_ALERT_TEMPLATE_KEY)
    expect(rendered.subject).toBe('Card bill due')
    expect(rendered.text).toBe(
      [
        'Hi Ada,',
        '',
        '₹72,650 is due on 10 December 2026 for <Regalia> ••2958.',
        '',
        'Pay it in full by then to avoid interest.',
        '',
        'Open Acme to see the statement.',
        '',
        '— The Acme team',
      ].join('\n')
    )
    expect(rendered.html).toContain('&lt;Regalia&gt;')
    expect(rendered.html).not.toContain('<Regalia>')
  })

  it('stores only the title for a preview and never resends', () => {
    expect(FINANCE_CARD_ALERT_TEMPLATE_META).toEqual({
      senderClass: 'general',
      previewVariables: ['firstName', 'title', 'appName'],
      resendAction: null,
    })
  })
})
