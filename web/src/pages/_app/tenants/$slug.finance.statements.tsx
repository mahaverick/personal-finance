import { createFileRoute } from '@tanstack/react-router'
import { StatementList } from '@/components/features/finance/statement-list'
import { StatementUpload } from '@/components/features/finance/statement-upload'
import { useListQuery } from '@/components/shared/data-table/use-list-query'
import { useListSearch } from '@/components/shared/data-table/use-list-search'
import { Note } from '@/components/shared/note'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { QueryState } from '@/components/shared/query-state'
import { CardRowsSkeleton } from '@/components/shared/section-skeleton'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { pageTitle } from '@/constants/app'
import { useWorkspacePageTitle } from '@/hooks/use-workspace-page-title'
import { useFinanceAccounts } from '@/queries/finance-accounts.queries'
import { statementsList } from '@/queries/finance-statements-list.queries'
import { statementsListOptions } from '@/queries/finance-statements.queries'
import { useMyRole } from '@/queries/tenant.queries'

/** The household's statements: upload PDFs, and see what became of each. */
export const Route = createFileRoute('/_app/tenants/$slug/finance/statements')({
  validateSearch: statementsList.schema,
  head: () => ({ meta: [{ title: pageTitle('Statements') }] }),
  staticData: { crumb: 'Statements' },
  component: StatementsPage,
  pendingComponent: DetailTabPending,
})

/**
 * The upload card over the list. A viewer sees the list and a note, never the
 * upload; the API refuses their writes anyway. The list refreshes when a
 * `finance_statement_*` notification arrives (`useNotificationStream`).
 */
function StatementsPage() {
  const { slug } = Route.useParams()
  useWorkspacePageTitle('Statements', slug)
  const { role } = useMyRole(slug)
  const canWrite = role !== undefined && role !== 'viewer'
  const accounts = useFinanceAccounts(slug)
  const list = useListSearch(statementsList)
  const statements = useListQuery(list, (request) => statementsListOptions(slug, request))

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Upload statements</h2>
          </CardTitle>
          <CardDescription>
            Pick the account, then choose its statement PDFs. We read them in the background.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canWrite ? (
            <QueryState query={accounts} name="Accounts" skeleton={<CardRowsSkeleton rows={2} />}>
              {(data) => <StatementUpload slug={slug} accounts={data} />}
            </QueryState>
          ) : (
            <Note tone="passive">Viewers can look at statements but not upload them.</Note>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Statements</h2>
          </CardTitle>
          <CardDescription>
            Every statement the household has uploaded, newest first.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <StatementList
            slug={slug}
            query={statements}
            accounts={accounts.data ?? []}
            canWrite={canWrite}
          />
        </CardContent>
      </Card>
    </div>
  )
}
