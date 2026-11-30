/**
 * @file The budget and spend-target alert words: amounts in Indian digit
 * grouping, the month by name, the person after the category, and no title
 * that carries an amount.
 */
import { describe, expect, it } from 'vite-plus/test'
import { budgetAlertCopy } from '@/templates/email/finance-budget-alert.template'

describe('budgetAlertCopy', () => {
  it('states the warning with the spend, the budget, the month and the percentage', () => {
    expect(
      budgetAlertCopy({
        kind: 'budget_warning',
        categoryName: 'Groceries',
        memberName: 'Test Person B',
        amountMinor: 80_000_000,
        spentMinor: 41_000_000,
        month: '2026-11',
      })
    ).toEqual({
      title: 'Budget nearly used',
      lead: 'Groceries · Test Person B: ₹4,10,000 of ₹8,00,000 spent in November 2026 (51.3%).',
      nextStep: 'Open the Budgets page to see where it went.',
    })
  })

  it('states how far over budget the household is', () => {
    const copy = budgetAlertCopy({
      kind: 'budget_exceeded',
      categoryName: 'Food delivery',
      memberName: null,
      amountMinor: 600_000,
      spentMinor: 740_000,
      month: '2026-11',
    })
    expect(copy.title).toBe('Over budget')
    expect(copy.lead).toBe(
      'Food delivery: over budget by ₹1,400. ₹7,400 of ₹6,000 spent in November 2026 (123.3%).'
    )
  })

  it('says a budget reached, not exceeded, when spending equals it', () => {
    const copy = budgetAlertCopy({
      kind: 'budget_exceeded',
      categoryName: 'Food delivery',
      memberName: null,
      amountMinor: 600_000,
      spentMinor: 600_000,
      month: '2026-11',
    })
    expect(copy.title).toBe('Budget reached')
    expect(copy.lead).toBe(
      'Food delivery: has reached its budget. ₹6,000 of ₹6,000 spent in November 2026 (100%).'
    )
  })

  it('states the pace a target that is behind still needs', () => {
    const copy = budgetAlertCopy({
      kind: 'spend_target_behind',
      name: 'Card target',
      amountMinor: 100_000_000,
      spentMinor: 40_000_000,
      requiredMonthlyMinor: 15_000_000,
      recentMonthlyMinor: 8_000_000,
      endsOn: '2027-12-31',
    })
    expect(copy.title).toBe('Spend target behind')
    expect(copy.lead).toBe(
      'Card target: ₹4,00,000 of ₹10,00,000. Needs ₹1,50,000/month to 31 December 2027; recent pace ₹80,000/month.'
    )
  })

  it('states a target reached', () => {
    const copy = budgetAlertCopy({
      kind: 'spend_target_reached',
      name: 'Card target',
      amountMinor: 100_000_000,
    })
    expect(copy.title).toBe('Spend target reached')
    expect(copy.lead).toBe('Card target: ₹10,00,000 reached.')
  })

  it('names no amount in a title', () => {
    for (const kind of ['budget_warning', 'budget_exceeded'] as const) {
      const copy = budgetAlertCopy({
        kind,
        categoryName: 'Food',
        memberName: null,
        amountMinor: 100,
        spentMinor: 100,
        month: '2026-11',
      })
      expect(copy.title).not.toMatch(/₹|\d/)
    }
  })
})
