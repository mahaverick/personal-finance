import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { ExpectedItemSheet } from '@/components/features/finance/expected-item-form'
import { ExpectedItemList } from '@/components/features/finance/expected-item-list'
import { ForecastAccountCard } from '@/components/features/finance/forecast-account-card'
import { BusyButton } from '@/components/shared/busy-button'
import { Note } from '@/components/shared/note'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { QueryState } from '@/components/shared/query-state'
import { CardRowsSkeleton } from '@/components/shared/section-skeleton'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { pageTitle } from '@/constants/app'
import { useWorkspacePageTitle } from '@/hooks/use-workspace-page-title'
import { toast } from '@/lib/toast'
import { writeFailureMessage } from '@/lib/write-failure'
import { useFinanceAccounts } from '@/queries/finance-accounts.queries'
import {
  FORECAST_DAYS,
  useDetectExpectedItems,
  useExpectedItems,
  useForecast,
} from '@/queries/finance-forecast.queries'
import { useMyRole } from '@/queries/tenant.queries'
import { planningSearchSchema } from '@/schemas/finance.schemas'
import type { ExpectedItem, Forecast, UnlinkedCard } from '@/types/finance.types'

/** `/tenants/:slug/finance/planning`: the forecast of each savings account and the items it is built from. */
export const Route = createFileRoute('/_app/tenants/$slug/finance/planning')({
  validateSearch: planningSearchSchema,
  head: () => ({ meta: [{ title: pageTitle('Planning') }] }),
  staticData: { crumb: 'Planning' },
  component: PlanningPage,
  pendingComponent: DetailTabPending,
})

/** The calendar day in India now, `YYYY-MM-DD`. */
function thisDay(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
}

/** Why a card's bill is missing, in words. */
function unlinkedWords(card: UnlinkedCard): string {
  return card.reason === 'no_paying_account'
    ? `${card.name} (no paying account)`
    : `${card.name} (its paying account is not a savings account)`
}

/** Names joined for a sentence: "A", "A and B", "A, B and C". */
function joinWords(words: readonly string[]): string {
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/**
 * What the forecast leaves out: cards with no usable paying account, linked
 * cards with no statement to read a bill from, and accounts with no balance.
 */
function Gaps({ slug, forecast }: { slug: string; forecast: Forecast }) {
  const unlinked = forecast.unlinkedCards.filter((card) => card.reason !== 'no_bill_data')
  const billless = forecast.unlinkedCards.filter((card) => card.reason === 'no_bill_data')
  const billlessNames = joinWords(billless.map((card) => card.name))
  return (
    <>
      {unlinked.length > 0 && (
        <Note tone="warning">
          <span>
            Card bills are missing from the forecast for {joinWords(unlinked.map(unlinkedWords))}.
            Link them in{' '}
            <Link
              to="/tenants/$slug/finance/accounts"
              params={{ slug }}
              className="underline underline-offset-2"
            >
              Accounts
            </Link>
            .
          </span>
        </Note>
      )}
      {billless.length > 0 && (
        <Note tone="warning">
          <span>
            Card bills are missing from the forecast for {billlessNames}: {billlessNames}{' '}
            {billless.length === 1 ? 'has' : 'have'} no statement with a due date and a total due
            yet. Upload one in{' '}
            <Link
              to="/tenants/$slug/finance/statements"
              params={{ slug }}
              className="underline underline-offset-2"
            >
              Statements
            </Link>
            .
          </span>
        </Note>
      )}
      {forecast.stale.length > 0 && (
        <Note tone="warning">
          <span>
            {joinWords(forecast.stale.map((account) => account.name))}{' '}
            {forecast.stale.length === 1 ? 'has' : 'have'} no statement yet, so there is no forecast
            for {forecast.stale.length === 1 ? 'it' : 'them'}. Upload one in{' '}
            <Link
              to="/tenants/$slug/finance/statements"
              params={{ slug }}
              className="underline underline-offset-2"
            >
              Statements
            </Link>
            .
          </span>
        </Note>
      )}
    </>
  )
}

/** The accounts' forecasts and what they leave out. */
function ForecastSection({
  slug,
  forecast,
  includeEveryday,
}: {
  slug: string
  forecast: Forecast
  includeEveryday: boolean
}) {
  return (
    <div className="grid min-w-0 gap-4">
      {forecast.incomeStatus === 'none_confirmed' && (
        <Note tone="info">
          Your income isn’t in this forecast yet — confirm or add your salary. Shortfall alerts
          start once it is.
        </Note>
      )}
      {forecast.incomeStatus === 'suggestions_pending' && (
        <Note tone="info">
          Some suggested income isn’t in this forecast yet — review the suggestions below.
        </Note>
      )}
      <Gaps slug={slug} forecast={forecast} />
      {forecast.accounts.length === 0 && forecast.stale.length === 0 && (
        <Note tone="passive">
          No savings account has a statement yet, so there is nothing to forecast. Upload one in
          Statements.
        </Note>
      )}
      {forecast.accounts.map((account) => (
        <ForecastAccountCard
          key={account.accountId}
          account={account}
          today={forecast.today}
          includeEveryday={includeEveryday}
        />
      ))}
    </div>
  )
}

/** The expected items with their Find recurring and Add buttons. */
function ItemsSection({
  slug,
  canWrite,
  today,
  startOnByAccount,
}: {
  slug: string
  canWrite: boolean
  today: string
  startOnByAccount: Readonly<Record<string, string>>
}) {
  const items = useExpectedItems(slug)
  const accounts = useFinanceAccounts(slug)
  const detect = useDetectExpectedItems(slug)
  const [editing, setEditing] = useState<ExpectedItem | 'new' | null>(null)

  /** Looks for recurring payments and says how many it found. */
  function findRecurring() {
    detect.mutate(undefined, {
      onSuccess: ({ suggested }) =>
        toast.success(
          suggested === 0
            ? 'No new suggestions found.'
            : `Found ${suggested} new ${suggested === 1 ? 'suggestion' : 'suggestions'}. Confirm the ones that are right.`
        ),
      onError: (error) => toast.error(writeFailureMessage(error)),
    })
  }

  return (
    <section className="grid min-w-0 gap-3" aria-labelledby="expected-items-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="expected-items-heading" className="text-lg font-medium">
          Expected items
        </h2>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <BusyButton
              variant="outline"
              size="sm"
              busy={detect.isPending}
              busyLabel="Looking…"
              onClick={findRecurring}
            >
              Find recurring
            </BusyButton>
            <Button size="sm" onClick={() => setEditing('new')}>
              Add expected item
            </Button>
          </div>
        )}
      </div>
      <QueryState
        query={items}
        name="Expected items"
        skeleton={<CardRowsSkeleton rows={2} />}
        isEmpty={(data) => data.items.length === 0}
        empty={
          <Note tone="passive">
            No expected items yet.
            {canWrite ? ' Find recurring payments in your statements, or add one.' : ''}
          </Note>
        }
      >
        {(view) => (
          <ExpectedItemList
            slug={slug}
            items={view.items}
            canWrite={canWrite}
            onEdit={setEditing}
          />
        )}
      </QueryState>
      <ExpectedItemSheet
        slug={slug}
        item={editing}
        accounts={accounts.data ?? []}
        today={today}
        startOnByAccount={startOnByAccount}
        onClose={() => setEditing(null)}
      />
    </section>
  )
}

