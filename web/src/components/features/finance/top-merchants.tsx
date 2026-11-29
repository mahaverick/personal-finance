import { Pii } from '@/components/shared/pii'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatInr } from '@/lib/finance-format'
import type { FinanceMerchantSpend } from '@/types/finance.types'

/** The merchants the household spent most at, with the number of purchases. Merchant text can name a person (a UPI payee), so it is masked. */
export function TopMerchants({ merchants }: { merchants: readonly FinanceMerchantSpend[] }) {
  return (
    <Table>
      <caption className="sr-only">Top merchants</caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Merchant</TableHead>
          <TableHead scope="col" className="text-right">
            Purchases
          </TableHead>
          <TableHead scope="col" className="text-right">
            Spent
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {merchants.map((merchant) => (
          <TableRow key={merchant.merchant}>
            <TableCell>
              <Pii>{merchant.merchant}</Pii>
            </TableCell>
            <TableCell className="text-right tabular-nums">{merchant.count}</TableCell>
            <TableCell className="text-right tabular-nums">
              {formatInr(merchant.amountMinor)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
