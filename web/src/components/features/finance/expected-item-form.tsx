import { useForm } from '@tanstack/react-form'
import { useRef } from 'react'
import { ChoiceSelect } from '@/components/features/finance/choice-select'
import { BusyButton } from '@/components/shared/busy-button'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { fieldValue } from '@/hooks/use-form-field'
import { useServerErrors } from '@/hooks/use-server-errors'
import { expectedItemBody, expectedItemFormValues, newItemStart } from '@/lib/finance-forecast'
import { toast } from '@/lib/toast'
import { useCreateExpectedItem, useUpdateExpectedItem } from '@/queries/finance-forecast.queries'
import { expectedItemFormSchema, SCHEDULE_KINDS } from '@/schemas/finance-forecast.schemas'
import type { ExpectedItem, FinanceAccount } from '@/types/finance.types'

const KIND_CHOICES = [
  { value: 'monthly', label: 'Every month' },
  { value: 'every_n_months', label: 'Every few months' },
  { value: 'yearly', label: 'Every year' },
  { value: 'once', label: 'Once' },
] satisfies { value: (typeof SCHEDULE_KINDS)[number]; label: string }[]

const DIRECTION_CHOICES = [
  { value: 'outflow', label: 'Going out' },
  { value: 'inflow', label: 'Coming in' },
]

const MONTH_CHOICES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
].map((label, index) => ({ value: String(index + 1), label }))

/** The names of the text fields of the form, to wire one input the same way each time. */
type TextField = 'name' | 'amount' | 'day' | 'n' | 'on' | 'startsOn' | 'endsOn'

