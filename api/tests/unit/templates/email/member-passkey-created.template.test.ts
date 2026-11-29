/**
 * @file The "a member added a passkey" security mail: the member, the time and
 * the next step in both parts, escaping in the HTML part only, and tracking
 * metadata that never stores the member's name and never resends.
 */
import { describe, expect, it } from 'vite-plus/test'
import {
  MEMBER_PASSKEY_CREATED_TEMPLATE_KEY,
  MEMBER_PASSKEY_CREATED_TEMPLATE_META,
  renderMemberPasskeyCreatedTemplate,
  type MemberPasskeyCreatedVariables,
} from '@/templates/email/member-passkey-created.template'

/**
 * A complete variables object; tests override one field at a time.
 */
const VARIABLES: MemberPasskeyCreatedVariables = {
  firstName: 'Ada',
  memberName: 'Grace Hopper',
  occurredAt: '15:42 UTC on 20 October 2026',
  appName: 'Acme',
}

describe('renderMemberPasskeyCreatedTemplate', () => {
  it('renders the exact subject and text', () => {
    const rendered = renderMemberPasskeyCreatedTemplate(VARIABLES)

    expect(rendered.templateKey).toBe(MEMBER_PASSKEY_CREATED_TEMPLATE_KEY)
    expect(rendered.subject).toBe('Grace Hopper added a passkey to their Acme account')
    expect(rendered.text).toBe(
      [
        'Hi Ada,',
        '',
        'Grace Hopper added their first passkey to their Acme account at 15:42 UTC on 20 October 2026, while signed in by email link or Google.',
        '',
        "If Grace Hopper didn't do this, tell them now. They can contact support to reset their passkeys.",
        '',
        '— The Acme team',
      ].join('\n')
    )
  })

  it('escapes the variables in the HTML part only', () => {
    const rendered = renderMemberPasskeyCreatedTemplate({ ...VARIABLES, memberName: '<b>Eve</b>' })

    expect(rendered.html).toContain('&lt;b&gt;Eve&lt;/b&gt;')
    expect(rendered.html).not.toContain('<b>Eve</b>')
    expect(rendered.text).toContain('<b>Eve</b>')
  })

  it('refuses a missing variable', () => {
    expect(() =>
      renderMemberPasskeyCreatedTemplate({
        ...VARIABLES,
        memberName: undefined as unknown as string,
      })
    ).toThrow()
  })

  it('has senderClass general, never stores the member name and never resends', () => {
    expect(MEMBER_PASSKEY_CREATED_TEMPLATE_META).toEqual({
      senderClass: 'general',
      previewVariables: ['firstName', 'occurredAt', 'appName'],
      resendAction: null,
    })
  })
})
