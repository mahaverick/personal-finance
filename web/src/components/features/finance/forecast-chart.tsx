import { CartesianGrid, Line, LineChart, ReferenceDot, ReferenceLine, XAxis, YAxis } from 'recharts'
import { ChartTextAlternative } from '@/components/features/finance/chart-text-alternative'
import { ChartContainer, type ChartConfig } from '@/components/ui/chart'
import {
  balanceAfter,
  eventAmount,
  eventKey,
  eventName,
  seriesFor,
  shortDay,
  signedInr,
  summaryFor,
} from '@/lib/finance-forecast'
import { formatInrCompact } from '@/lib/finance-format'
import { formatDay } from '@/lib/finance-holdings'
import type { AccountForecast } from '@/types/finance.types'

/** One line in the data-viz palette's first categorical slot (blue), stepped for each theme. */
const CONFIG = {
  projected: { label: 'Forecast', theme: { light: '#257de0', dark: '#338ced' } },
  estimated: { label: 'Estimated', theme: { light: '#257de0', dark: '#338ced' } },
} satisfies ChartConfig

/**
 * An account's balance over the forecast: dashed from the last statement up to
 * today (not in any statement yet, so a guess), solid after, a line at zero, a
 * marker for today and a dot for each event. The same figures sit in a table
 * for a screen reader; the picture itself is hidden from assistive tech.
 */
export function ForecastChart({
  account,
  today,
  includeEveryday,
}: {
  account: AccountForecast
  today: string
  includeEveryday: boolean
}) {
  const rows = seriesFor(account, today, includeEveryday)
  const summary = summaryFor(account, includeEveryday)
  /** The balance on a day of the series, for an event's dot to sit on the line. */
  const balanceOn = (day: string) => {
    const row = rows.find((candidate) => candidate.on === day)
    return row?.projected ?? row?.estimated ?? null
  }
  const showToday = account.days.some((day) => day.on === today)
  return (
    <figure className="grid min-w-0 gap-2">
      <div aria-hidden="true" className="min-w-0">
        <ChartContainer config={CONFIG} className="aspect-auto h-64 w-full min-w-0">
          <LineChart
            data={rows}
            accessibilityLayer={false}
            margin={{ left: 0, right: 12, top: 22 }}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="on"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={32}
              tickFormatter={(value: string) => shortDay(value)}
            />
            <YAxis
              width={64}
              tickLine={false}
              axisLine={false}
              domain={[(dataMin: number) => Math.min(dataMin, 0), 'auto']}
              tickFormatter={(value: number) => formatInrCompact(value)}
            />
            <ReferenceLine y={0} stroke="var(--destructive)" strokeWidth={1.5} />
            {showToday && (
              <ReferenceLine
                x={today}
                stroke="var(--muted-foreground)"
                strokeDasharray="2 3"
                label={{ value: 'Today', position: 'top', offset: 2, fontSize: 11 }}
              />
            )}
            <Line
              dataKey="estimated"
              stroke="var(--color-estimated)"
              strokeWidth={2}
              strokeDasharray="5 4"
              dot={false}
              isAnimationActive={false}
              connectNulls={false}
            />
            <Line
              dataKey="projected"
              stroke="var(--color-projected)"
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
              connectNulls={false}
            />
            {account.events.map((event, index) => {
              const y = balanceOn(event.on)
              return y === null ? null : (
                <ReferenceDot
                  key={eventKey(event, index)}
                  x={event.on}
                  y={y}
                  r={4}
                  fill="var(--background)"
                  stroke="var(--color-projected)"
                  strokeWidth={2}
                />
              )
            })}
          </LineChart>
        </ChartContainer>
      </div>
      <ChartTextAlternative
        caption={`${account.name} balance forecast`}
        headers={['Date', 'What', 'Amount', 'Balance']}
      >
        <tr>
          <th scope="row">{formatDay(account.startOn)}</th>
          <td>Balance from your last statement</td>
          <td />
          <td>{signedInr(summary.startMinor)}</td>
        </tr>
        {account.events.map((event, index) => (
          <tr key={eventKey(event, index)}>
            <th scope="row">{formatDay(event.on)}</th>
            <td>{eventName(event)}</td>
            <td>{eventAmount(event)}</td>
            <td>{signedInr(balanceAfter(account, event, includeEveryday))}</td>
          </tr>
        ))}
        <tr>
          <th scope="row">{formatDay(summary.lowestOn)}</th>
          <td>Lowest balance</td>
          <td />
          <td>{signedInr(summary.lowestMinor)}</td>
        </tr>
        <tr>
          <th scope="row">{formatDay(account.days.at(-1)?.on ?? account.startOn)}</th>
          <td>End of the forecast</td>
          <td />
          <td>{signedInr(summary.endMinor)}</td>
        </tr>
      </ChartTextAlternative>
    </figure>
  )
}
