import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { TransactionEditSheet } from '@/components/features/finance/transaction-edit-sheet'
import { TransactionTable } from '@/components/features/finance/transaction-table'
import { useListQuery } from '@/components/shared/data-table/use-list-query'
import { useListSearch } from '@/components/shared/data-table/use-list-search'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { pageTitle } from '@/constants/app'
import { useWorkspacePageTitle } from '@/hooks/use-workspace-page-title'
import { useFinanceAccounts, useFinanceMembers } from '@/queries/finance-accounts.queries'
import { transactionsList } from '@/queries/finance-transactions-list.queries'
import {
  transactionsListOptions,
  useFinanceCategories,
} from '@/queries/finance-transactions.queries'
import { useMyRole } from '@/queries/tenant.queries'
import type { FinanceTransaction } from '@/types/finance.types'

/** The household's transactions: filter by period, account, person and category, and edit a line. */
export const Route = createFileRoute('/_app/tenants/$slug/finance/transactions')({
  validateSearch: transactionsList.schema,
  head: () => ({ meta: [{ title: pageTitle('Transactions') }] }),
  staticData: { crumb: 'Transactions' },
  component: TransactionsPage,
  pendingComponent: DetailTabPending,
})

/**
 * The list, with an edit sheet for the line being changed. A viewer sees the
 * list but no edit controls; the API refuses their writes anyway.
 */
function TransactionsPage() {
  const { slug } = Route.useParams()
  useWorkspacePageTitle('Transactions', slug)
  const { role } = useMyRole(slug)
  const canWrite = role !== undefined && role !== 'viewer'
  const accounts = useFinanceAccounts(slug)
  const members = useFinanceMembers(slug)
  const categories = useFinanceCategories(slug)
  const list = useListSearch(transactionsList)
  const transactions = useListQuery(list, (request) => transactionsListOptions(slug, request))
  const [editing, setEditing] = useState<FinanceTransaction | null>(null)

  return (
    <div className="grid gap-4">
      <h2 className="text-lg font-medium">Transactions</h2>
      <TransactionTable
        query={transactions}
        accounts={accounts.data ?? []}
        members={members.data ?? []}
        categories={categories.data ?? []}
        canWrite={canWrite}
        onEdit={setEditing}
      />
      <TransactionEditSheet
        slug={slug}
        transaction={editing}
        categories={categories.data ?? []}
        members={members.data ?? []}
        onClose={() => setEditing(null)}
      />
    </div>
  )
}
