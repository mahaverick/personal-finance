import { UsageBar } from '@/components/features/finance/budget-list'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { targetStatusLabel } from '@/lib/finance-budgets'
import { formatInr } from '@/lib/finance-format'
import { formatDay } from '@/lib/finance-holdings'
import { cn } from '@/lib/utils'
import type { SpendTarget, SpendTargetStatus } from '@/types/finance.types'

/** How loudly each status shows. */
const STATUS_VARIANT: Record<
  SpendTargetStatus,
  'default' | 'secondary' | 'destructive' | 'outline'
> = {
  reached: 'default',
  on_track: 'secondary',
  behind: 'destructive',
  ended_short: 'destructive',
  not_started: 'outline',
}

/**
 * One target: name and status, bar, amount line, pace line and the interest
 * warning. Without a statement in the period there is no pace to judge: a
 * running target says "No statement yet" (badge "Awaiting statement", not
 * "Behind"), one not started shows only what it needs a month. An ended
 * target still waiting for its last statement is not final, so it is not
 * shown as a loss.
 */
function SpendTargetRow({
  target,
  canWrite,
  onEdit,
}: {
  target: SpendTarget
  canWrite: boolean
  onEdit: (target: SpendTarget) => void
}) {
  const isUnjudgedBehind = target.status === 'behind' && !target.hasPeriodData
  const isFinalShort = target.status === 'ended_short' && !target.awaitingFinalStatement
  const short = (target.status === 'behind' && target.hasPeriodData) || isFinalShort
  const badge = isUnjudgedBehind
    ? { label: 'Awaiting statement', variant: 'outline' as const }
    : { label: targetStatusLabel(target.status), variant: STATUS_VARIANT[target.status] }
  return (
    <li className="grid min-w-0 gap-1.5 rounded-md border p-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 text-sm font-medium wrap-break-word">
          {target.name}{' '}
          <span className="font-normal text-muted-foreground">· {target.accountName}</span>
        </h3>
        <div className="flex items-center gap-2">
          <Badge variant={target.awaitingFinalStatement ? 'secondary' : badge.variant}>
            {badge.label}
          </Badge>
          {target.awaitingFinalStatement && (
            <span className="text-xs text-muted-foreground">waiting for the last statement</span>
          )}
          {canWrite && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Edit ${target.name}`}
              onClick={() => onEdit(target)}
            >
              Edit
            </Button>
          )}
        </div>
      </div>
      <UsageBar label={`${target.name} progress`} pct={target.pct} over={false} />
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm tabular-nums">
        <span className="whitespace-nowrap">
          {formatInr(target.spentMinor)} of {formatInr(target.amountMinor)} ({target.pct}%)
        </span>
        <span>
          {formatDay(target.startsOn)} to {formatDay(target.endsOn)}
        </span>
      </p>
      {target.hasPeriodData ? (
        <p className={cn('text-sm tabular-nums', short && 'text-destructive')}>
          {target.requiredMonthlyMinor !== null && (
            <span className="mr-3 inline-block">
              Needs {formatInr(target.requiredMonthlyMinor)}/month
            </span>
          )}
          <span className="mr-3 inline-block">
            Recent {formatInr(target.recentMonthlyMinor)}/month
          </span>
          <span className="inline-block">Projected {formatInr(target.projectedMinor)}</span>
        </p>
      ) : target.status === 'not_started' && target.requiredMonthlyMinor !== null ? (
        <p className="text-sm text-muted-foreground tabular-nums">
          Needs {formatInr(target.requiredMonthlyMinor)}/month
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">No statement yet</p>
      )}
      {target.interestMinor > 0 && (
        <p className="min-w-0 text-sm wrap-break-word text-amber-700 dark:text-amber-400">
          <span aria-hidden="true">⚠ </span>
          {formatInr(target.interestMinor)} interest and fees charged on this{' '}
          {target.accountKind === 'credit_card' ? 'card' : 'account'} in the period — paying in full
          avoids it.
        </p>
      )}
      {target.dataThrough !== null && (
        <p className="text-xs text-muted-foreground">
          Data through {formatDay(target.dataThrough)}
        </p>
      )}
    </li>
  )
}

/** The household's spend targets, one column. */
export function SpendTargetList({
  targets,
  canWrite,
  onEdit,
}: {
  targets: readonly SpendTarget[]
  canWrite: boolean
  onEdit: (target: SpendTarget) => void
}) {
  return (
    <ul aria-label="Spend targets" className="grid min-w-0 gap-3">
      {targets.map((target) => (
        <SpendTargetRow key={target.id} target={target} canWrite={canWrite} onEdit={onEdit} />
      ))}
    </ul>
  )
}
