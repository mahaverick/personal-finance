import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { PeriodPicker } from '@/components/features/finance/period-picker'
import { SpendByCategoryChart } from '@/components/features/finance/spend-by-category-chart'
import { SpendByMonthChart } from '@/components/features/finance/spend-by-month-chart'
import { SpendByPerson } from '@/components/features/finance/spend-by-person'
import { StatementsBanner } from '@/components/features/finance/statements-banner'
import { SummaryCards } from '@/components/features/finance/summary-cards'
import { TopMerchants } from '@/components/features/finance/top-merchants'
import { Note } from '@/components/shared/note'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { QueryState } from '@/components/shared/query-state'
import { CardRowsSkeleton } from '@/components/shared/section-skeleton'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { pageTitle } from '@/constants/app'
import { useNow } from '@/hooks/use-now'
import { useWorkspacePageTitle } from '@/hooks/use-workspace-page-title'
import { periodRange } from '@/lib/finance-period'
import { useFinanceAccounts } from '@/queries/finance-accounts.queries'
import { overdueStatementsOptions } from '@/queries/finance-settings.queries'
import { statementsListOptions } from '@/queries/finance-statements.queries'
import { useFinanceSummary } from '@/queries/finance-summary.queries'
import { financePeriodSearchSchema } from '@/schemas/finance.schemas'
import type { FinanceSummary } from '@/types/finance.types'

/** The statement states that wait on the household, as the list's `status` filter writes them. */
const ATTENTION_REQUEST = { status: 'needs_review,password_needed' }

/** `/tenants/:slug/finance`: the household's totals and charts for a period. */
export const Route = createFileRoute('/_app/tenants/$slug/finance/')({
  validateSearch: financePeriodSearchSchema,
  head: () => ({ meta: [{ title: pageTitle('Overview') }] }),
  staticData: { crumb: 'Overview' },
  component: OverviewPage,
  pendingComponent: DetailTabPending,
})

/** Whether the summary has anything to chart: a household with no lines in the period has none. */
function isEmptySummary(summary: FinanceSummary): boolean {
  return summary.byMonth.length === 0 && summary.byCategory.length === 0
}

/**
 * The overview: a period picker (this month until the reader picks), the four
 * figures, the charts, who spent what, the top merchants, and a banner for
 * statements that wait on the household or are overdue. The period lives in the URL as
 * `from` and `to`, so a view can be linked and survives a reload.
 */
function OverviewPage() {
  const { slug } = Route.useParams()
  useWorkspacePageTitle('Overview', slug)
  const search = Route.useSearch()
  const navigate = useNavigate()
  const now = new Date(useNow())
  const { from, to } = search
  const range =
    from !== undefined && to !== undefined && from <= to
      ? { from, to }
      : periodRange('thisMonth', now)
  const summary = useFinanceSummary(slug, range.from, range.to)
  const accounts = useFinanceAccounts(slug)
  const attention = useQuery(statementsListOptions(slug, ATTENTION_REQUEST))
  const overdue = useQuery(overdueStatementsOptions(slug))

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 className="text-lg font-medium">Overview</h2>
        <PeriodPicker
          from={range.from}
          to={range.to}
          onChange={(next) => {
            if (next === null) return
            void navigate({ to: '.', search: next, replace: true })
          }}
        />
      </div>
      <StatementsBanner
        slug={slug}
        statements={attention.data?.items ?? []}
        accounts={accounts.data ?? []}
        overdue={overdue.data ?? []}
      />
      <QueryState query={summary} name="The overview" skeleton={<CardRowsSkeleton rows={4} />}>
        {(data) => (
          <>
            <SummaryCards summary={data} />
            {isEmptySummary(data) ? (
              <Note tone="passive">
                Nothing was recorded in this period. Pick another period, or upload a statement.
              </Note>
            ) : (
              <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h3>Spend by category</h3>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <SpendByCategoryChart categories={data.byCategory} />
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h3>Spend and income by month</h3>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <SpendByMonthChart months={data.byMonth} />
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h3>Spend by person</h3>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <SpendByPerson members={data.byMember} />
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>
                      <h3>Top merchants</h3>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <TopMerchants merchants={data.topMerchants} />
                  </CardContent>
                </Card>
              </div>
            )}
          </>
        )}
      </QueryState>
    </div>
  )
}
