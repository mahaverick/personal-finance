import { ForecastChart } from '@/components/features/finance/forecast-chart'
import { ForecastEvents } from '@/components/features/finance/forecast-events'
import { Note } from '@/components/shared/note'
import { signedInr, summaryFor, warningsFor, warningText } from '@/lib/finance-forecast'
import { formatInr } from '@/lib/finance-format'
import { formatDay } from '@/lib/finance-holdings'
import { cn } from '@/lib/utils'
import type { AccountForecast } from '@/types/finance.types'

/** One labelled figure of the header line. */
function Figure({ label, children, tone }: { label: string; children: string; tone?: 'bad' }) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'text-base font-medium whitespace-nowrap tabular-nums',
          tone === 'bad' && 'text-destructive'
        )}
      >
        {children}
      </dd>
    </div>
  )
}

/**
 * One savings account's forecast: where it starts and since when, the lowest
 * point and the end, any warnings as sentences, the chart, everyday spending
 * as its own line, and the dated events. The start date and the stretch up to
 * today that no statement covers are always said, never implied.
 */
export function ForecastAccountCard({
  account,
  today,
  includeEveryday,
}: {
  account: AccountForecast
  today: string
  includeEveryday: boolean
}) {
  const summary = summaryFor(account, includeEveryday)
  const warnings = warningsFor(account, includeEveryday)
  const hasEstimatedStretch = account.startOn < today
  return (
    <section
      aria-label={`${account.name} forecast`}
      className="grid min-w-0 gap-3 rounded-md border p-3 sm:p-4"
    >
      <div className="grid min-w-0 gap-1">
        <h3 className="min-w-0 text-base font-medium wrap-break-word">{account.name}</h3>
        <p className="text-sm text-muted-foreground">
          From your last statement on {formatDay(account.startOn)}.
          {hasEstimatedStretch &&
            ` ${formatDay(account.startOn)} to today is estimated: it is not in any statement yet.`}
        </p>
      </div>
      <dl
        aria-label={`${account.name} summary`}
        className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-x-3 gap-y-2"
      >
        <Figure label={`On ${formatDay(account.startOn)}`}>{signedInr(summary.startMinor)}</Figure>
        <Figure
          label={`Lowest, ${formatDay(summary.lowestOn)}`}
          tone={summary.lowestMinor < 0 ? 'bad' : undefined}
        >
          {signedInr(summary.lowestMinor)}
        </Figure>
        <Figure label="At the end" tone={summary.endMinor < 0 ? 'bad' : undefined}>
          {signedInr(summary.endMinor)}
        </Figure>
      </dl>
      {warnings.length > 0 && (
        <Note tone="warning">
          {warnings.map((warning) => (
            <span key={`${warning.kind}-${warning.on}-${warning.cardAccountId}`} className="block">
              {warningText(warning, account)}
            </span>
          ))}
        </Note>
      )}
      <ForecastChart account={account} today={today} includeEveryday={includeEveryday} />
      <p className="min-w-0 text-sm wrap-break-word text-muted-foreground">
        {includeEveryday
          ? `Everyday spending of about ${formatInr(account.everydayDailyMinor)} a day is included, worked out from the three months before your last statement.`
          : 'Everyday spending is not included, so these balances are higher than they are likely to be.'}
      </p>
      <ForecastEvents account={account} today={today} includeEveryday={includeEveryday} />
    </section>
  )
}
