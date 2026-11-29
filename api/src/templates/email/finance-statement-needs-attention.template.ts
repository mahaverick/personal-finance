/**
 * @file The "statement needs attention" mail: tells the person who uploaded a
 * statement that its import stopped or found totals that don't match, and
 * what to do next. `detail` is fixed copy chosen by the import (never a
 * difference in rupees, an amount or a transaction). It carries no link, so
 * it needs no UTM parameters.
 */
import {
  escapeHtmlForEmail,
  requireEmailVariables,
  type EmailTemplateKey,
  type EmailTemplateMeta,
  type RenderedEmail,
} from '@/utilities/email-template.utilities'

/**
 * This template's entry in `EMAIL_TEMPLATE_KEYS`. `satisfies`, not an
 * annotation, so it keeps the literal type that `MailMessage`'s union
 * narrows on.
 */
export const FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_KEY =
  'finance_statement_needs_attention' satisfies EmailTemplateKey

/**
 * The variables the mail needs. All are required strings:
 * `requireEmailVariables` rejects anything else at runtime. `detail` is what
 * happened and the next step, as the statement's status detail says it.
 */
export interface FinanceStatementNeedsAttentionVariables {
  firstName: string
  accountName: string
  detail: string
  appName: string
}

/**
 * How email tracking treats this template. It mails from the general sender.
 * The account name is the household's own label, so it is never stored for a
 * preview. No staff resend re-runs it: it reports an import that already ended.
 */
export const FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_META: EmailTemplateMeta<FinanceStatementNeedsAttentionVariables> =
  {
    senderClass: 'general',
    previewVariables: ['firstName', 'detail', 'appName'],
    resendAction: null,
  }

const REQUIRED_VARIABLE_NAMES: ReadonlyArray<keyof FinanceStatementNeedsAttentionVariables> = [
  'firstName',
  'accountName',
  'detail',
  'appName',
]

/**
 * Render the "statement needs attention" message, as plain text and HTML.
 * @param variables - See `FinanceStatementNeedsAttentionVariables`.
 * @returns The rendered subject, text, and HTML, plus this template's key.
 * @throws {Error} When any required variable is missing — see `requireEmailVariables`.
 */
export function renderFinanceStatementNeedsAttentionTemplate(
  variables: FinanceStatementNeedsAttentionVariables
): RenderedEmail {
  const { firstName, accountName, detail, appName } = requireEmailVariables(
    variables,
    REQUIRED_VARIABLE_NAMES,
    FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_KEY
  )

  const subject = `Your ${accountName} statement needs attention`
  const lead = `Your ${accountName} statement needs a look.`
  const nextStep = `Open ${appName} to see the statement.`

  const text = [
    `Hi ${firstName},`,
    '',
    lead,
    '',
    detail,
    '',
    nextStep,
    '',
    `— The ${appName} team`,
  ].join('\n')

  const html = `<!doctype html>
<html>
  <body style="font-family: sans-serif; line-height: 1.5;">
    <p>Hi ${escapeHtmlForEmail(firstName)},</p>
    <p>${escapeHtmlForEmail(lead)}</p>
    <p>${escapeHtmlForEmail(detail)}</p>
    <p>${escapeHtmlForEmail(nextStep)}</p>
    <p>— The ${escapeHtmlForEmail(appName)} team</p>
  </body>
</html>`

  return { templateKey: FINANCE_STATEMENT_NEEDS_ATTENTION_TEMPLATE_KEY, subject, text, html }
}
