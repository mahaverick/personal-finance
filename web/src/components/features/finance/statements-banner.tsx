import { IconAlertTriangle } from '@tabler/icons-react'
import { Link } from '@tanstack/react-router'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { STATUS_LABELS } from '@/constants/finance'
import type { FinanceAccount, FinanceStatement } from '@/types/finance.types'

/**
 * A warning above the overview when a statement waits on the household: it
 * needs a look (`needs_review`) or its password (`password_needed`). Each
 * line names the account and the state in words; one link opens the list.
 * Nothing renders for an empty list.
 */
export function StatementsBanner({
  slug,
  statements,
  accounts,
}: {
  slug: string
  statements: readonly FinanceStatement[]
  accounts: readonly FinanceAccount[]
}) {
  if (statements.length === 0) return null
  return (
    <Alert variant="warning" role="status" aria-label="Statements need attention">
      <IconAlertTriangle aria-hidden="true" />
      <AlertTitle>
        {statements.length === 1
          ? 'One statement needs attention'
          : `${statements.length} statements need attention`}
      </AlertTitle>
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
        </ul>
        <Link
          to="/tenants/$slug/finance/statements"
          params={{ slug }}
          search={{ status: 'needs_review,password_needed' }}
          className="underline underline-offset-4"
        >
          Open statements
        </Link>
      </AlertDescription>
    </Alert>
  )
}
