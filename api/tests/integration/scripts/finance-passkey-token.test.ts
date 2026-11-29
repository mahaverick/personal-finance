/**
 * @file Exercises `runFinancePasskeyToken` against the real per-worker Postgres:
 * the printed token verifies as a passkey session for the named account, and
 * an unknown or deactivated account gets no token.
 */
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { runFinancePasskeyToken } from '@/scripts/finance-passkey-token'
import { verifyAccessToken } from '@/services/session.service'
import { createTrackedUser, deleteTrackedUsers } from '../../helpers/platform-users'

afterEach(async () => {
  vi.restoreAllMocks()
  await deleteTrackedUsers()
})

/**
 * Run the script on local, capturing what it prints.
 * @param argv - The arguments after the script path.
 * @returns The exit code and the text written to stdout and stderr.
 */
async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = ''
  let errors = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out += String(chunk)
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    errors += String(chunk)
    return true
  })
  const code = await runFinancePasskeyToken(argv, { APP_ENV: 'local' })
  return { code, out, err: errors }
}

describe('runFinancePasskeyToken', () => {
  it('prints a token that verifies as a passkey session for the account', async () => {
    const user = await createTrackedUser()
    const { code, out, err } = await run(['--', user.email.toUpperCase()])
    expect(code).toBe(0)
    expect(err).toBe('')
    const result = verifyAccessToken(out.trim())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.payload.sub).toBe(user.id)
    expect(result.payload.amr).toEqual(['passkey'])
    expect(typeof result.payload.sid).toBe('string')
  })

  it('prints no token for an address with no account', async () => {
    const { code, out, err } = await run(['nobody-passkey-token@example.test'])
    expect(code).toBe(1)
    expect(out).toBe('')
    expect(err).toBe('No active account has the address nobody-passkey-token@example.test.\n')
  })

  it('prints no token for a deactivated account', async () => {
    const user = await createTrackedUser({ active: false })
    const { code, out } = await run([user.email])
    expect(code).toBe(1)
    expect(out).toBe('')
  })
})
