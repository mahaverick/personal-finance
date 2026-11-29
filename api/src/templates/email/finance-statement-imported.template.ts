/**
 * @file The "statement imported" mail: tells the person who uploaded a
 * statement that its lines are in the household's books, with the account,
 * the period and how many new transactions it added. It names no amount and
 * no transaction, and carries no link, so it needs no UTM parameters.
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
export const FINANCE_STATEMENT_IMPORTED_TEMPLATE_KEY =
  'finance_statement_imported' satisfies EmailTemplateKey

/**
 * The variables the mail needs. All are required strings:
 * `requireEmailVariables` rejects anything else at runtime. `periodText` reads
 * like "1 January 2026 to 31 March 2026"; `importedCount` is a whole number.
 */
export interface FinanceStatementImportedVariables {
  firstName: string
  accountName: string
  periodText: string
  importedCount: string
  appName: string
}

/**
 * How email tracking treats this template. It mails from the general sender.
 * The account name is the household's own label, so it is never stored for a
 * preview. No staff resend re-runs it: it reports an import that already happened.
 */
export const FINANCE_STATEMENT_IMPORTED_TEMPLATE_META: EmailTemplateMeta<FinanceStatementImportedVariables> =
  {
    senderClass: 'general',
    previewVariables: ['firstName', 'periodText', 'importedCount', 'appName'],
    resendAction: null,
  }

const REQUIRED_VARIABLE_NAMES: ReadonlyArray<keyof FinanceStatementImportedVariables> = [
  'firstName',
  'accountName',
  'periodText',
  'importedCount',
  'appName',
]

/**
 * Render the "statement imported" message, as plain text and HTML.
 * @param variables - See `FinanceStatementImportedVariables`.
 * @returns The rendered subject, text, and HTML, plus this template's key.
 * @throws {Error} When any required variable is missing — see `requireEmailVariables`.
 */
export function renderFinanceStatementImportedTemplate(
  variables: FinanceStatementImportedVariables
): RenderedEmail {
  const { firstName, accountName, periodText, importedCount, appName } = requireEmailVariables(
    variables,
    REQUIRED_VARIABLE_NAMES,
    FINANCE_STATEMENT_IMPORTED_TEMPLATE_KEY
  )

  const subject = `Your ${accountName} statement is in ${appName}`
  const lead = `We read your ${accountName} statement for ${periodText}. It added ${importedCount} new transactions to your household.`
  const nextStep = `Open ${appName} to review them.`

  const text = [`Hi ${firstName},`, '', lead, '', nextStep, '', `— The ${appName} team`].join('\n')

  const html = `<!doctype html>
<html>
  <body style="font-family: sans-serif; line-height: 1.5;">
    <p>Hi ${escapeHtmlForEmail(firstName)},</p>
    <p>${escapeHtmlForEmail(lead)}</p>
    <p>${escapeHtmlForEmail(nextStep)}</p>
    <p>— The ${escapeHtmlForEmail(appName)} team</p>
  </body>
</html>`

  return { templateKey: FINANCE_STATEMENT_IMPORTED_TEMPLATE_KEY, subject, text, html }
}
