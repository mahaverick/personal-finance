import '@/lib/zod-jitless'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'
import { CreateAccountForm, EditAccountForm } from '@/components/features/finance/account-form'
import { AccountPasswordForm } from '@/components/features/finance/account-password-form'
import { AiDisclosureCard } from '@/components/features/finance/ai-disclosure-card'
import { AlertSettingsCard } from '@/components/features/finance/alert-settings-card'
import {
  MemberNamesForm,
  MemberNamesReadOnly,
} from '@/components/features/finance/member-names-form'
import { EmptyState } from '@/components/shared/empty-state'
import { Note } from '@/components/shared/note'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { Pii } from '@/components/shared/pii'
import { QueryState } from '@/components/shared/query-state'
import { CardRowsSkeleton } from '@/components/shared/section-skeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@/components/ui/item'
import { pageTitle } from '@/constants/app'
import { INSTITUTION_LABELS, KIND_LABELS } from '@/constants/finance'
import { useWorkspacePageTitle } from '@/hooks/use-workspace-page-title'
import { useFinanceAccounts, useFinanceMembers } from '@/queries/finance-accounts.queries'
import { useMyRole } from '@/queries/tenant.queries'
import type { FinanceAccount, FinanceMember } from '@/types/finance.types'

/**
 * `passwordFor` opens that account's statement password form: a statement
 * that needs its password links here. Anything that is not an account id is
 * no link.
 */
const accountsSearch = z.object({ passwordFor: z.uuid().optional().catch(undefined) })

/** The household's accounts, the people on them, and the names their statements print. */
export const Route = createFileRoute('/_app/tenants/$slug/finance/accounts')({
  validateSearch: accountsSearch,
  head: () => ({ meta: [{ title: pageTitle('Accounts') }] }),
  staticData: { crumb: 'Accounts' },
  component: AccountsPage,
  pendingComponent: DetailTabPending,
})

/** Which of an account's two forms is open. */
type Panel = 'edit' | 'password' | null

/**
 * One account, read-only facts first. The password is only ever described
 * ("Password saved"): the API never returns it. Edit and the password form
 * open under the row, for anyone who may write.
 */
function AccountRow({
  slug,
  account,
  accounts,
  members,
  canWrite,
  openPassword,
}: {
  slug: string
  account: FinanceAccount
  accounts: readonly FinanceAccount[]
  members: readonly FinanceMember[]
  canWrite: boolean
  /** Whether a link asked for this account's password form. */
  openPassword: boolean
}) {
  const [panel, setPanel] = useState<Panel>(openPassword ? 'password' : null)
  const owner =
    account.ownerMemberId === null
      ? null
      : (members.find((member) => member.id === account.ownerMemberId)?.displayName ??
        'Unknown person')
  const paysFrom = accounts.find((other) => other.id === account.paysFromAccountId)
  /** Opens `next`, or closes it when it is already open. */
  const toggle = (next: Exclude<Panel, null>) =>
    setPanel((current) => (current === next ? null : next))

  return (
    <Item
      variant="outline"
      size="sm"
      role="listitem"
      aria-label={account.name}
      className="items-start"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none">
          <span className="flex flex-wrap items-center gap-2">
            <span>{account.name}</span>
            {account.hasPassword && <Badge variant="secondary">Password saved</Badge>}
          </span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          <span>
            {INSTITUTION_LABELS[account.institution]} · {KIND_LABELS[account.kind]}
          </span>{' '}
          <span>••••{account.numberMask}</span>
        </ItemDescription>
        <ItemDescription className="line-clamp-none">
          {owner === null ? 'Joint' : <Pii>{owner}</Pii>}
        </ItemDescription>
        {paysFrom && (
          <ItemDescription className="line-clamp-none">
            Pays bills from {paysFrom.name} ••••{paysFrom.numberMask}
          </ItemDescription>
        )}
        {!account.statementRemindersEnabled &&
          (account.kind === 'savings' || account.kind === 'credit_card') && (
            <ItemDescription className="line-clamp-none">Statement reminders off</ItemDescription>
          )}
      </ItemContent>
      {canWrite && (
        <ItemActions>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={panel === 'edit'}
            onClick={() => toggle('edit')}
          >
            Edit
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={panel === 'password'}
            onClick={() => toggle('password')}
          >
            Statement password
          </Button>
        </ItemActions>
      )}
      {canWrite && panel === 'edit' && (
        <div className="basis-full border-t pt-3">
          <EditAccountForm
            slug={slug}
            account={account}
            members={members}
            accounts={accounts}
            onDone={() => setPanel(null)}
          />
        </div>
      )}
      {canWrite && panel === 'password' && (
        <div className="basis-full border-t pt-3">
          <AccountPasswordForm slug={slug} account={account} />
        </div>
      )}
    </Item>
  )
}

/** The accounts, the form to add one, and the people's names. A viewer reads; everyone else writes. */
function AccountsPage() {
  const { slug } = Route.useParams()
  const { passwordFor } = Route.useSearch()
  useWorkspacePageTitle('Accounts', slug)
  const { role } = useMyRole(slug)
  const canWrite = role !== undefined && role !== 'viewer'
  const accounts = useFinanceAccounts(slug)
  const members = useFinanceMembers(slug)
  const [adding, setAdding] = useState(false)

  return (
    <div className="grid gap-6">
      {!canWrite && role !== undefined && (
        <Note tone="passive">Viewers can look at accounts but not change them.</Note>
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Accounts</h2>
          </CardTitle>
          <CardDescription>
            The household’s bank accounts and cards. Save a statement password so locked PDFs open
            on their own.
          </CardDescription>
          {canWrite && !adding && (
            <div>
              <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                Add an account
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="grid gap-4">
          {canWrite && adding && (
            <div className="rounded-md border p-4">
              <CreateAccountForm
                slug={slug}
                members={members.data ?? []}
                accounts={accounts.data ?? []}
                onDone={() => setAdding(false)}
              />
            </div>
          )}
          <QueryState
            query={accounts}
            name="Accounts"
            skeleton={<CardRowsSkeleton rows={3} />}
            isEmpty={(data) => data.length === 0}
            empty={
              <EmptyState
                size="compact"
                title="No accounts yet."
                description={
                  canWrite ? 'Add the first one to start uploading statements.' : undefined
                }
              />
            }
          >
            {(data) => (
              <ItemGroup aria-label="Accounts" className="gap-3">
                {data.map((account) => (
                  <AccountRow
                    key={account.id}
                    slug={slug}
                    account={account}
                    accounts={data}
                    members={members.data ?? []}
                    canWrite={canWrite}
                    openPassword={account.id === passwordFor}
                  />
                ))}
              </ItemGroup>
            )}
          </QueryState>
        </CardContent>
      </Card>
      <AlertSettingsCard slug={slug} canWrite={canWrite} />
      <AiDisclosureCard slug={slug} />
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Names on statements</h2>
          </CardTitle>
          <CardDescription>
            How each person’s name is printed on their statements, so an import knows whose a
            transaction is.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <QueryState query={members} name="People" skeleton={<CardRowsSkeleton rows={2} />}>
            {(data) =>
              data.map((member) =>
                canWrite ? (
                  <fieldset key={member.id} className="grid gap-3 rounded-md border p-4">
                    <legend className="px-1 text-sm font-medium">
                      <Pii>{member.displayName}</Pii>
                    </legend>
                    <MemberNamesForm slug={slug} member={member} />
                  </fieldset>
                ) : (
                  <MemberNamesReadOnly key={member.id} member={member} />
                )
              )
            }
          </QueryState>
        </CardContent>
      </Card>
    </div>
  )
}