/** The form inside the sheet: a new item, or every field of one. */
function ExpectedItemForm({
  slug,
  item,
  accounts,
  today,
  startOnByAccount,
  onDone,
}: {
  slug: string
  item: ExpectedItem | null
  accounts: readonly FinanceAccount[]
  today: string
  startOnByAccount: Readonly<Record<string, string>>
  onDone: () => void
}) {
  const create = useCreateExpectedItem(slug)
  const update = useUpdateExpectedItem(slug)
  const serverErrors = useServerErrors()
  const accountChoices = accounts
    .filter((account) => account.kind === 'savings')
    .map((account) => ({ value: account.id, label: `${account.name} ··${account.numberMask}` }))
  const firstStart = newItemStart(today, undefined)
  // The start last offered, so a start the person typed is never replaced.
  const offeredStart = useRef(firstStart)
  const form = useForm({
    defaultValues: expectedItemFormValues(item, firstStart),
    validators: { onSubmit: expectedItemFormSchema },
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      const body = expectedItemBody(value)
      if (body === null) return
      try {
        if (item === null) {
          await create.mutateAsync(body)
          toast.success('Expected item added.')
        } else {
          await update.mutateAsync({ id: item.id, body })
          toast.success('Expected item saved.')
        }
        onDone()
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  /** One text input of the form. */
  function textField(
    name: TextField,
    label: string,
    options: {
      type?: string
      inputMode?: 'decimal' | 'numeric'
      hint?: string
      serverName?: string
    } = {}
  ) {
    return (
      <FormField form={form} name={name}>
        {(field) => (
          <FormItem>
            <FormLabel>{label}</FormLabel>
            {options.hint !== undefined && <FormDescription>{options.hint}</FormDescription>}
            <FormControl>
              <Input
                type={options.type}
                inputMode={options.inputMode}
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value)
                  serverErrors.clearField(options.serverName ?? name)
                }}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
    )
  }

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4 overflow-y-auto p-4">
      {textField('name', 'Name')}
      <FormField form={form} name="accountId">
        {(field) => (
          <FormItem>
            <FormLabel>Account</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={accountChoices}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('accountId')
                // A new item starts on its account's last statement, unless the person chose a start.
                if (item === null && form.getFieldValue('startsOn') === offeredStart.current) {
                  offeredStart.current = newItemStart(today, startOnByAccount[next])
                  form.setFieldValue('startsOn', offeredStart.current)
                }
              }}
            />
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField form={form} name="direction">
          {(field) => (
            <FormItem>
              <FormLabel>Money</FormLabel>
              <ChoiceSelect
                value={fieldValue(field.state.value)}
                choices={DIRECTION_CHOICES}
                onValueChange={field.handleChange}
              />
              <FormMessage />
            </FormItem>
          )}
        </FormField>
        {textField('amount', 'Amount (₹)', { inputMode: 'decimal', serverName: 'amountMinor' })}
      </div>
      <FormField form={form} name="kind">
        {(field) => (
          <FormItem>
            <FormLabel>Repeats</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={KIND_CHOICES}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('schedule')
              }}
            />
            <FormMessage />
            {serverErrors.fieldErrors.schedule?.map((message) => (
              <p key={message} role="alert" className="text-sm text-destructive">
                {message}
              </p>
            ))}
          </FormItem>
        )}
      </FormField>
      <form.Subscribe selector={(state) => state.values.kind}>
        {(kind) => (
          <>
            {kind === 'every_n_months' &&
              textField('n', 'Every how many months', {
                inputMode: 'numeric',
                serverName: 'schedule',
              })}
            {kind === 'yearly' && (
              <FormField form={form} name="month">
                {(field) => (
                  <FormItem>
                    <FormLabel>Month</FormLabel>
                    <ChoiceSelect
                      value={fieldValue(field.state.value)}
                      choices={MONTH_CHOICES}
                      onValueChange={(next) => {
                        field.handleChange(next)
                        serverErrors.clearField('schedule')
                      }}
                    />
                    <FormMessage />
                  </FormItem>
                )}
              </FormField>
            )}
            {(kind === 'monthly' || kind === 'every_n_months' || kind === 'yearly') &&
              textField('day', kind === 'yearly' ? 'Day' : 'Day of the month', {
                inputMode: 'numeric',
                serverName: 'schedule',
                hint: 'A month without that day counts on its last day.',
              })}
            {kind === 'once' && textField('on', 'On', { type: 'date', serverName: 'schedule' })}
            {kind !== 'once' && (
              <div className="grid gap-4 sm:grid-cols-2">
                {textField(
                  'startsOn',
                  kind === 'every_n_months' ? 'First month (any day in it)' : 'Starts',
                  { type: 'date' }
                )}
                {textField('endsOn', 'Ends (optional)', { type: 'date' })}
              </div>
            )}
          </>
        )}
      </form.Subscribe>
      <FormError />
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={create.isPending || update.isPending} busyLabel="Saving…">
          {item === null ? 'Add expected item' : 'Save changes'}
        </BusyButton>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </Form>
  )
}

/** The sheet to add an expected item or change one. */
export function ExpectedItemSheet({
  slug,
  item,
  accounts,
  today,
  startOnByAccount,
  onClose,
}: {
  slug: string
  /** `'new'` to add, an item to edit it; the sheet is closed for `null`. */
  item: ExpectedItem | 'new' | null
  accounts: readonly FinanceAccount[]
  /** The day in India now; a new item offers the first of last month until an account is chosen. */
  today: string
  /** Each forecast account's balance date, the start a new item on it offers. */
  startOnByAccount: Readonly<Record<string, string>>
  onClose: () => void
}) {
  const existing = item === 'new' ? null : item
  return (
    <Sheet open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>{item === 'new' ? 'Add expected item' : 'Edit expected item'}</SheetTitle>
          <SheetDescription>
            Rent, a salary, a premium: money you know will move on a schedule. The forecast counts
            it from its start.
          </SheetDescription>
        </SheetHeader>
        {item !== null && (
          <ExpectedItemForm
            key={existing?.id ?? 'new'}
            slug={slug}
            item={existing}
            accounts={accounts}
            today={today}
            startOnByAccount={startOnByAccount}
            onDone={onClose}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
