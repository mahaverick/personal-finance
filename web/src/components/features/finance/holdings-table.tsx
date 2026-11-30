import {
  IconChevronDown,
  IconChevronRight,
  IconSortAscending,
  IconSortDescending,
} from '@tabler/icons-react'
import { useState, type ReactNode } from 'react'
import { Pii } from '@/components/shared/pii'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatInr } from '@/lib/finance-format'
import {
  DEFAULT_HOLDINGS_SORT,
  formatGain,
  formatPercent,
  gainTone,
  nextSort,
  sortHoldings,
  visibleColumns,
  type HoldingsSort,
  type HoldingsSortKey,
} from '@/lib/finance-holdings'
import { cn } from '@/lib/utils'
import type { Holding, HoldingsAccount } from '@/types/finance.types'

/** A column that only a wider screen has room for. */
const WIDE = 'hidden sm:table-cell'

/** One column header: a button that sorts by the column, with `aria-sort` on the cell. */
function SortHead({
  label,
  sortKey,
  sort,
  onSort,
  className,
  numeric = true,
}: {
  label: string
  sortKey: HoldingsSortKey
  sort: HoldingsSort
  onSort: (key: HoldingsSortKey) => void
  className?: string
  numeric?: boolean
}) {
  const active = sort.key === sortKey
  return (
    <TableHead
      aria-sort={!active ? 'none' : sort.direction === 'asc' ? 'ascending' : 'descending'}
      className={cn('px-1 whitespace-normal', numeric && 'text-right', className)}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-1 rounded-sm font-medium hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        {label}
        {active &&
          (sort.direction === 'asc' ? (
            <IconSortAscending aria-hidden="true" className="size-3.5" />
          ) : (
            <IconSortDescending aria-hidden="true" className="size-3.5" />
          ))}
      </button>
    </TableHead>
  )
}

/** A right-aligned number cell. */
function Num({ children, className }: { children: ReactNode; className?: string }) {
  return <TableCell className={cn('px-1 text-right tabular-nums', className)}>{children}</TableCell>
}

