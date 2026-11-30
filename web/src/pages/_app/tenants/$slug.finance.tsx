import { createFileRoute, Link, Outlet } from '@tanstack/react-router'
import { DetailTabPending } from '@/components/shared/pending-templates'
import { pageTitle } from '@/constants/app'
import { cn } from '@/lib/utils'

/**
 * The household finance section: a second row of links under the household's
 * tabs, over the pages' `<Outlet />`. A layout route of real child routes, so
 * each page is linkable and survives a reload. It has no heading of its own:
 * the household's name, in the tenant layout, is the page's one `h1`.
 */
export const Route = createFileRoute('/_app/tenants/$slug/finance')({
  head: () => ({ meta: [{ title: pageTitle('Finance') }] }),
  staticData: { crumb: 'Finance' },
  component: FinanceLayout,
  pendingComponent: DetailTabPending,
})

/** One finance page's link. */
interface FinanceTab {
  to:
    | '/tenants/$slug/finance'
    | '/tenants/$slug/finance/transactions'
    | '/tenants/$slug/finance/budgets'
    | '/tenants/$slug/finance/planning'
    | '/tenants/$slug/finance/holdings'
    | '/tenants/$slug/finance/statements'
    | '/tenants/$slug/finance/accounts'
  label: string
  /** Only the page itself is current, not the pages under the same path. */
  exact?: boolean
}

const TABS: readonly FinanceTab[] = [
  { to: '/tenants/$slug/finance', label: 'Overview', exact: true },
  { to: '/tenants/$slug/finance/transactions', label: 'Transactions' },
  { to: '/tenants/$slug/finance/budgets', label: 'Budgets' },
  { to: '/tenants/$slug/finance/planning', label: 'Planning' },
  { to: '/tenants/$slug/finance/holdings', label: 'Holdings' },
  { to: '/tenants/$slug/finance/statements', label: 'Statements' },
  { to: '/tenants/$slug/finance/accounts', label: 'Accounts' },
]

/** The finance links and the page under them. */
function FinanceLayout() {
  const { slug } = Route.useParams()
  return (
    <div className="grid gap-4">
      <nav aria-label="Household finance sections">
        <ul className="flex flex-wrap gap-2">
          {TABS.map((tab) => (
            <li key={tab.to}>
              <Link
                to={tab.to}
                params={{ slug }}
                activeOptions={{ exact: tab.exact === true }}
                className="inline-block rounded-md border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
                activeProps={{
                  className: cn('border-primary font-medium text-foreground'),
                  'aria-current': 'page',
                }}
              >
                {tab.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet />
    </div>
  )
}
