import type * as React from 'react'
import { Pii } from '@/components/shared/pii'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useFormField } from '@/hooks/use-form-field'

/** One choice: the value the form holds and the words the reader sees. */
export interface Choice {
  value: string
  label: string
  /** The label names a person, so it is masked from analytics and replay (`<Pii>`). */
  sensitive?: boolean
}

/** A choice's words, masked when they name a person. */
function ChoiceLabel({ choice }: { choice: Choice }) {
  return choice.sensitive === true ? <Pii>{choice.label}</Pii> : choice.label
}

/** The trigger, showing the chosen choice's label. */
function ChoiceTrigger({
  id,
  choices,
  ...aria
}: { id?: string; choices: readonly Choice[] } & Pick<
  React.ComponentProps<typeof SelectTrigger>,
  'name' | 'aria-invalid' | 'aria-describedby'
>) {
  return (
    <SelectTrigger id={id} className="w-full" {...aria}>
      <SelectValue>
        {(current: string) => {
          const choice = choices.find((candidate) => candidate.value === current)
          return choice === undefined ? current : <ChoiceLabel choice={choice} />
        }}
      </SelectValue>
    </SelectTrigger>
  )
}

/**
 * The trigger of a select inside a form field. It takes the field's item id
 * itself: Base UI's trigger keeps an id of its own over the one `FormControl`
 * injects, which would leave the label pointing at nothing.
 */
function FieldTrigger({ choices, hintId }: { choices: readonly Choice[]; hintId?: string }) {
  const { name, errors, formItemId, formMessageId } = useFormField()
  const hasError = errors.length > 0
  const describedBy = [hintId, hasError ? formMessageId : undefined].filter(Boolean).join(' ')
  return (
    <ChoiceTrigger
      id={formItemId}
      choices={choices}
      name={name}
      aria-invalid={hasError}
      aria-describedby={describedBy === '' ? undefined : describedBy}
    />
  )
}

/**
 * A select over a few `choices`. In a form field, render it inside `FormItem`
 * after the `FormLabel`: `FormControl`'s id lands on the visible trigger, so
 * the label points at something a pointer can reach. Base UI's selection sends
 * no change event, so `onValueChange` is the caller's to wire (it clears the
 * field's server error there).
 */
export function ChoiceSelect({
  value,
  choices,
  onValueChange,
  disabled,
  id,
  hintId,
}: {
  /** The trigger's id, for a select outside a form field; inside one `FormControl` gives it. */
  id?: string
  /** The id of help text the trigger is described by, inside a form field. */
  hintId?: string
  value: string
  choices: readonly Choice[]
  onValueChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next: string | null) => {
        if (next !== null) onValueChange(next)
      }}
    >
      {id === undefined ? (
        <FieldTrigger choices={choices} hintId={hintId} />
      ) : (
        <ChoiceTrigger id={id} choices={choices} />
      )}
      <SelectContent>
        {choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            <ChoiceLabel choice={choice} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
