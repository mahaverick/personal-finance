/**
 * @file The "statement imported" mail: the account, period and count in both
 * parts, escaping in the HTML part only, and tracking metadata that never
 * stores the account name and never resends.
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  FINANCE_STATEMENT_IMPORTED_TEMPLATE_KEY,
  FINANCE_STATEMENT_IMPORTED_TEMPLATE_META,
  renderFinanceStatementImportedTemplate,
  type FinanceStatementImportedVariables,
} from '@/templates/email/finance-statement-imported.template'

/**
 * A complete variables object; tests override one field at a time.
 */
const VARIABLES: FinanceStatementImportedVariables = {
  firstName: 'Ada',
  accountName: 'Joint Savings',
  periodText: '1 January 2026 to 31 March 2026',
  importedCount: '42',
  appName: 'Acme',
}

describe('renderFinanceStatementImportedTemplate', () => {
  it('renders the exact subject and text', () => {
    const rendered = renderFinanceStatementImportedTemplate(VARIABLES)

    expect(rendered.templateKey).toBe(FINANCE_STATEMENT_IMPORTED_TEMPLATE_KEY)
    expect(rendered.subject).toBe('Your Joint Savings statement is in Acme')
    expect(rendered.text).toBe(
      [
        'Hi Ada,',
        '',
        'We read your Joint Savings statement for 1 January 2026 to 31 March 2026. It added 42 new transactions to your household.',
        '',
        'Open Acme to review them.',
        '',
        '— The Acme team',
      ].join('\n')
    )
  })

  it('escapes the variables in the HTML part only', () => {
    const rendered = renderFinanceStatementImportedTemplate({
      ...VARIABLES,
      accountName: '<b>Card</b>',
    })

    expect(rendered.html).toContain('&lt;b&gt;Card&lt;/b&gt;')
    expect(rendered.html).not.toContain('<b>Card</b>')
    expect(rendered.text).toContain('<b>Card</b>')
  })

  it('refuses a missing variable', () => {
    expect(() =>
      renderFinanceStatementImportedTemplate({
        ...VARIABLES,
        importedCount: undefined as unknown as string,
      })
    ).toThrow()
  })

  it('has senderClass general, never stores the account name and never resends', () => {
    expect(FINANCE_STATEMENT_IMPORTED_TEMPLATE_META).toEqual({
      senderClass: 'general',
      previewVariables: ['firstName', 'periodText', 'importedCount', 'appName'],
      resendAction: null,
    })
  })
})
