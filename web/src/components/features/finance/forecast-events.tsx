import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { balanceAfter, eventAmount, eventKey, eventName, signedInr } from '@/lib/finance-forecast'
import { formatDay } from '@/lib/finance-holdings'
import { cn } from '@/lib/utils'
import type { AccountForecast } from '@/types/finance.types'

/** How many events show before "Show all". */
const VISIBLE_EVENTS = 8

/**
 * The dated movements of one account: the day, what it is (a card bill
 * estimate says so), the signed amount and the balance after. On a phone the
 * amount and balance drop to a second line.
 */
export function ForecastEvents({
  account,
  today,
  includeEveryday,
}: {
  account: AccountForecast
  today: string
  includeEveryday: boolean
}) {
  const [showAll, setShowAll] = useState(false)
  const { events } = account
  if (events.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Nothing is expected on this account. Confirm an expected item to add it.
      </p>
    )
  }
  const shown = showAll ? events : events.slice(0, VISIBLE_EVENTS)
  return (
    <div className="grid min-w-0 gap-2">
      <ul aria-label="Upcoming" className="grid min-w-0 divide-y">
        {shown.map((event, index) => {
          const balance = balanceAfter(account, event, includeEveryday)
          return (
            <li
              key={eventKey(event, index)}
              className="grid min-w-0 gap-x-3 gap-y-0.5 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto]"
            >
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                <span className="whitespace-nowrap tabular-nums">{formatDay(event.on)}</span>
                <span className="min-w-0 wrap-break-word">{eventName(event)}</span>
                {event.on < today && (
                  <span className="text-xs text-muted-foreground">before today, estimated</span>
                )}
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3 tabular-nums sm:justify-end">
                <span className="whitespace-nowrap">{eventAmount(event)}</span>
                <span
                  className={cn(
                    'whitespace-nowrap',
                    balance < 0 ? 'font-medium text-destructive' : 'text-muted-foreground'
                  )}
                >
                  <span className="sr-only">balance after </span>
                  {signedInr(balance)}
                </span>
              </div>
            </li>
          )
        })}
      </ul>
      {events.length > VISIBLE_EVENTS && (
        <div>
          <Button variant="ghost" size="sm" onClick={() => setShowAll((current) => !current)}>
            {showAll ? 'Show fewer' : `Show all ${events.length}`}
          </Button>
        </div>
      )}
    </div>
  )
}
