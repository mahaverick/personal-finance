import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { BudgetSheet } from '@/components/features/finance/budget-form'
import { BudgetList } from '@/components/features/finance/budget-list'
import { ChoiceSelect } from '@/components/features/finance/choice-select'
import { SpendTargetSheet } from '@/components/features/finance/spend-target-form'
import { SpendTargetList } from '@/components/features/finance/spend-target-list'
import { Note } from '@/components/shared/note'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { QueryState } from '@/components/shared/query-state'
import { CardRowsSkeleton } from '@/components/shared/section-skeleton'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { pageTitle } from '@/constants/app'
import { useWorkspacePageTitle } from '@/hooks/use-workspace-page-title'
import { adjacentMonth, coverageSentences, monthChoices } from '@/lib/finance-budgets'
import { monthLabel } from '@/lib/finance-format'
import { formatDay } from '@/lib/finance-holdings'
import { useFinanceAccounts, useFinanceMembers } from '@/queries/finance-accounts.queries'
import { useBudgets, useSpendTargets } from '@/queries/finance-budgets.queries'
import { useFinanceCategories } from '@/queries/finance-transactions.queries'
import { useMyRole } from '@/queries/tenant.queries'
import { budgetsSearchSchema } from '@/schemas/finance.schemas'
import type { Budget, BudgetsOverview, SpendTarget } from '@/types/finance.types'

/** `/tenants/:slug/finance/budgets`: monthly category budgets and spend targets. */
export const Route = createFileRoute('/_app/tenants/$slug/finance/budgets')({
  validateSearch: budgetsSearchSchema,
  head: () => ({ meta: [{ title: pageTitle('Budgets') }] }),
  staticData: { crumb: 'Budgets' },
  component: BudgetsPage,
  pendingComponent: DetailTabPending,
})

/** The calendar month in India now, `YYYY-MM`. */
function thisMonth(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
    .format(new Date())
    .slice(0, 7)
}

/** Which accounts the figures reach, which stop inside the month, and which have nothing for it. */
function Coverage({ overview }: { overview: BudgetsOverview }) {
  const sentences = coverageSentences(overview)
  return (
    <>
      {overview.dataThrough.length > 0 && (
        <p className="min-w-0 text-sm wrap-break-word text-muted-foreground">
          Data through{' '}
          {overview.dataThrough
            .map(
              (account) =>
                `${account.name} ${account.periodEnd === null ? 'no statement' : formatDay(account.periodEnd)}`
            )
            .join(', ')}
        </p>
      )}
      {sentences.length > 0 && (
        <Note tone="warning">
          {sentences.map((sentence) => (
            <span key={sentence} className="block">
              {sentence}
            </span>
          ))}
        </Note>
      )}
    </>
  )
}

/** The month's budgets with their add button. */
function BudgetsSection({
  slug,
  overview,
  canWrite,
}: {
  slug: string
  overview: BudgetsOverview
  canWrite: boolean
}) {
  const categories = useFinanceCategories(slug)
  const members = useFinanceMembers(slug)
  const [editing, setEditing] = useState<Budget | 'new' | null>(null)
  return (
    <section className="grid min-w-0 gap-3" aria-labelledby="budgets-heading">
      <h2 id="budgets-heading" className="text-lg font-medium">
        Budgets · {monthLabel(overview.month)}
      </h2>
      <Coverage overview={overview} />
      {overview.budgets.length === 0 ? (
        <Note tone="passive">
          No budgets yet.{canWrite ? ' Add one to see how a month is going.' : ''}
        </Note>
      ) : (
        <BudgetList
          budgets={overview.budgets}
          isIncomplete={
            overview.partialAccountIds.length > 0 || overview.uncoveredAccountIds.length > 0
          }
          canWrite={canWrite}
          onEdit={setEditing}
        />
      )}
      {canWrite && (
        <div>
          <Button variant="outline" size="sm" onClick={() => setEditing('new')}>
            Add budget
          </Button>
        </div>
      )}
      <BudgetSheet
        slug={slug}
        month={overview.month}
        target={editing}
        categories={categories.data ?? []}
        members={members.data ?? []}
        onClose={() => setEditing(null)}
      />
    </section>
  )
}

/** The spend targets with their add button. */
function TargetsSection({ slug, canWrite }: { slug: string; canWrite: boolean }) {
  const targets = useSpendTargets(slug)
  const accounts = useFinanceAccounts(slug)
  const categories = useFinanceCategories(slug)
  const [editing, setEditing] = useState<SpendTarget | 'new' | null>(null)
  return (
    <section className="grid min-w-0 gap-3" aria-labelledby="targets-heading">
      <h2 id="targets-heading" className="text-lg font-medium">
        Spend targets
      </h2>
      <QueryState
        query={targets}
        name="Spend targets"
        skeleton={<CardRowsSkeleton rows={2} />}
        isEmpty={(data) => data.targets.length === 0}
        empty={
          <Note tone="passive">
            No spend targets yet.
            {canWrite ? ' Add one to track a card’s spending commitment.' : ''}
          </Note>
        }
      >
        {(view) => (
          <SpendTargetList targets={view.targets} canWrite={canWrite} onEdit={setEditing} />
        )}
      </QueryState>
      {canWrite && (
        <div>
          <Button variant="outline" size="sm" onClick={() => setEditing('new')}>
            Add spend target
          </Button>
        </div>
      )}
      <SpendTargetSheet
        slug={slug}
        target={editing}
        accounts={accounts.data ?? []}
        categories={categories.data ?? []}
        onClose={() => setEditing(null)}
      />
    </section>
  )
}

/**
 * Budgets for a month, stepped with ‹ › or picked, and the household's spend
 * targets. The month is kept in the URL; without one the API serves the
 * current month. Viewers read; editors add and change.
 */
function BudgetsPage() {
  const { slug } = Route.useParams()
  useWorkspacePageTitle('Budgets', slug)
  const { month } = Route.useSearch()
  const navigate = useNavigate()
  const { role } = useMyRole(slug)
  const canWrite = role !== undefined && role !== 'viewer'
  const budgets = useBudgets(slug, month)
  const newest = thisMonth()
  const shown = budgets.data?.month ?? month ?? newest

  /** Shows `next`; the current month is the URL without one. */
  function goTo(next: string) {
    void navigate({
      to: '.',
      search: (previous) => ({ ...previous, month: next === newest ? undefined : next }),
      replace: true,
    })
  }

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
      {!canWrite && role !== undefined && (
        <Note tone="passive">Viewers can look at budgets but not change them.</Note>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous month"
          onClick={() => goTo(adjacentMonth(shown, -1))}
        >
          ‹
        </Button>
        <div className="grid gap-1">
          <Label htmlFor="budgets-month">Month</Label>
          <ChoiceSelect
            id="budgets-month"
            value={shown}
            choices={monthChoices(newest, shown)}
            onValueChange={goTo}
          />
        </div>
        <Button
          variant="outline"
          size="icon"
          aria-label="Next month"
          disabled={shown >= newest}
          onClick={() => goTo(adjacentMonth(shown, 1))}
        >
          ›
        </Button>
      </div>
      <QueryState query={budgets} name="Budgets" skeleton={<CardRowsSkeleton rows={3} />}>
        {(overview) => <BudgetsSection slug={slug} overview={overview} canWrite={canWrite} />}
      </QueryState>
      <TargetsSection slug={slug} canWrite={canWrite} />
    </div>
  )
}
