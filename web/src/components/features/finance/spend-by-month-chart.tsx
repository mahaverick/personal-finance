import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { ChartTextAlternative } from '@/components/features/finance/chart-text-alternative'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { formatInr, formatInrCompact, monthLabel } from '@/lib/finance-format'
import type { FinanceMonthTotals } from '@/types/finance.types'

/** Two series in the data-viz palette's first two categorical slots (blue, orange), stepped for each theme. */
const CONFIG = {
  spendMinor: { label: 'Spend', theme: { light: '#257de0', dark: '#338ced' } },
  incomeMinor: { label: 'Income', theme: { light: '#f47230', dark: '#e76624' } },
} satisfies ChartConfig

/**
 * Spend and income for each month of the period, as paired columns. The
 * legend names both series, and the same figures sit in a table for a screen reader.
 */
export function SpendByMonthChart({ months }: { months: readonly FinanceMonthTotals[] }) {
  const rows = months.map((month) => ({ ...month, label: monthLabel(month.month) }))
  return (
    <figure className="grid gap-2">
      <div aria-hidden="true">
        <ChartContainer config={CONFIG} className="aspect-auto h-64 w-full">
          <BarChart data={rows} accessibilityLayer={false}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
            <YAxis
              width={64}
              tickLine={false}
              axisLine={false}
              tickFormatter={(value: number) => formatInrCompact(value)}
            />
            <ChartTooltip
              cursor={false}
              content={<ChartTooltipContent formatter={(value) => formatInr(Number(value))} />}
            />
            <ChartLegend content={<ChartLegendContent />} />
            <Bar dataKey="spendMinor" fill="var(--color-spendMinor)" radius={[4, 4, 0, 0]} />
            <Bar dataKey="incomeMinor" fill="var(--color-incomeMinor)" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ChartContainer>
      </div>
      <ChartTextAlternative
        caption="Spend and income by month"
        headers={['Month', 'Spend', 'Income']}
      >
        {rows.map((row) => (
          <tr key={row.month}>
            <th scope="row">{row.label}</th>
            <td>{formatInr(row.spendMinor)}</td>
            <td>{formatInr(row.incomeMinor)}</td>
          </tr>
        ))}
      </ChartTextAlternative>
    </figure>
  )
}
