import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { ChoiceSelect, type Choice } from '@/components/features/finance/choice-select'
import { HoldingsTable } from '@/components/features/finance/holdings-table'
import { Note } from '@/components/shared/note'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { Pii } from '@/components/shared/pii'
import { QueryState } from '@/components/shared/query-state'
import { CardRowsSkeleton } from '@/components/shared/section-skeleton'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { pageTitle } from '@/constants/app'
import { useWorkspacePageTitle } from '@/hooks/use-workspace-page-title'
import { formatInr } from '@/lib/finance-format'
import { formatDay, formatGain, formatPercent, gainTone } from '@/lib/finance-holdings'
import { cn } from '@/lib/utils'
import { useFinanceMembers } from '@/queries/finance-accounts.queries'
import { useHoldings } from '@/queries/finance-holdings.queries'
import { holdingsSearchSchema } from '@/schemas/finance.schemas'
import type { HoldingsAccount, HoldingsTotals, HoldingsView } from '@/types/finance.types'

/** `/tenants/:slug/finance/holdings`: what the household's broker accounts hold. */
export const Route = createFileRoute('/_app/tenants/$slug/finance/holdings')({
  validateSearch: holdingsSearchSchema,
  head: () => ({ meta: [{ title: pageTitle('Holdings') }] }),
  staticData: { crumb: 'Holdings' },
  component: HoldingsPage,
  pendingComponent: DetailTabPending,
})

/** The picker's value for "no person chosen". */
const EVERYONE = 'everyone'

/** Invested, current and gain, with the gain's sign in its text. */
function TotalsLine({
  totals,
  unverified = false,
}: {
  totals: HoldingsTotals
  unverified?: boolean
}) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-6 gap-y-1 tabular-nums">
      <span>Invested {formatInr(totals.investedMinor)}</span>
      <span>Current {formatInr(totals.presentMinor)}</span>
      <span className={cn('font-medium', gainTone(totals.pnlMinor))}>
        Gain {formatGain(totals.pnlMinor)} ({formatPercent(totals.pnlPct)})
      </span>
      {unverified && <Badge variant="outline">Needs review</Badge>}
    </p>
  )
}

/** What the page says about snapshots: stale ones, ones that do not add up, and mixed dates. */
function Banners({ accounts }: { accounts: readonly HoldingsAccount[] }) {
  const days = [...new Set(accounts.map((account) => account.asOf))]
  return (
    <>
      {accounts
        .filter((account) => account.stale)
        .map((account) => (
          <Note key={`stale-${account.accountId}`} tone="warning">
            {account.name} (<Pii>{account.ownerName ?? 'Joint'}</Pii>) holdings are from{' '}
            {formatDay(account.asOf)}. Upload a new export.
          </Note>
        ))}
      {accounts
        .filter((account) => account.needsReview)
        .map((account) => (
          <Note key={`review-${account.accountId}`} tone="warning">
            {account.name}’s export doesn’t add up to its own totals (off by{' '}
            {formatInr(account.mismatchMinor)}). Check it against Console.
          </Note>
        ))}
      {days.length > 1 && (
        <Note tone="info" title="These holdings are from different days">
          <ul className="list-disc pl-4">
            {accounts.map((account) => (
              <li key={account.accountId}>
                {account.name} (<Pii>{account.ownerName ?? 'Joint'}</Pii>):{' '}
                {formatDay(account.asOf)}
              </li>
            ))}
          </ul>
        </Note>
      )}
    </>
  )
}

/** What the page says before any export is uploaded. */
function EmptyHoldings({ slug }: { slug: string }) {
  return (
    <Note tone="passive" title="No holdings yet">
      In Zerodha Console, open Portfolio, then Holdings, and choose Download (XLSX). Then upload the
      file to a broker account on the{' '}
      <Link
        to="/tenants/$slug/finance/statements"
        params={{ slug }}
        className="underline underline-offset-4"
      >
        Statements
      </Link>{' '}
      page. Add the account first on the{' '}
      <Link
        to="/tenants/$slug/finance/accounts"
        params={{ slug }}
        className="underline underline-offset-4"
      >
        Accounts
      </Link>{' '}
      page if it is not there.
    </Note>
  )
}