/** The fields the narrow layout hides, listed under an opened row. */
function DetailList({ row, mutualFund }: { row: Holding; mutualFund: boolean }) {
  const items: [string, string][] = [
    [mutualFund ? 'Type' : 'Sector', (mutualFund ? row.instrumentType : row.sector) ?? '—'],
    [mutualFund ? 'Units' : 'Quantity', row.quantity],
    [mutualFund ? 'Avg NAV' : 'Avg price', formatInr(row.averagePriceMinor)],
    [mutualFund ? 'Last NAV' : 'Last close', formatInr(row.lastPriceMinor)],
    ['Invested', formatInr(row.investedMinor)],
    ['Gain %', formatPercent(row.pnlPct)],
    ['Share', `${row.sharePct.toFixed(2)}%`],
  ]
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:hidden">
      {items.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="min-w-0 text-muted-foreground">{term}</dt>
          <dd className="min-w-0 text-right tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Each person's part of a merged row. */
function PartsList({ row, accounts }: { row: Holding; accounts: readonly HoldingsAccount[] }) {
  return (
    <ul aria-label={`Parts of ${row.symbol}`} className="grid gap-1 text-sm">
      {row.parts.map((part) => {
        const account = accounts.find((a) => a.accountId === part.accountId)
        return (
          <li key={part.accountId} className="flex flex-wrap justify-between gap-x-4">
            <span className="min-w-0 wrap-anywhere">
              <Pii>{account?.ownerName ?? 'Joint'}</Pii>
              <span className="text-muted-foreground"> · {account?.name}</span>
            </span>
            <span className="min-w-0 tabular-nums">
              {part.quantity} · {formatInr(part.investedMinor)} invested ·{' '}
              {formatInr(part.presentMinor)} now
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** One holding, with its opener and, when open, its details. */
function HoldingRow({
  row,
  accounts,
  mutualFund,
  pledged,
  discrepant,
  columnCount,
}: {
  row: Holding
  accounts: readonly HoldingsAccount[]
  mutualFund: boolean
  pledged: boolean
  discrepant: boolean
  columnCount: number
}) {
  const [open, setOpen] = useState(false)
  const merged = row.parts.length > 1
  return (
    <>
      <TableRow>
        <TableCell className="px-1 font-medium wrap-anywhere whitespace-normal">
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${merged ? 'Show parts of' : 'Show details of'} ${row.symbol}`}
            onClick={() => setOpen((value) => !value)}
            className={cn(
              'mr-1 inline-flex size-5 items-center justify-center rounded-sm align-middle focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
              !merged && 'sm:hidden'
            )}
          >
            {open ? (
              <IconChevronDown aria-hidden="true" className="size-4" />
            ) : (
              <IconChevronRight aria-hidden="true" className="size-4" />
            )}
          </button>
          {row.symbol}
          {merged && (
            <Badge variant="outline" className="ml-2">
              {row.parts.length} accounts
            </Badge>
          )}
        </TableCell>
        <TableCell className={cn(WIDE, 'px-1 wrap-anywhere whitespace-normal')}>
          {(mutualFund ? row.instrumentType : row.sector) ?? '—'}
        </TableCell>
        <Num className={WIDE}>{row.quantity}</Num>
        {!mutualFund && <Num className={WIDE}>{row.quantityLongTerm ?? '—'}</Num>}
        {pledged && <Num className={WIDE}>{row.quantityPledged}</Num>}
        {discrepant && <Num className={WIDE}>{row.quantityDiscrepant}</Num>}
        <Num className={WIDE}>{formatInr(row.averagePriceMinor)}</Num>
        <Num className={WIDE}>{formatInr(row.lastPriceMinor)}</Num>
        <Num className={WIDE}>{formatInr(row.investedMinor)}</Num>
        <Num>{formatInr(row.presentMinor)}</Num>
        <Num className={gainTone(row.pnlMinor)}>{formatGain(row.pnlMinor)}</Num>
        <Num className={cn(WIDE, gainTone(row.pnlMinor))}>{formatPercent(row.pnlPct)}</Num>
        <Num className={WIDE}>{row.sharePct.toFixed(2)}%</Num>
      </TableRow>
      {open && (
        <TableRow>
          <TableCell colSpan={columnCount} className="bg-muted/30 wrap-anywhere whitespace-normal">
            {/* The grid sits inside: a td that is not display:table-cell loses its colspan. */}
            <div className="grid gap-3">
              <DetailList row={row} mutualFund={mutualFund} />
              {merged && <PartsList row={row} accounts={accounts} />}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  )
}

/**
 * One section's holdings: stocks or mutual funds. Every header sorts (the
 * biggest current value first until a reader picks another). Pledged and
 * discrepant quantities get a column only when some row has one. On a phone
 * only name, current value and gain stay in the row; the opener beside the
 * name lists the rest, and a merged row lists each person's part.
 */
export function HoldingsTable({
  title,
  rows,
  accounts,
  mutualFund,
}: {
  title: string
  rows: readonly Holding[]
  accounts: readonly HoldingsAccount[]
  mutualFund: boolean
}) {
  const [sort, setSort] = useState<HoldingsSort>(DEFAULT_HOLDINGS_SORT)
  const { pledged, discrepant } = visibleColumns(rows)
  const sorted = sortHoldings(rows, sort)
  /** Sorts by the clicked column, or flips it. */
  const onSort = (key: HoldingsSortKey) => setSort((current) => nextSort(current, key))
  const head = { sort, onSort }
  // The header cells, built once: the opened row's colSpan is their count, so it cannot drift.
  const heads = [
    <SortHead key="name" label="Name" sortKey="name" numeric={false} {...head} />,
    <SortHead
      key="kind"
      label={mutualFund ? 'Type' : 'Sector'}
      sortKey={mutualFund ? 'instrumentType' : 'sector'}
      numeric={false}
      className={WIDE}
      {...head}
    />,
    <SortHead
      key="quantity"
      label={mutualFund ? 'Units' : 'Qty'}
      sortKey="quantity"
      className={WIDE}
      {...head}
    />,
    !mutualFund && (
      <SortHead key="longTerm" label="Long-term" sortKey="longTerm" className={WIDE} {...head} />
    ),
    pledged && (
      <SortHead key="pledged" label="Pledged" sortKey="pledged" className={WIDE} {...head} />
    ),
    discrepant && (
      <SortHead
        key="discrepant"
        label="Discrepant"
        sortKey="discrepant"
        className={WIDE}
        {...head}
      />
    ),
    <SortHead
      key="average"
      label={mutualFund ? 'Avg NAV' : 'Avg price'}
      sortKey="average"
      className={WIDE}
      {...head}
    />,
    <SortHead
      key="last"
      label={mutualFund ? 'Last NAV' : 'Last close'}
      sortKey="last"
      className={WIDE}
      {...head}
    />,
    <SortHead key="invested" label="Invested" sortKey="invested" className={WIDE} {...head} />,
    <SortHead key="present" label="Current" sortKey="present" {...head} />,
    <SortHead key="pnl" label="Gain" sortKey="pnl" {...head} />,
    <SortHead key="pnlPct" label="Gain %" sortKey="pnlPct" className={WIDE} {...head} />,
    <SortHead key="share" label="Share" sortKey="share" className={WIDE} {...head} />,
  ].filter((cell) => cell !== false)
  return (
    <Table aria-label={title} className="text-xs">
      <TableHeader>
        <TableRow>{heads}</TableRow>
      </TableHeader>
      <TableBody>
        {sorted.map((row) => (
          <HoldingRow
            key={`${row.isin}|${row.symbol}`}
            row={row}
            accounts={accounts}
            mutualFund={mutualFund}
            pledged={pledged}
            discrepant={discrepant}
            columnCount={heads.length}
          />
        ))}
      </TableBody>
    </Table>
  )
}
