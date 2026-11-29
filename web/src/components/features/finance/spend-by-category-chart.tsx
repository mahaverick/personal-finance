import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from 'recharts'
import { ChartTextAlternative } from '@/components/features/finance/chart-text-alternative'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { formatInr } from '@/lib/finance-format'
import type { FinanceCategorySpend } from '@/types/finance.types'

/** The most categories drawn; the rest join "Other" so every bar stays readable. */
const MAX_BARS = 8

/** One bar's row. */
interface CategoryBar {
  name: string
  amountMinor: number
}

/** The chart's one series: categorical slot 1 of the data-viz palette, stepped for each theme. */
const CONFIG = {
  amountMinor: { label: 'Spend', theme: { light: '#257de0', dark: '#338ced' } },
} satisfies ChartConfig

/**
 * The bars: the biggest categories first, the uncategorised lines named as
 * such, and everything past `MAX_BARS - 1` folded into "Other".
 * @param categories - The summary's `byCategory`.
 */
function barsOf(categories: readonly FinanceCategorySpend[]): CategoryBar[] {
  const named = categories
    .map((category) => ({
      name: category.name ?? 'Uncategorised',
      amountMinor: category.amountMinor,
    }))
    .filter((category) => category.amountMinor > 0)
    .toSorted((a, b) => b.amountMinor - a.amountMinor)
  if (named.length <= MAX_BARS) return named
  const rest = named.slice(MAX_BARS - 1)
  return [
    ...named.slice(0, MAX_BARS - 1),
    { name: 'Other', amountMinor: rest.reduce((total, row) => total + row.amountMinor, 0) },
  ]
}

/**
 * Spend by category, as horizontal bars sorted by size, with every amount
 * printed at the bar's end and the same figures in a table for a screen reader.
 */
export function SpendByCategoryChart({
  categories,
}: {
  categories: readonly FinanceCategorySpend[]
}) {
  const bars = barsOf(categories)
  return (
    <figure className="grid gap-2">
      <div aria-hidden="true">
        <ChartContainer
          config={CONFIG}
          className="aspect-auto w-full"
          style={{ height: 40 * bars.length + 16 }}
        >
          <BarChart
            data={bars}
            layout="vertical"
            accessibilityLayer={false}
            margin={{ top: 0, right: 96, bottom: 0, left: 0 }}
          >
            <CartesianGrid horizontal={false} />
            <XAxis type="number" dataKey="amountMinor" hide />
            <YAxis
              type="category"
              dataKey="name"
              width={112}
              tickLine={false}
              axisLine={false}
              interval={0}
            />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent hideLabel formatter={(value) => formatInr(Number(value))} />
              }
            />
            <Bar dataKey="amountMinor" fill="var(--color-amountMinor)" radius={4} barSize={16}>
              <LabelList
                dataKey="amountMinor"
                position="right"
                formatter={(value: unknown) => formatInr(Number(value))}
                className="fill-foreground text-xs"
              />
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
      <ChartTextAlternative caption="Spend by category" headers={['Category', 'Spend']}>
        {bars.map((bar) => (
          <tr key={bar.name}>
            <th scope="row">{bar.name}</th>
            <td>{formatInr(bar.amountMinor)}</td>
          </tr>
        ))}
      </ChartTextAlternative>
    </figure>
  )
}
