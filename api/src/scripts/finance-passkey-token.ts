/**
 * @file `pnpm finance:passkey-token -- <email>`: on local only, print an access
 * token for an existing account whose session counts as a passkey sign-in
 * (`amr` `['passkey']`), so a local script such as the statement backfill
 * can call the finance routes without a browser. The token is signed with
 * this machine's `JWT_ACCESS_SECRET` and lasts `ACCESS_TOKEN_TTL`; it has no
 * refresh row, so nothing refreshes it. It never creates an account and
 * refuses a deactivated one. Prints the token only, on stdout.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { getEnv, type Env } from '@/configs/env.config'
import { UserRepository } from '@/repositories/user.repository'
import { closeDatabase } from '@/services/database.service'
import { signAccessToken } from '@/services/session.service'
import { emailSchema } from '@/validators/auth.validators'

const userRepository = new UserRepository()

const USAGE = 'Usage: pnpm finance:passkey-token -- <email>'

/**
 * The refusal on any APP_ENV but local.
 */
export const PASSKEY_TOKEN_LOCAL_ONLY =
  'The finance passkey token runs on APP_ENV=local only. Sign in with a passkey anywhere else.'

/**
 * Read `<email>` from the command line, ignoring pnpm's `--`.
 * @param argv - The arguments after the script path.
 * @returns The normalised email.
 * @throws {Error} The usage line for a missing, extra or malformed argument.
 */
export function parsePasskeyTokenArguments(argv: readonly string[]): string {
  const [email, ...extra] = argv.filter((argument) => argument !== '--')
  const parsed = emailSchema.safeParse(email)
  if (extra.length > 0 || !parsed.success) throw new Error(USAGE)
  return parsed.data
}

/**
 * Check the environment, find the account and print its token.
 * @param argv - The arguments after the script path.
 * @param env - The environment slice; defaults to the validated environment.
 * @returns The process exit code: 0 on success, 1 on a refusal or any failure.
 */
export async function runFinancePasskeyToken(
  argv: readonly string[],
  env: Pick<Env, 'APP_ENV'> = getEnv()
): Promise<number> {
  try {
    if (env.APP_ENV !== 'local') throw new Error(PASSKEY_TOKEN_LOCAL_ONLY)
    const email = parsePasskeyTokenArguments(argv)
    const user = await userRepository.findByEmail(email)
    if (user === undefined || !user.active) {
      throw new Error(`No active account has the address ${email}.`)
    }
    process.stdout.write(`${signAccessToken(user, randomUUID(), null, 'passkey')}\n`)
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runFinancePasskeyToken(process.argv.slice(2))
  await closeDatabase()
}
