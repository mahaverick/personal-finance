import { describe, expect, it } from 'vite-plus/test'
import { formatInr, formatInrCompact, monthLabel } from '@/lib/finance-format'

describe('formatInr', () => {
  it('groups in the Indian way with two decimals', () => {
    expect(formatInr(12955690)).toBe('₹1,29,556.90')
    expect(formatInr(100)).toBe('₹1.00')
  })

  it('handles zero, small, lakh and crore amounts', () => {
    expect(formatInr(0)).toBe('₹0.00')
    expect(formatInr(5)).toBe('₹0.05')
    expect(formatInr(99999)).toBe('₹999.99')
    expect(formatInr(100000000)).toBe('₹10,00,000.00')
    expect(formatInr(1234567800)).toBe('₹1,23,45,678.00')
  })

  it('puts the sign before the symbol', () => {
    expect(formatInr(-12955690)).toBe('-₹1,29,556.90')
    expect(formatInr(-1)).toBe('-₹0.01')
  })
})

describe('monthLabel', () => {
  it('names a YYYY-MM month', () => {
    expect(monthLabel('2026-11')).toBe('Nov 2026')
    expect(monthLabel('2027-01')).toBe('Jan 2027')
  })
})

describe('formatInrCompact', () => {
  it('shortens to K, L and Cr', () => {
    expect(formatInrCompact(95000)).toBe('₹950')
    expect(formatInrCompact(150000)).toBe('₹1.5K')
    expect(formatInrCompact(12955690)).toBe('₹1.3L')
    expect(formatInrCompact(2000000000)).toBe('₹2Cr')
    expect(formatInrCompact(-12955690)).toBe('-₹1.3L')
  })
})
