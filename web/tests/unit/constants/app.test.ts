import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { APP_NAME, pageTitle } from '@/constants/app'

describe('pageTitle', () => {
  it('suffixes the page name with the app name', () => {
    expect(APP_NAME).toBe('Household Finance')
    expect(pageTitle('Profile')).toBe('Profile · Household Finance')
  })

  it('matches the title index.html ships before the app boots', () => {
    const html = readFileSync(path.resolve(import.meta.dirname, '../../../index.html'), 'utf8')
    expect(html).toContain(`<title>${APP_NAME}</title>`)
    expect(html).not.toMatch(/boilerplate/i)
  })
})
