/**
 * @file How far an account's statements reach into a budget month: none
 * (nothing reaches the month's first day), partial (the latest statement ends
 * inside the month before its last day, or before today in the current
 * month), or covered.
 */
import { describe, expect, it } from 'vite-plus/test'
import { coverageStatus } from '@/services/finance/budget.service'

describe('coverageStatus', () => {
  it('a past month', () => {
    const today = '2027-05-10'
    expect(coverageStatus(null, '2027-03', today)).toBe('none')
    expect(coverageStatus('2027-02-28', '2027-03', today)).toBe('none')
    expect(coverageStatus('2027-03-01', '2027-03', today)).toBe('partial')
    expect(coverageStatus('2027-03-30', '2027-03', today)).toBe('partial')
    expect(coverageStatus('2027-03-31', '2027-03', today)).toBe('covered')
    expect(coverageStatus('2027-04-15', '2027-03', today)).toBe('covered')
  })

  it('the current month counts up to today', () => {
    const today = '2027-05-10'
    expect(coverageStatus('2027-04-30', '2027-05', today)).toBe('none')
    expect(coverageStatus('2027-05-09', '2027-05', today)).toBe('partial')
    expect(coverageStatus('2027-05-10', '2027-05', today)).toBe('covered')
  })
})
