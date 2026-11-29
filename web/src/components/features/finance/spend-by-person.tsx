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
import type { FinanceMemberTotals } from '@/types/finance.types'

/** What each person spent and took in over the period; the lines no one owns are "Joint". Names are masked. */
export function SpendByPerson({ members }: { members: readonly FinanceMemberTotals[] }) {
  return (
    <Table>
      <caption className="sr-only">Spend by person</caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Person</TableHead>
          <TableHead scope="col" className="text-right">
            Spend
          </TableHead>
          <TableHead scope="col" className="text-right">
            Income
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {members.map((member) => (
          <TableRow key={member.memberId ?? 'joint'}>
            <TableCell>{member.name === null ? 'Joint' : <Pii>{member.name}</Pii>}</TableCell>
            <TableCell className="text-right tabular-nums">
              {formatInr(member.spendMinor)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatInr(member.incomeMinor)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
