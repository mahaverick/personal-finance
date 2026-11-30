import { Link } from '@tanstack/react-router'
import { createColumnHelper } from '@tanstack/react-table'
import type { RefCallback } from 'react'
import { BusyButton } from '@/components/shared/busy-button'
import { DataTable } from '@/components/shared/data-table/data-table'
import type {
  DataTableFeatures,
  DataTableFilter,
} from '@/components/shared/data-table/data-table-model'
import type { ListQueryState } from '@/components/shared/data-table/use-list-query'
import { EmptyState } from '@/components/shared/empty-state'
import { Badge } from '@/components/ui/badge'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import {
  FINANCE_STATEMENT_STATUSES,
  RETRYABLE_STATEMENT_STATUSES,
  STATEMENT_STUCK_AFTER_MS,
  STATUS_LABELS,
  type FinanceStatementStatus,
} from '@/constants/finance'
import { useNow } from '@/hooks/use-now'
import { messageFrom } from '@/lib/api-error'
import { formatDate, formatDateTime } from '@/lib/format'
import { toast } from '@/lib/toast'
import { analyticsKey } from '@/observability/telemetry'
import { useRetryStatement } from '@/queries/finance-statements.queries'
import type { FinanceAccount, FinanceStatement } from '@/types/finance.types'

const column = createColumnHelper<DataTableFeatures, FinanceStatement>()

/** The list's fields; the cards are `StatementRow`, so these only name them. */
const columns = column.columns([
  column.accessor('createdAt', {
    header: 'Uploaded',
    meta: { sorts: ['created', '-created'], sortName: analyticsKey('uploaded'), sortWords: 'date' },
  }),
  column.accessor('status', { header: 'Status' }),
])

/** The chip's look: the label always says the state, so colour never carries it alone. */
const CHIP_VARIANT: Record<FinanceStatementStatus, 'secondary' | 'outline' | 'destructive'> = {
  queued: 'outline',
  parsing: 'outline',
  imported: 'secondary',
  needs_review: 'outline',
  password_needed: 'destructive',
  unsupported: 'destructive',
  account_mismatch: 'destructive',
  failed: 'destructive',
}

/** One status chip; a statement still being read shows a spinner beside the words. */
function StatusChip({ status }: { status: FinanceStatementStatus }) {
  return (
    <Badge variant={CHIP_VARIANT[status]}>
      {(status === 'queued' || status === 'parsing') && <Spinner aria-hidden="true" />}
      {STATUS_LABELS[status]}
    </Badge>
  )
}

/** The statement's period in words, or what the reader knows when it has none yet. */
function periodOf(statement: FinanceStatement): string {
  const start = statement.periodStart === null ? null : formatDate(statement.periodStart, 'medium')
  const end = statement.periodEnd === null ? null : formatDate(statement.periodEnd, 'medium')
  if (start !== null && end !== null) return `${start} to ${end}`
  return `Uploaded ${formatDateTime(statement.createdAt) ?? 'recently'}`
}

/**
 * One statement: its period and account, a status chip, the API's own words
 * for the state (`statusDetail`, which carries a review's check detail), and
 * what can be done about it. `password_needed` links to the account's
 * password form and offers Retry; `failed` and `unsupported` offer Retry; a
 * statement stuck in `parsing` for 15 minutes offers it too, as the API allows.
 */
function StatementRow({
  slug,
  statement,
  account,
  canWrite,
  target,
}: {
  slug: string
  statement: FinanceStatement
  account: FinanceAccount | undefined
  canWrite: boolean
  target: RefCallback<HTMLElement> | undefined
}) {
  const retry = useRetryStatement(slug)
  const now = useNow()
  const stuck =
    statement.status === 'parsing' &&
    now - new Date(statement.updatedAt).getTime() > STATEMENT_STUCK_AFTER_MS
  const canRetry = canWrite && (RETRYABLE_STATEMENT_STATUSES.includes(statement.status) || stuck)
  const period = periodOf(statement)

  return (
    <Item
      variant="outline"
      size="sm"
      role="listitem"
      aria-label={`${account?.name ?? 'Statement'}, ${period}`}
      ref={target}
      tabIndex={-1}
      className="items-start outline-none"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">
          <span className="flex flex-wrap items-center gap-2">
            <span>{period}</span>
            <StatusChip status={statement.status} />
            {statement.superseded && <Badge variant="outline">Superseded</Badge>}
          </span>
        </ItemTitle>
        {account && (
          <ItemDescription className="line-clamp-none">
            {account.name} ••••{account.numberMask}
          </ItemDescription>
        )}
        {statement.statusDetail !== null && (
          <ItemDescription className="line-clamp-none">{statement.statusDetail}</ItemDescription>
        )}
        {statement.status === 'password_needed' && canWrite && (
          <div>
            <Link
              to="/tenants/$slug/finance/accounts"
              params={{ slug }}
              search={{ passwordFor: statement.accountId }}
              className="text-sm underline underline-offset-4"
            >
              Add the statement password
            </Link>
          </div>
        )}
      </ItemContent>
      {canRetry && (
        <ItemActions>
          <BusyButton
            variant="outline"
            size="sm"
            busy={retry.isPending}
            busyLabel="Retrying…"
            onClick={() =>
              retry.mutate(statement.id, {
                onSuccess: () => toast.success('We are reading the statement again.'),
                onError: (error) => toast.error(messageFrom(error)),
              })
            }
          >
            Retry
          </BusyButton>
        </ItemActions>
      )}
    </Item>
  )
}

/** The account and status facets over the list's URL. */
function filtersFor(accounts: readonly FinanceAccount[]): DataTableFilter[] {
  return [
    {
      name: 'accountId',
      label: 'Account',
      single: true,
      options: accounts.map((account) => ({
        value: account.id,
        label: `${account.name} ••••${account.numberMask}`,
      })),
    },
    {
      name: 'status',
      label: 'Status',
      options: FINANCE_STATEMENT_STATUSES.map((status) => ({
        value: status,
        label: STATUS_LABELS[status],
      })),
    },
  ]
}

/** What the list says when it did not load: a claim about the request, not the household. */
const STATEMENTS_ERROR =
  'We couldn’t load your statements, so none are listed. Select Try again to load them.'

/** The household's statements as cards, newest upload first. */
export function StatementList({
  slug,
  query,
  accounts,
  canWrite,
}: {
  slug: string
  query: ListQueryState<FinanceStatement>
  accounts: readonly FinanceAccount[]
  canWrite: boolean
}) {
  return (
    <DataTable
      columns={columns}
      query={query}
      label="Statements"
      errorMessage={STATEMENTS_ERROR}
      layout="cards"
      getRowId={(statement) => statement.id}
      filters={filtersFor(accounts)}
      card={(statement, { target }) => (
        <StatementRow
          key={statement.id}
          slug={slug}
          statement={statement}
          account={accounts.find((account) => account.id === statement.accountId)}
          canWrite={canWrite}
          target={target}
        />
      )}
      empty={
        <EmptyState
          title="No statements yet."
          description={
            canWrite
              ? 'Upload a statement PDF above and it appears here.'
              : 'Statements uploaded by the household appear here.'
          }
        />
      }
    />
  )
}
