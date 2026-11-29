import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatInr } from '@/lib/finance-format'
import { cn } from '@/lib/utils'
import type { FinanceSummary } from '@/types/finance.types'

/** One figure: its name, the amount, and a line saying what it counts. */
function FigureCard({
  label,
  caption,
  amountMinor,
  alert = false,
  testId,
}: {
  label: string
  caption: string
  amountMinor: number
  /** The amount reads as a warning: red, and the caption says why. */
  alert?: boolean
  testId: string
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle>
          <span
            data-testid={testId}
            className={cn('text-2xl font-semibold tabular-nums', alert && 'text-destructive')}
          >
            {formatInr(amountMinor)}
          </span>
        </CardTitle>
        <CardDescription>{caption}</CardDescription>
      </CardHeader>
    </Card>
  )
}

/**
 * The four headline figures. Interest and fees turn red when there are any:
 * the words and the caption say it too, so colour never carries it alone.
 */
export function SummaryCards({ summary }: { summary: FinanceSummary }) {
  const charged = summary.interestAndFeesMinor > 0
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <FigureCard
        label="Spend"
        caption="Money out, less refunds"
        amountMinor={summary.spendMinor}
        testId="spend-value"
      />
      <FigureCard
        label="Income"
        caption="Money in"
        amountMinor={summary.incomeMinor}
        testId="income-value"
      />
      <FigureCard
        label="Saved"
        caption="Income less spend"
        amountMinor={summary.savingsMinor}
        testId="saved-value"
      />
      <FigureCard
        label="Interest and fees"
        caption={charged ? 'Charged in this period' : 'None charged in this period'}
        amountMinor={summary.interestAndFeesMinor}
        alert={charged}
        testId="interest-value"
      />
    </div>
  )
}
