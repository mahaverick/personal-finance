import { IconAlertTriangle } from '@tabler/icons-react'
import { Link } from '@tanstack/react-router'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { STATUS_LABELS } from '@/constants/finance'
import { formatDay } from '@/lib/finance-holdings'
import type { FinanceAccount, FinanceStatement, OverdueAccount } from '@/types/finance.types'

/**
 * The banner's title: how many statements need attention and how many
 * accounts are overdue, each part only when it has any, such as
 * "2 statements need attention, 1 account is overdue".
 */
function bannerTitle(statements: number, overdue: number): string {
  const parts: string[] = []
  if (statements > 0) {
    parts.push(
      statements === 1 ? '1 statement needs attention' : `${statements} statements need attention`
    )
  }
  if (overdue > 0) {
    parts.push(overdue === 1 ? '1 account is overdue' : `${overdue} accounts are overdue`)
  }
  return parts.join(', ')
}

/**
 * A warning above the overview when a statement waits on the household: it
 * needs a look (`needs_review`) or its password (`password_needed`), or an
 * account's newest statement is overdue. Each line names the account and the
 * state in words; links open the list. Nothing renders when both lists are empty.
 */
export function StatementsBanner({
  slug,
  statements,
  accounts,
  overdue = [],
}: {
  slug: string
  statements: readonly FinanceStatement[]
  accounts: readonly FinanceAccount[]
  overdue?: readonly OverdueAccount[]
}) {
  if (statements.length === 0 && overdue.length === 0) return null
  return (
    <Alert variant="warning" role="status" aria-label="Statements need attention">
      <IconAlertTriangle aria-hidden="true" />
      <AlertTitle>{bannerTitle(statements.length, overdue.length)}</AlertTitle>
      <AlertDescription>
        <ul className="list-disc pl-4">
          {statements.map((statement) => {
            const account = accounts.find((candidate) => candidate.id === statement.accountId)
            return (
              <li key={statement.id}>
                {account === undefined
                  ? 'A statement'
                  : `${account.name} ••••${account.numberMask}`}
                {': '}
                {STATUS_LABELS[statement.status]}
              </li>
            )
          })}
          {overdue.map((account) => (
            <li key={account.accountId}>
              {account.name}: latest statement ends {formatDay(account.latestPeriodEnd)} — upload a
              newer one.
            </li>
          ))}
        </ul>
        <Link
          to="/tenants/$slug/finance/statements"
          params={{ slug }}
          search={statements.length === 0 ? {} : { status: 'needs_review,password_needed' }}
          className="underline underline-offset-4"
        >
          Open statements
        </Link>
      </AlertDescription>
    </Alert>
  )
}
