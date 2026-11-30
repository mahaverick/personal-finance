import { useEffect, useState } from 'react'
import { BusyButton } from '@/components/shared/busy-button'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { scheduleLabel } from '@/lib/finance-forecast'
import { formatInr } from '@/lib/finance-format'
import { formatDay } from '@/lib/finance-holdings'
import { toast } from '@/lib/toast'
import { writeFailureMessage } from '@/lib/write-failure'
import { useDeleteExpectedItem, useUpdateExpectedItem } from '@/queries/finance-forecast.queries'
import type { ExpectedItem } from '@/types/finance.types'

/** How long a first click on Delete waits for the second. */
const CONFIRM_DELETE_MS = 5000

/** What an item is, in one line: amount and direction, schedule, account, next day. */
function ItemLine({ item }: { item: ExpectedItem }) {
  return (
    <p className="min-w-0 text-sm wrap-break-word text-muted-foreground">
      <span className="whitespace-nowrap tabular-nums">
        {formatInr(item.amountMinor)} {item.direction === 'inflow' ? 'coming in' : 'going out'}
      </span>
      {', '}
      {scheduleLabel(item.schedule)} · {item.accountName}
      {item.nextOn !== null && (
        <span className="whitespace-nowrap"> · next {formatDay(item.nextOn)}</span>
      )}
    </p>
  )
}

/** One suggested item: Confirm turns it into part of the plan; Dismiss hides it for good. */
function SuggestedRow({
  slug,
  item,
  canWrite,
  onEdit,
}: {
  slug: string
  item: ExpectedItem
  canWrite: boolean
  onEdit: (item: ExpectedItem) => void
}) {
  const update = useUpdateExpectedItem(slug)
  /** Sets the item's status, saying so or why not. */
  function setStatus(status: 'confirmed' | 'dismissed') {
    update.mutate(
      { id: item.id, body: { status } },
      {
        onSuccess: () =>
          toast.success(status === 'confirmed' ? 'Added to your plan.' : 'Suggestion dismissed.'),
        onError: (error) => toast.error(writeFailureMessage(error)),
      }
    )
  }
  return (
    <li className="grid min-w-0 gap-2 rounded-md border p-3">
      <div className="grid min-w-0 gap-0.5">
        <h4 className="min-w-0 text-sm font-medium wrap-break-word">
          {item.name} <Badge variant="outline">Suggested</Badge>
        </h4>
        <ItemLine item={item} />
      </div>
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          <BusyButton
            size="sm"
            busy={update.isPending}
            busyLabel="Saving…"
            aria-label={`Confirm ${item.name}`}
            onClick={() => setStatus('confirmed')}
          >
            Confirm
          </BusyButton>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Edit ${item.name}`}
            onClick={() => onEdit(item)}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Dismiss ${item.name}`}
            disabled={update.isPending}
            onClick={() => setStatus('dismissed')}
          >
            Dismiss
          </Button>
        </div>
      )}
    </li>
  )
}

/** One confirmed item; Delete asks a second click. */
function ConfirmedRow({
  slug,
  item,
  canWrite,
  onEdit,
}: {
  slug: string
  item: ExpectedItem
  canWrite: boolean
  onEdit: (item: ExpectedItem) => void
}) {
  const remove = useDeleteExpectedItem(slug)
  const [confirming, setConfirming] = useState(false)
  // A pending "Confirm delete" lapses after a few seconds, so a stray later click does not delete.
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), CONFIRM_DELETE_MS)
    return () => clearTimeout(timer)
  }, [confirming])
  /** Removes the item after the second click. */
  function deleteItem() {
    if (!confirming) {
      setConfirming(true)
      return
    }
    remove.mutate(item.id, {
      onSuccess: () => toast.success('Expected item deleted.'),
      onError: (error) => {
        setConfirming(false)
        toast.error(writeFailureMessage(error))
      },
    })
  }
  return (
    <li className="grid min-w-0 gap-2 rounded-md border p-3">
      <div className="grid min-w-0 gap-0.5">
        <h4 className="min-w-0 text-sm font-medium wrap-break-word">{item.name}</h4>
        <ItemLine item={item} />
      </div>
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-label={`Edit ${item.name}`}
            onClick={() => onEdit(item)}
          >
            Edit
          </Button>
          <BusyButton
            size="sm"
            variant="ghost"
            busy={remove.isPending}
            busyLabel="Deleting…"
            aria-label={confirming ? `Confirm delete ${item.name}` : `Delete ${item.name}`}
            onClick={deleteItem}
            onBlur={() => setConfirming(false)}
          >
            {confirming ? 'Confirm delete' : 'Delete'}
          </BusyButton>
        </div>
      )}
    </li>
  )
}

/**
 * The household's expected items in two lists: suggestions that wait for a
 * person, and the confirmed ones the forecast counts. A suggestion is never
 * in the plan until someone confirms it.
 */
export function ExpectedItemList({
  slug,
  items,
  canWrite,
  onEdit,
}: {
  slug: string
  items: readonly ExpectedItem[]
  canWrite: boolean
  onEdit: (item: ExpectedItem) => void
}) {
  const suggested = items.filter((item) => item.status === 'suggested')
  const confirmed = items.filter((item) => item.status === 'confirmed')
  return (
    <div className="grid min-w-0 gap-4">
      {suggested.length > 0 && (
        <div className="grid min-w-0 gap-2">
          <h3 className="text-sm font-medium">Suggested, not in the forecast until confirmed</h3>
          <ul aria-label="Suggested items" className="grid min-w-0 gap-2">
            {suggested.map((item) => (
              <SuggestedRow
                key={item.id}
                slug={slug}
                item={item}
                canWrite={canWrite}
                onEdit={onEdit}
              />
            ))}
          </ul>
        </div>
      )}
      {confirmed.length > 0 && (
        <div className="grid min-w-0 gap-2">
          <h3 className="text-sm font-medium">Confirmed</h3>
          <ul aria-label="Confirmed items" className="grid min-w-0 gap-2">
            {confirmed.map((item) => (
              <ConfirmedRow
                key={item.id}
                slug={slug}
                item={item}
                canWrite={canWrite}
                onEdit={onEdit}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
