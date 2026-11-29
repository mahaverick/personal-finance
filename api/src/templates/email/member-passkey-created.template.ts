/**
 * @file The "a member added a passkey" security mail: tells the other members
 * of a user's workspaces that the user created their first passkey from a
 * session that did not sign in by passkey (an email link or Google). Mailbox
 * access alone can do that, and the user's own notice goes to that same
 * mailbox, so a fellow member is the one who can notice an enrolment the user
 * did not make. It carries no link, so it needs no UTM parameters.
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
export const MEMBER_PASSKEY_CREATED_TEMPLATE_KEY =
  'member_passkey_created' satisfies EmailTemplateKey

/**
 * The variables the mail needs. All are required strings:
 * `requireEmailVariables` rejects anything else at runtime. `memberName` is
 * the enrolling user's name, or their address when they have no name.
 */
export interface MemberPasskeyCreatedVariables {
  firstName: string
  memberName: string
  occurredAt: string
  appName: string
}

/**
 * How email tracking treats this template. Its variables carry no secret, so
 * it mails from the general sender. `memberName` names another person, so it
 * is never stored for a preview. No staff resend re-runs it: a resend would
 * repeat a notice about an event that already happened.
 */
export const MEMBER_PASSKEY_CREATED_TEMPLATE_META: EmailTemplateMeta<MemberPasskeyCreatedVariables> =
  {
    senderClass: 'general',
    previewVariables: ['firstName', 'occurredAt', 'appName'],
    resendAction: null,
  }

const REQUIRED_VARIABLE_NAMES: ReadonlyArray<keyof MemberPasskeyCreatedVariables> = [
  'firstName',
  'memberName',
  'occurredAt',
  'appName',
]

/**
 * Render the "a member added a passkey" message, as plain text and HTML.
 * @param variables - See `MemberPasskeyCreatedVariables`.
 * @returns The rendered subject, text, and HTML, plus this template's key.
 * @throws {Error} When any required variable is missing — see `requireEmailVariables`.
 */
export function renderMemberPasskeyCreatedTemplate(
  variables: MemberPasskeyCreatedVariables
): RenderedEmail {
  const { firstName, memberName, occurredAt, appName } = requireEmailVariables(
    variables,
    REQUIRED_VARIABLE_NAMES,
    MEMBER_PASSKEY_CREATED_TEMPLATE_KEY
  )

  const subject = `${memberName} added a passkey to their ${appName} account`
  const lead = `${memberName} added their first passkey to their ${appName} account at ${occurredAt}, while signed in by email link or Google.`
  const nextStep = `If ${memberName} didn't do this, tell them now. They can contact support to reset their passkeys.`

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

  return { templateKey: MEMBER_PASSKEY_CREATED_TEMPLATE_KEY, subject, text, html }
}
