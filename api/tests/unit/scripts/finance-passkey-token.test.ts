/**
 * @file `pnpm finance:passkey-token -- <email>`: argument parsing, and the
 * refusal on every APP_ENV but local, which comes before any database read.
 * Importing the script does not run it: it acts only when it is the entry
 * module.
 */
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  PASSKEY_TOKEN_LOCAL_ONLY,
  parsePasskeyTokenArguments,
  runFinancePasskeyToken,
} from '@/scripts/finance-passkey-token'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('parsePasskeyTokenArguments', () => {
  it('reads the email after the pnpm separator, lowercasing it', () => {
    expect(parsePasskeyTokenArguments(['--', ' Owner@Example.com '])).toBe('owner@example.com')
  })

  it.each([[[]], [['not-an-email']], [['owner@example.com', 'extra']]])(
    'prints usage for %j',
    (argv) => {
      expect(() => parsePasskeyTokenArguments(argv)).toThrow(
        'Usage: pnpm finance:passkey-token -- <email>'
      )
    }
  )
})

describe('runFinancePasskeyToken', () => {
  it.each(['dev', 'qa', 'prod'] as const)(
    'refuses APP_ENV=%s without printing a token',
    async (appEnv) => {
      const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
      await expect(
        runFinancePasskeyToken(['owner@example.com'], { APP_ENV: appEnv })
      ).resolves.toBe(1)
      expect(stdout).not.toHaveBeenCalled()
      expect(stderr).toHaveBeenCalledWith(`${PASSKEY_TOKEN_LOCAL_ONLY}\n`)
    }
  )
})
