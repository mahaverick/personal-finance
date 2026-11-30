import { Pii } from '@/components/shared/pii'
import { Button } from '@/components/ui/button'
import { paceLabel } from '@/lib/finance-budgets'
import { formatInr } from '@/lib/finance-format'
import { cn } from '@/lib/utils'
import type { Budget } from '@/types/finance.types'

/**
 * A bar of how much of a limit is used, with the pace tick when there is one.
 * The words beside it carry the state; the bar is never the only signal.
 */
export function UsageBar({
  label,
  pct,
  over,
  tickPct,
}: {
  label: string
  /** Share used, 0 and up; the bar stops at the full width. */
  pct: number
  over: boolean
  /** Where a steady pace would be today, 0 to 100; no tick when absent. */
  tickPct?: number
}) {
  const clamped = Math.min(100, Math.max(0, pct))
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      aria-valuetext={`${pct}% used`}
      className="relative h-2.5 w-full min-w-0 overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn('h-full rounded-full', over ? 'bg-destructive' : 'bg-primary')}
        style={{ width: `${clamped}%` }}
      />
      {tickPct !== undefined && (
        <div
          aria-hidden="true"
          className="absolute inset-y-0 w-0.5 bg-foreground/60"
          style={{ left: `${Math.min(100, Math.max(0, tickPct))}%` }}
        />
      )}
    </div>
  )
}

/** One budget: name, bar, spend of amount, share and the pace words. */
function BudgetRow({
  budget,
  isIncomplete,
  canWrite,
  onEdit,
}: {
  budget: Budget
  isIncomplete: boolean
  canWrite: boolean
  onEdit: (budget: Budget) => void
}) {
  const over = budget.spentMinor > budget.amountMinor
  const label = paceLabel(budget, isIncomplete)
  const tick =
    budget.expectedByTodayMinor === null
      ? undefined
      : (budget.expectedByTodayMinor * 100) / budget.amountMinor
  const name = budget.categoryName
  return (
    <li className="grid min-w-0 gap-1.5 rounded-md border p-3">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 text-sm font-medium wrap-break-word">
          {name}
          {budget.memberName !== null && (
            <span className="font-normal text-muted-foreground">
              {' · '}
              <Pii>{budget.memberName}</Pii>
            </span>
          )}
        </h3>
        {canWrite && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Edit ${name} budget`}
            onClick={() => onEdit(budget)}
          >
            Edit
          </Button>
        )}
      </div>
      <UsageBar label={`${name} budget`} pct={budget.pct} over={over} tickPct={tick} />
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm tabular-nums">
        <span className="whitespace-nowrap">
          {formatInr(budget.spentMinor)} of {formatInr(budget.amountMinor)}
        </span>
        <span className="whitespace-nowrap">{budget.pct}%</span>
        <span className={cn('font-medium', over && 'text-destructive')}>{label}</span>
      </p>
    </li>
  )
}

/** The month's budgets, one column. */
export function BudgetList({
  budgets,
  isIncomplete,
  canWrite,
  onEdit,
}: {
  budgets: readonly Budget[]
  /** Some account's statements stop short of the month: the pace words say "so far". */
  isIncomplete: boolean
  canWrite: boolean
  onEdit: (budget: Budget) => void
}) {
  return (
    <ul aria-label="Budgets" className="grid min-w-0 gap-3">
      {budgets.map((budget) => (
        <BudgetRow
          key={budget.id}
          budget={budget}
          isIncomplete={isIncomplete}
          canWrite={canWrite}
          onEdit={onEdit}
        />
      ))}
    </ul>
  )
}
