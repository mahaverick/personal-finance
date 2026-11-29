import { createColumnHelper } from '@tanstack/react-table'
import type { RefCallback } from 'react'
import { PeriodPicker } from '@/components/features/finance/period-picker'
import { DataTable } from '@/components/shared/data-table/data-table'
import type {
  DataTableFeatures,
  DataTableFilter,
} from '@/components/shared/data-table/data-table-model'
import type { ListQueryState } from '@/components/shared/data-table/use-list-query'
import { EmptyState } from '@/components/shared/empty-state'
import { Pii } from '@/components/shared/pii'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { FLAG_LABELS, MUTED_TRANSACTION_FLAGS } from '@/constants/finance'
import { formatInr } from '@/lib/finance-format'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { analyticsKey } from '@/observability/telemetry'
import type {
  FinanceAccount,
  FinanceCategory,
  FinanceMember,
  FinanceTransaction,
} from '@/types/finance.types'

const column = createColumnHelper<DataTableFeatures, FinanceTransaction>()

/** The list's fields; the cards are `TransactionRow`, so these only name them. */
const columns = column.columns([
  column.accessor('postedOn', {
    header: 'Date',
    meta: { sorts: ['-posted', 'posted'], sortName: analyticsKey('posted'), sortWords: 'date' },
  }),
  column.accessor('amountMinor', { header: 'Amount' }),
])

/** Whether a line moves money between the household's own accounts: shown muted, counted in no total. */
function isMutedTransaction(transaction: FinanceTransaction): boolean {
  return transaction.flags.some((flag) => MUTED_TRANSACTION_FLAGS.includes(flag))
}

/** The amount with its direction: money out is negative, money in has a plus. */
function signedAmount(transaction: FinanceTransaction): string {
  return transaction.direction === 'debit'
    ? formatInr(-transaction.amountMinor)
    : `+${formatInr(transaction.amountMinor)}`
}

/**
 * One line: merchant, what the statement printed, when, where and whose, its
 * category, flags as words, and the signed amount. A transfer or card bill
 * payment is muted and tagged, since it is counted nowhere. Merchant, text,
 * person and note can name people, so each is masked.
 */
function TransactionRow({
  transaction,
  accounts,
  members,
  categories,
  canWrite,
  onEdit,
  target,
}: {
  transaction: FinanceTransaction
  accounts: readonly FinanceAccount[]
  members: readonly FinanceMember[]
  categories: readonly FinanceCategory[]
  canWrite: boolean
  onEdit: (transaction: FinanceTransaction) => void
  target: RefCallback<HTMLElement> | undefined
}) {
  const muted = isMutedTransaction(transaction)
  const account = accounts.find((candidate) => candidate.id === transaction.accountId)
  const member = members.find((candidate) => candidate.id === transaction.memberId)
  const category = categories.find((candidate) => candidate.id === transaction.categoryId)
  const posted = formatDate(transaction.postedOn, 'medium') ?? transaction.postedOn
  const where: string[] = [posted]
  if (account) where.push(`${account.name} ••••${account.numberMask}`)

  return (
    <Item
      variant="outline"
      size="sm"
      role="listitem"
      aria-label={`${transaction.merchant}, ${posted}`}
      data-muted={muted ? 'true' : undefined}
      ref={target}
      tabIndex={-1}
      className={cn('items-start outline-none', muted && 'text-muted-foreground')}
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">
          <span className="flex flex-wrap items-center gap-2">
            <Pii>{transaction.merchant}</Pii>
            {transaction.flags.map((flag) => (
              <Badge key={flag} variant="outline">
                {FLAG_LABELS[flag]}
              </Badge>
            ))}
          </span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          <Pii>{transaction.description}</Pii>
        </ItemDescription>
        <ItemDescription className="line-clamp-none">
          <span className="flex flex-wrap items-center gap-x-2">
            <span>{where.join(' · ')}</span>
            <span>{member === undefined ? 'Joint' : <Pii>{member.displayName}</Pii>}</span>
            <span>{category?.name ?? 'Uncategorised'}</span>
          </span>
        </ItemDescription>
        {transaction.note !== null && (
          <ItemDescription className="line-clamp-none">
            Note: <Pii>{transaction.note}</Pii>
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions className="flex-col items-end gap-1">
        <span
          className={cn(
            'text-sm font-medium tabular-nums',
            !muted && transaction.direction === 'credit' && 'text-success'
          )}
        >
          {signedAmount(transaction)}
        </span>
        {canWrite && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Edit ${transaction.merchant}`}
            onClick={() => onEdit(transaction)}
          >
            Edit
          </Button>
        )}
      </ItemActions>
    </Item>
  )
}

/** The account, person and category facets, and "only uncategorised", over the list's URL. */
function filtersFor(
  accounts: readonly FinanceAccount[],
  members: readonly FinanceMember[],
  categories: readonly FinanceCategory[]
): DataTableFilter[] {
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
      name: 'memberId',
      label: 'Person',
      single: true,
      isPersonal: true,
      options: members.map((member) => ({ value: member.id, label: member.displayName })),
    },
    {
      name: 'categoryId',
      label: 'Category',
      single: true,
      options: categories.map((category) => ({ value: category.id, label: category.name })),
    },
    {
      name: 'uncategorised',
      label: 'Uncategorised',
      single: true,
      options: [{ value: 'true', label: 'Only uncategorised' }],
    },
  ]
}

/** What the list says when it did not load: a claim about the request, not the household. */
const TRANSACTIONS_ERROR =
  'We couldn’t load your transactions, so none are listed. Select Try again to load them.'

/**
 * The household's transactions, newest first, with a period picker, a search
 * over descriptions, and account, person, category and Uncategorised filters.
 */
export function TransactionTable({
  query,
  accounts,
  members,
  categories,
  canWrite,
  onEdit,
}: {
  query: ListQueryState<FinanceTransaction>
  accounts: readonly FinanceAccount[]
  members: readonly FinanceMember[]
  categories: readonly FinanceCategory[]
  canWrite: boolean
  onEdit: (transaction: FinanceTransaction) => void
}) {
  const { list } = query
  const [from] = list.values.filters.from ?? []
  const [to] = list.values.filters.to ?? []
  return (
    <DataTable
      columns={columns}
      query={query}
      label="Transactions"
      errorMessage={TRANSACTIONS_ERROR}
      layout="cards"
      getRowId={(transaction) => transaction.id}
      search={{ label: 'Search transactions', placeholder: 'Search descriptions' }}
      filters={filtersFor(accounts, members, categories)}
      toolbar={
        <PeriodPicker
          allowAll
          from={from}
          to={to}
          onChange={(range) =>
            list.setFilters({
              from: range === null ? [] : [range.from],
              to: range === null ? [] : [range.to],
            })
          }
        />
      }
      card={(transaction, { target }) => (
        <TransactionRow
          key={transaction.id}
          transaction={transaction}
          accounts={accounts}
          members={members}
          categories={categories}
          canWrite={canWrite}
          onEdit={onEdit}
          target={target}
        />
      )}
      empty={
        <EmptyState
          title="No transactions yet."
          description="Upload a statement and its lines appear here."
        />
      }
    />
  )
}
