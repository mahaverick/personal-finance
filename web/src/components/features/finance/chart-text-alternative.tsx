import type { ReactNode } from 'react'

/**
 * The words behind a chart: a data table only a screen reader sees, so the
 * figures are not locked in the picture. The chart itself is `aria-hidden`
 * in `ChartFigure`, so nothing is announced twice. The table sits in an
 * `sr-only` box: a table ignores its own `overflow`, so a wide one would
 * otherwise widen the page.
 */
export function ChartTextAlternative({
  caption,
  headers,
  children,
}: {
  caption: string
  headers: readonly string[]
  children: ReactNode
}) {
  return (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}