/** The view: totals, then stocks and mutual funds, each with its own totals. */
function HoldingsContent({ slug, view }: { slug: string; view: HoldingsView }) {
  const stocks = view.rows.filter((row) => row.assetClass === 'equity')
  const funds = view.rows.filter((row) => row.assetClass === 'mutual_fund')
  const unverified = view.accounts.some((account) => account.needsReview)
  if (view.rows.length === 0 && view.accounts.length === 0) return <EmptyHoldings slug={slug} />
  return (
    <>
      <Banners accounts={view.accounts} />
      <TotalsLine totals={view.totals.total} unverified={unverified} />
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>
            <h3>Stocks ({stocks.length})</h3>
          </CardTitle>
          <TotalsLine totals={view.totals.equity} unverified={unverified} />
        </CardHeader>
        <CardContent className="px-2 sm:px-(--card-spacing)">
          {stocks.length === 0 ? (
            <Note tone="passive">No stocks in this view.</Note>
          ) : (
            <HoldingsTable
              title="Stocks"
              rows={stocks}
              accounts={view.accounts}
              mutualFund={false}
            />
          )}
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>
            <h3>Mutual funds ({funds.length})</h3>
          </CardTitle>
          <TotalsLine totals={view.totals.mutual_funds} unverified={unverified} />
        </CardHeader>
        <CardContent className="px-2 sm:px-(--card-spacing)">
          {funds.length === 0 ? (
            <Note tone="passive">No mutual funds in this view.</Note>
          ) : (
            <HoldingsTable title="Mutual funds" rows={funds} accounts={view.accounts} mutualFund />
          )}
        </CardContent>
      </Card>
    </>
  )
}

/**
 * The household's holdings: merged across broker accounts, as of a snapshot
 * day and for everyone or one person, both kept in the URL.
 */
function HoldingsPage() {
  const { slug } = Route.useParams()
  useWorkspacePageTitle('Holdings', slug)
  const { asOf, memberId } = Route.useSearch()
  const navigate = useNavigate()
  const members = useFinanceMembers(slug)
  const holdings = useHoldings(slug, { asOf, memberId })

  const personChoices: Choice[] = [
    { value: EVERYONE, label: 'Everyone' },
    ...(members.data ?? []).map((member) => ({
      value: member.id,
      label: member.displayName,
      sensitive: true,
    })),
  ]
  const dates = holdings.data?.dates ?? []
  const dayChoices: Choice[] = dates.map((day) => ({ value: day, label: formatDay(day) }))
  // The snapshot actually served (a URL day between snapshots serves the one on or before it), not the URL's day.
  const picked = holdings.data?.asOf ?? ''

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 className="text-lg font-medium">
          Holdings
          {holdings.data?.asOf != null && <> · as of {formatDay(holdings.data.asOf)}</>}
        </h2>
        <div className="flex flex-wrap items-end gap-4">
          {dayChoices.length > 0 && (
            <div className="grid gap-1">
              <Label htmlFor="holdings-snapshot">Snapshot</Label>
              <ChoiceSelect
                id="holdings-snapshot"
                value={picked}
                choices={dayChoices}
                onValueChange={(next) =>
                  void navigate({
                    to: '.',
                    // The newest day is the latest view (no asOf), which is where staleness shows.
                    search: (previous) => ({
                      ...previous,
                      asOf: next === dates[0] ? undefined : next,
                    }),
                    replace: true,
                  })
                }
              />
            </div>
          )}
          <div className="grid gap-1">
            <Label htmlFor="holdings-person">Person</Label>
            <ChoiceSelect
              id="holdings-person"
              value={memberId ?? EVERYONE}
              choices={personChoices}
              onValueChange={(next) =>
                void navigate({
                  to: '.',
                  search: (previous) => ({
                    ...previous,
                    memberId: next === EVERYONE ? undefined : next,
                  }),
                  replace: true,
                })
              }
            />
          </div>
        </div>
      </div>
      <QueryState query={holdings} name="Holdings" skeleton={<CardRowsSkeleton rows={4} />}>
        {(view) => <HoldingsContent slug={slug} view={view} />}
      </QueryState>
    </div>
  )
}
