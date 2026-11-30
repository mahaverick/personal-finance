import { useForm } from '@tanstack/react-form'
import { useState } from 'react'
import { ChoiceSelect } from '@/components/features/finance/choice-select'
import { BusyButton } from '@/components/shared/busy-button'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { categoryChoices, minorToRupees, rupeesToMinor } from '@/lib/finance-budgets'
import { toast } from '@/lib/toast'
import {
  useCreateSpendTarget,
  useDeleteSpendTarget,
  useUpdateSpendTarget,
} from '@/queries/finance-budgets.queries'
import { spendTargetFormSchema } from '@/schemas/finance-budgets.schemas'
import type { FinanceAccount, FinanceCategory, SpendTarget } from '@/types/finance.types'

/** The form inside the sheet: a new target, or every field of one. */
function SpendTargetForm({
  slug,
  target,
  accounts,
  categories,
  onDone,
}: {
  slug: string
  target: SpendTarget | null
  accounts: readonly FinanceAccount[]
  categories: readonly FinanceCategory[]
  onDone: () => void
}) {
  const create = useCreateSpendTarget(slug)
  const update = useUpdateSpendTarget(slug)
  const remove = useDeleteSpendTarget(slug)
  const serverErrors = useServerErrors()
  const [confirming, setConfirming] = useState(false)
  const accountChoices = accounts
    .filter((account) => account.kind === 'credit_card' || account.kind === 'savings')
    .map((account) => ({ value: account.id, label: `${account.name} ··${account.numberMask}` }))
  const excludable = categoryChoices(categories)
  const form = useForm({
    defaultValues: {
      accountId: target?.accountId ?? '',
      name: target?.name ?? '',
      amount: target === null ? '' : minorToRupees(target.amountMinor),
      startsOn: target?.startsOn ?? '',
      endsOn: target?.endsOn ?? '',
      excludedCategoryIds: target?.excludedCategoryIds ?? ([] as string[]),
    },
    validators: { onSubmit: spendTargetFormSchema },
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      const amountMinor = rupeesToMinor(value.amount)
      if (amountMinor === null) return
      const body = {
        accountId: value.accountId,
        name: value.name.trim(),
        amountMinor,
        startsOn: value.startsOn,
        endsOn: value.endsOn,
        excludedCategoryIds: value.excludedCategoryIds,
      }
      try {
        if (target === null) {
          await create.mutateAsync(body)
          toast.success('Spend target added.')
        } else {
          await update.mutateAsync({ id: target.id, body })
          toast.success('Spend target saved.')
        }
        onDone()
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  /** Removes the target after the second click. */
  async function deleteTarget() {
    if (target === null) return
    if (!confirming) {
      setConfirming(true)
      return
    }
    try {
      await remove.mutateAsync(target.id)
      toast.success('Spend target deleted.')
      onDone()
    } catch (error) {
      serverErrors.capture(error)
    }
  }

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4 overflow-y-auto p-4">
      <FormField form={form} name="name">
        {(field) => (
          <FormItem>
            <FormLabel>Name</FormLabel>
            <FormControl>
              <Input
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value)
                  serverErrors.clearField('name')
                }}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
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
              }}
            />
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="amount">
        {(field) => (
          <FormItem>
            <FormLabel>Amount to spend (₹)</FormLabel>
            <FormControl>
              <Input
                inputMode="decimal"
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value)
                  serverErrors.clearField('amountMinor')
                }}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField form={form} name="startsOn">
          {(field) => (
            <FormItem>
              <FormLabel>Starts</FormLabel>
              <FormControl>
                <Input
                  type="date"
                  value={fieldValue(field.state.value)}
                  onBlur={field.handleBlur}
                  onChange={(event) => {
                    field.handleChange(event.target.value)
                    serverErrors.clearField('startsOn')
                  }}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        </FormField>
        <FormField form={form} name="endsOn">
          {(field) => (
            <FormItem>
              <FormLabel>Ends</FormLabel>
              <FormControl>
                <Input
                  type="date"
                  value={fieldValue(field.state.value)}
                  onBlur={field.handleBlur}
                  onChange={(event) => {
                    field.handleChange(event.target.value)
                    serverErrors.clearField('endsOn')
                  }}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        </FormField>
      </div>
      <FormField form={form} name="excludedCategoryIds">
        {(field) => (
          <FormItem>
            <FormLabel>Left out of the total</FormLabel>
            <FormDescription>
              Interest and fees are never counted. Tick categories that should not count either.
            </FormDescription>
            <ul className="grid max-h-48 gap-2 overflow-y-auto rounded-md border p-2">
              {excludable.map((choice) => {
                const ids = field.state.value as string[]
                return (
                  <li key={choice.value} className="flex min-w-0 items-start gap-2">
                    <Checkbox
                      id={`exclude-${choice.value}`}
                      checked={ids.includes(choice.value)}
                      onCheckedChange={(checked) =>
                        field.handleChange(
                          checked === true
                            ? [...ids, choice.value]
                            : ids.filter((id) => id !== choice.value)
                        )
                      }
                    />
                    <label
                      htmlFor={`exclude-${choice.value}`}
                      className="min-w-0 text-sm wrap-break-word"
                    >
                      {choice.label}
                    </label>
                  </li>
                )
              })}
            </ul>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormError />
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={create.isPending || update.isPending} busyLabel="Saving…">
          {target === null ? 'Add spend target' : 'Save changes'}
        </BusyButton>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        {target !== null && (
          <BusyButton
            type="button"
            variant="destructive"
            busy={remove.isPending}
            busyLabel="Deleting…"
            onClick={() => void deleteTarget()}
          >
            {confirming ? 'Confirm delete' : 'Delete'}
          </BusyButton>
        )}
      </div>
    </Form>
  )
}

/**
 * The sheet to add a spend target or change one.
 */
export function SpendTargetSheet({
  slug,
  target,
  accounts,
  categories,
  onClose,
}: {
  slug: string
  /** `'new'` to add, a target to edit it; the sheet is closed for `null`. */
  target: SpendTarget | 'new' | null
  accounts: readonly FinanceAccount[]
  categories: readonly FinanceCategory[]
  onClose: () => void
}) {
  const existing = target === 'new' ? null : target
  return (
    <Sheet open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>{target === 'new' ? 'Add spend target' : 'Edit spend target'}</SheetTitle>
          <SheetDescription>
            Spend a set amount on a card or account between two days, for example for a retention
            offer.
          </SheetDescription>
        </SheetHeader>
        {target !== null && (
          <SpendTargetForm
            key={existing?.id ?? 'new'}
            slug={slug}
            target={existing}
            accounts={accounts}
            categories={categories}
            onDone={onClose}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
