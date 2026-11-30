/**
 * @file The holdings constants an upload and the holdings view agree on.
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  FINANCE_STATEMENT_FORMATS,
  HOLDINGS_FORMATS,
  HOLDINGS_STALE_DAYS,
  STATEMENT_FORMAT_ACCOUNTS,
  XLSX_MAGIC,
} from '@/constants/finance.constants'

describe('holdings constants', () => {
  it('every holdings format is a statement format of a broker account', () => {
    for (const format of HOLDINGS_FORMATS) {
      expect(FINANCE_STATEMENT_FORMATS).toContain(format)
      expect(STATEMENT_FORMAT_ACCOUNTS[format]).toEqual({ institution: 'zerodha', kind: 'broker' })
    }
  })

  it('an xlsx starts with the zip signature and a snapshot is stale after 45 days', () => {
    expect([...XLSX_MAGIC]).toEqual([0x50, 0x4b, 0x03, 0x04])
    expect(HOLDINGS_STALE_DAYS).toBe(45)
  })
})
