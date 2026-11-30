import { describe, expect, it } from 'vite-plus/test'
import { statementFormatFor } from '@/constants/finance'

describe('statementFormatFor', () => {
  it('finds the format of each institution and kind with a parser', () => {
    expect(statementFormatFor('hdfc', 'savings')).toBe('hdfc_savings')
    expect(statementFormatFor('idfc_first', 'savings')).toBe('idfc_savings')
    expect(statementFormatFor('axis', 'savings')).toBe('axis_savings')
    expect(statementFormatFor('icici', 'credit_card')).toBe('icici_credit_card')
  })

  it('returns null for an account tracked by hand', () => {
    expect(statementFormatFor('axis', 'credit_card')).toBeNull()
  })
})
