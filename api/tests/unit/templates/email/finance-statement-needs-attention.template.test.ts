/**
 * @file The "statement needs attention" mail: the account and the detail in
 * both parts, escaping in the HTML part only, and tracking metadata that
 * never stores the account name and never resends.
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_KEY,
  FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_META,
  renderFinanceStatementNeedsAttentionTemplate,
  type FinanceStatementNeedsAttentionVariables,
} from '@/templates/email/finance-statement-needs-attention.template'

/**
 * A complete variables object; tests override one field at a time.
 */
const VARIABLES: FinanceStatementNeedsAttentionVariables = {
  firstName: 'Ada',
  accountName: 'Rewards Card',
  detail: 'This PDF is over 15 MB. Download a shorter period from your bank, then upload it.',
  appName: 'Acme',
}

describe('renderFinanceStatementNeedsAttentionTemplate', () => {
  it('renders the exact subject and text', () => {
    const rendered = renderFinanceStatementNeedsAttentionTemplate(VARIABLES)

    expect(rendered.templateKey).toBe(FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_KEY)
    expect(rendered.subject).toBe('Your Rewards Card statement needs attention')
    expect(rendered.text).toBe(
      [
        'Hi Ada,',
        '',
        'Your Rewards Card statement needs a look.',
        '',
        'This PDF is over 15 MB. Download a shorter period from your bank, then upload it.',
        '',
        'Open Acme to see the statement.',
        '',
        '— The Acme team',
      ].join('\n')
    )
  })

  it('escapes the variables in the HTML part only', () => {
    const rendered = renderFinanceStatementNeedsAttentionTemplate({
      ...VARIABLES,
      accountName: '<b>Card</b>',
    })

    expect(rendered.html).toContain('&lt;b&gt;Card&lt;/b&gt;')
    expect(rendered.html).not.toContain('<b>Card</b>')
    expect(rendered.text).toContain('<b>Card</b>')
  })

  it('refuses a missing variable', () => {
    expect(() =>
      renderFinanceStatementNeedsAttentionTemplate({
        ...VARIABLES,
        detail: undefined as unknown as string,
      })
    ).toThrow()
  })

  it('has senderClass general, never stores the account name and never resends', () => {
    expect(FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_META).toEqual({
      senderClass: 'general',
      previewVariables: ['firstName', 'detail', 'appName'],
      resendAction: null,
    })
  })
})