/**
 * The forecast of each savings account for the next 90 days, started from the
 * last statement (said so, with the stretch up to today marked as estimated),
 * everyday spending included unless the reader turns it off (`everyday=0` in
 * the URL), and the expected items it is built from: suggestions wait for a
 * Confirm. Viewers read; editors add, confirm and change.
 */
function PlanningPage() {
  const { slug } = Route.useParams()
  useWorkspacePageTitle('Planning', slug)
  const { everyday } = Route.useSearch()
  const navigate = useNavigate()
  const { role } = useMyRole(slug)
  const canWrite = role !== undefined && role !== 'viewer'
  const forecast = useForecast(slug)
  const includeEveryday = everyday !== 0

  /** Turns everyday spending in or out of the chart; in is the URL without the key. */
  function setEveryday(next: boolean) {
    void navigate({
      to: '.',
      search: (previous) => ({ ...previous, everyday: next ? undefined : 0 }),
      replace: true,
    })
  }

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
      {!canWrite && role !== undefined && (
        <Note tone="passive">Viewers can look at the forecast but not change it.</Note>
      )}
      <section className="grid min-w-0 gap-3" aria-labelledby="planning-heading">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="planning-heading" className="text-lg font-medium">
            Planning · next {FORECAST_DAYS} days
          </h2>
          <div className="flex items-center gap-2">
            <span id="everyday-label" className="text-sm font-medium">
              Everyday spending
            </span>
            <Switch
              aria-labelledby="everyday-label"
              checked={includeEveryday}
              onCheckedChange={setEveryday}
            />
          </div>
        </div>
        <QueryState query={forecast} name="The forecast" skeleton={<CardRowsSkeleton rows={3} />}>
          {(data) => (
            <ForecastSection slug={slug} forecast={data} includeEveryday={includeEveryday} />
          )}
        </QueryState>
      </section>
      <ItemsSection
        slug={slug}
        canWrite={canWrite}
        today={forecast.data?.today ?? thisDay()}
        startOnByAccount={Object.fromEntries(
          (forecast.data?.accounts ?? []).map((account) => [account.accountId, account.startOn])
        )}
      />
    </div>
  )
}
