import { useId, useState } from 'react'
import { ChoiceSelect, type Choice } from '@/components/features/finance/choice-select'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useNow } from '@/hooks/use-now'
import { PERIOD_PRESETS, periodRange, presetFor, type PeriodPreset } from '@/lib/finance-period'

/** The presets' words. */
const PRESET_LABELS: Record<PeriodPreset, string> = {
  thisMonth: 'This month',
  lastMonth: 'Last month',
  thisFy: 'This financial year',
  lastFy: 'Last financial year',
}

/** The picker's own choice for a range of the reader's choosing. */
const CUSTOM = 'custom'
/** The picker's own choice for no bounds at all (a list only). */
const ALL = 'all'

/**
 * A reporting period: This month, Last month, This financial year, Last
 * financial year, or a custom range of two days. `onChange` gets both bounds,
 * or `null` for "All time" (offered only with `allowAll`). A custom range is
 * reported only while both days are set and the first is not after the last.
 */
export function PeriodPicker({
  from,
  to,
  onChange,
  allowAll = false,
}: {
  from: string | undefined
  to: string | undefined
  onChange: (range: { from: string; to: string } | null) => void
  allowAll?: boolean
}) {
  const id = useId()
  const now = new Date(useNow())
  const [custom, setCustom] = useState(false)
  const [draft, setDraft] = useState({ from: from ?? '', to: to ?? '' })
  const kind = custom ? CUSTOM : presetFor(from, to, now)

  const choices: Choice[] = [
    ...(allowAll ? [{ value: ALL, label: 'All time' }] : []),
    ...PERIOD_PRESETS.map((preset) => ({ value: preset, label: PRESET_LABELS[preset] })),
    { value: CUSTOM, label: 'Custom range' },
  ]

  /** Applies a choice: a preset or all time at once, a custom range once its days are typed. */
  function choose(value: string) {
    if (value === CUSTOM) {
      setCustom(true)
      setDraft({ from: from ?? '', to: to ?? '' })
      return
    }
    setCustom(false)
    if (value === ALL) {
      onChange(null)
      return
    }
    const preset = PERIOD_PRESETS.find((candidate) => candidate === value)
    if (preset !== undefined) onChange(periodRange(preset, now))
  }

  /** Reports a custom range when both days are there and in order. */
  function setDay(key: 'from' | 'to', value: string) {
    const next = { ...draft, [key]: value }
    setDraft(next)
    if (next.from !== '' && next.to !== '' && next.from <= next.to) onChange(next)
  }

  const customInvalid = draft.from !== '' && draft.to !== '' && draft.from > draft.to

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Period</Label>
        <ChoiceSelect id={id} value={kind} choices={choices} onValueChange={choose} />
      </div>
      {kind === CUSTOM && (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-from`}>From</Label>
            <Input
              id={`${id}-from`}
              type="date"
              value={draft.from}
              max={draft.to === '' ? undefined : draft.to}
              onChange={(event) => setDay('from', event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-to`}>To</Label>
            <Input
              id={`${id}-to`}
              type="date"
              value={draft.to}
              min={draft.from === '' ? undefined : draft.from}
              aria-invalid={customInvalid || undefined}
              onChange={(event) => setDay('to', event.target.value)}
            />
          </div>
        </>
      )}
    </div>
  )
}
