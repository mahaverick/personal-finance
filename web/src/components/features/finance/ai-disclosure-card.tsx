import { useId } from 'react'
import { QueryState } from '@/components/shared/query-state'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useFinanceSettings } from '@/queries/finance-settings.queries'

/**
 * What AI categorisation sends and whether it is on, so the household knows
 * before its merchants leave (the API turns it on with `ANTHROPIC_API_KEY`).
 */
export function AiDisclosureCard({ slug }: { slug: string }) {
  const settings = useFinanceSettings(slug)
  const titleId = useId()
  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle>
          <h2 id={titleId}>AI categorisation</h2>
        </CardTitle>
        <CardDescription>
          When AI categorisation is on, only merchant names and your category names are sent to
          Anthropic’s API to suggest categories. Amounts, dates and account details are never sent,
          and neither are lines that look like a payment to a person.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState
          query={settings}
          name="AI categorisation"
          skeleton={<Skeleton className="h-5 w-48" />}
        >
          {(data) => (
            <p className="text-sm">
              {data.aiCategorisationEnabled
                ? 'AI categorisation is on.'
                : 'AI categorisation is off.'}
            </p>
          )}
        </QueryState>
      </CardContent>
    </Card>
  )
}
