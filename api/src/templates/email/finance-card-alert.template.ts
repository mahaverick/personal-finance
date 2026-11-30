/**
 * @file The card-bill alert mail and its words. One template serves the four
 * alerts (`FINANCE_ALERT_KINDS`); `cardAlertCopy` writes each one's title,
 * lead and next step from its figures, and the in-app notice reads the same
 * words. An alert names amounts, due dates and accounts by their name and
 * last four digits, never a transaction, a merchant or a full number. It
 * carries no link, so it needs no UTM parameters.
 */
import type { FinanceAlertKind } from '@/constants/finance.constants'
import { formatDateInZone } from '@/utilities/date-text.utilities'
import {
  escapeHtmlForEmail,
  requireEmailVariables,
  type EmailTemplateKey,
  type EmailTemplateMeta,
  type RenderedEmail,
} from '@/utilities/email-template.utilities'
import { formatRupees } from '@/utilities/money-text.utilities'

/**
 * This template's entry in `EMAIL_TEMPLATE_KEYS`. `satisfies`, not an
 * annotation, so it keeps the literal type that `MailMessage`'s union
 * narrows on.
 */
export const FINANCE_CARD_ALERT_TEMPLATE_KEY = 'finance_card_alert' satisfies EmailTemplateKey

/**
 * The variables the mail needs, all required strings (`requireEmailVariables`
 * rejects anything else at runtime): the alert's `title`, `lead` and
 * `nextStep` come from `cardAlertCopy`.
 */
export interface FinanceCardAlertVariables {
  firstName: string
  title: string
  lead: string
  nextStep: string
  appName: string
  /**
   * The mail's closing line; "Open <app> to see the statement." when absent.
   */
  closing?: string
}

/**
 * How email tracking treats this template. It mails from the general sender.
 * The lead and next step hold amounts and account names, so only the title
 * is stored for a preview. No staff resend re-runs it: it reports a bill.
 */
export const FINANCE_CARD_ALERT_TEMPLATE_META: EmailTemplateMeta<FinanceCardAlertVariables> = {
  senderClass: 'general',
  previewVariables: ['firstName', 'title', 'appName'],
  resendAction: null,
}

const REQUIRED_VARIABLE_NAMES: ReadonlyArray<keyof FinanceCardAlertVariables> = [
  'firstName',
  'title',
  'lead',
  'nextStep',
  'appName',
]

/**
 * An account as an alert names it: its name and last four digits.
 */
interface AlertAccount {
  name: string
  mask: string
}

/**
 * What each alert states. Amounts are paise; days are `YYYY-MM-DD`.
 */
export type CardAlertFacts =
  | {
      kind: Extract<FinanceAlertKind, 'card_interest_charged'>
      card: AlertAccount
      statementDate: string
      chargesMinor: number
      /**
       * Null when the statement prints no total due.
       */
      totalDueMinor: number | null
      dueDate: string | null
    }
  | {
      kind: Extract<FinanceAlertKind, 'card_partial_payment'>
      card: AlertAccount
      dueDate: string
      totalDueMinor: number
      paidMinor: number
    }
  | {
      kind: Extract<FinanceAlertKind, 'card_bill_exceeds_balance'>
      card: AlertAccount
      dueDate: string
      remainderMinor: number
      payingAccount: AlertAccount
      balanceMinor: number
      balanceAsOf: string
    }
  | {
      kind: Extract<FinanceAlertKind, 'card_bill_due'>
      card: AlertAccount
      dueDate: string
      remainderMinor: number
    }

/**
 * An alert's words.
 */
export interface CardAlertCopy {
  title: string
  lead: string
  nextStep: string
}

/**
 * An amount in paise as copy reads it.
 * @param amountMinor - The amount.
 * @returns For example "₹1,23,456".
 */
function rupees(amountMinor: number): string {
  return `₹${formatRupees(amountMinor)}`
}

/**
 * A calendar day as copy reads it.
 * @param day - `YYYY-MM-DD`.
 * @returns For example "10 December 2026".
 */
function dayText(day: string): string {
  return formatDateInZone(new Date(`${day}T00:00:00Z`), 'UTC')
}

/**
 * An account as copy names it.
 * @param account - The account.
 * @returns For example "Regalia ••2958".
 */
function accountText(account: AlertAccount): string {
  return `${account.name} ••${account.mask}`
}

/**
 * Write an alert's title, lead and next step from its figures. The title
 * names no amount or account, since a preview stores it.
 * @param facts - What the alert states.
 * @returns The words.
 */
export function cardAlertCopy(facts: CardAlertFacts): CardAlertCopy {
  const card = accountText(facts.card)
  switch (facts.kind) {
    case 'card_interest_charged': {
      const by = facts.dueDate === null ? 'the due date' : dayText(facts.dueDate)
      return {
        title: 'Interest charged on your card',
        lead: `Your ${card} statement of ${dayText(facts.statementDate)} charged ${rupees(facts.chargesMinor)} in interest and fees.`,
        nextStep: `Pay the full ${facts.totalDueMinor === null ? 'amount due' : rupees(facts.totalDueMinor)} by ${by} to stop more interest.`,
      }
    }
    case 'card_partial_payment': {
      return {
        title: 'Card bill not paid in full',
        lead: `You paid ${rupees(facts.paidMinor)} of the ${rupees(facts.totalDueMinor)} due on ${dayText(facts.dueDate)} for ${card}.`,
        nextStep: `Pay the remaining ${rupees(facts.totalDueMinor - facts.paidMinor)} now to limit the interest.`,
      }
    }
    case 'card_bill_exceeds_balance': {
      return {
        title: 'Card bill is more than your balance',
        lead: `${rupees(facts.remainderMinor)} is due on ${dayText(facts.dueDate)} for ${card}, and ${accountText(facts.payingAccount)} held ${rupees(facts.balanceMinor)} on ${dayText(facts.balanceAsOf)}.`,
        nextStep: `Move at least ${rupees(facts.remainderMinor - facts.balanceMinor)} into ${accountText(facts.payingAccount)} before ${dayText(facts.dueDate)}.`,
      }
    }
    case 'card_bill_due': {
      return {
        title: 'Card bill due',
        lead: `${rupees(facts.remainderMinor)} is due on ${dayText(facts.dueDate)} for ${card}.`,
        nextStep: 'Pay it in full by then to avoid interest.',
      }
    }
  }
}

/**
 * Render a card-bill alert, as plain text and HTML.
 * @param variables - See `FinanceCardAlertVariables`.
 * @returns The rendered subject, text, and HTML, plus this template's key.
 * @throws {Error} When any required variable is missing — see `requireEmailVariables`.
 */
export function renderFinanceCardAlertTemplate(
  variables: FinanceCardAlertVariables
): RenderedEmail {
  const { firstName, title, lead, nextStep, appName } = requireEmailVariables(
    variables,
    REQUIRED_VARIABLE_NAMES,
    FINANCE_CARD_ALERT_TEMPLATE_KEY
  )

  const subject = title
  const open = variables.closing ?? `Open ${appName} to see the statement.`

  const text = [
    `Hi ${firstName},`,
    '',
    lead,
    '',
    nextStep,
    '',
    open,
    '',
    `— The ${appName} team`,
  ].join('\n')

  const html = `<!doctype html>
<html>
  <body style="font-family: sans-serif; line-height: 1.5;">
    <p>Hi ${escapeHtmlForEmail(firstName)},</p>
    <p>${escapeHtmlForEmail(lead)}</p>
    <p>${escapeHtmlForEmail(nextStep)}</p>
    <p>${escapeHtmlForEmail(open)}</p>
    <p>— The ${escapeHtmlForEmail(appName)} team</p>
  </body>
</html>`

  return { templateKey: FINANCE_CARD_ALERT_TEMPLATE_KEY, subject, text, html }
}
