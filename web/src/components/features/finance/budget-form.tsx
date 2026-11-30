import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { ChoiceSelect, type Choice } from '@/components/features/finance/choice-select'
import { BusyButton } from '@/components/shared/busy-button'
import { Pii } from '@/components/shared/pii'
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
import { categoryChoices, minorToRupees, rupeesToMinor } from '@/lib/finance-budgets'
import { formatInr } from '@/lib/finance-format'
import { toast } from '@/lib/toast'
import {
  budgetAverageQueryOptions,
  useCreateBudget,
  useDeleteBudget,
  useUpdateBudget,
  type UpdateBudgetBody,
} from '@/queries/finance-budgets.queries'
import {
  BUDGET_DEFAULT_WARN_PCT,
  budgetFormSchema,
  EVERYONE_VALUE,
} from '@/schemas/finance-budgets.schemas'
import type { Budget, FinanceCategory, FinanceMember } from '@/types/finance.types'

/** The form inside the sheet: a new budget, or the amount and warning of one. */
function BudgetForm({
  slug,
  month,
  budget,
  categories,
  members,
  onDone,
}: {
  slug: string
  /** The month on screen, `YYYY-MM`: a new budget's average is of the three months before it. */
  month: string
  /** The budget being edited; a new one when absent. */
  budget: Budget | null
  categories: readonly FinanceCategory[]
  members: readonly FinanceMember[]
  onDone: () => void
}) {
  const create = useCreateBudget(slug)
  const update = useUpdateBudget(slug)
  const remove = useDeleteBudget(slug)
  const serverErrors = useServerErrors()
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  /** The average of the chosen category and person, for a new budget; null until read. */
  const [average, setAverage] = useState<number | null>(null)
  /** Set once the person types an amount: an average never replaces a typed value. */
  const typedAmount = useRef(false)
  const choices = categoryChoices(categories)
  const personChoices: Choice[] = [
    { value: EVERYONE_VALUE, label: 'Everyone' },
    ...members.map((member) => ({ value: member.id, label: member.displayName, sensitive: true })),
  ]
  const form = useForm({
    defaultValues: {
      categoryId: budget?.categoryId ?? '',
      memberId: budget?.memberId ?? EVERYONE_VALUE,
      amount: budget === null ? '' : minorToRupees(budget.amountMinor),
      warnPct: String(budget?.warnPct ?? BUDGET_DEFAULT_WARN_PCT),
    },
    validators: { onSubmit: budgetFormSchema },
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      const amountMinor = rupeesToMinor(value.amount)
      if (amountMinor === null) return
      const warnPct = Number(value.warnPct)
      try {
        if (budget === null) {
          await create.mutateAsync({
            categoryId: value.categoryId,
            memberId: value.memberId === EVERYONE_VALUE ? null : value.memberId,
            amountMinor,
            warnPct,
          })
          toast.success('Budget added.')
        } else {
          const body: UpdateBudgetBody = {}
          if (amountMinor !== budget.amountMinor) body.amountMinor = amountMinor
          if (warnPct !== budget.warnPct) body.warnPct = warnPct
          if (Object.keys(body).length === 0) {
            serverErrors.setFormErrors(['Change a field before saving.'])
            return
          }
          await update.mutateAsync({ id: budget.id, body })
          toast.success('Budget saved.')
        }
        onDone()
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  /**
   * Reads the chosen category and person's three-month average and puts it in
   * the amount, unless the person typed one. A late answer for an earlier
   * choice is dropped.
   */
  async function prefillAverage() {
    const { categoryId, memberId } = form.state.values
    if (budget !== null || categoryId === '') return
    const member = memberId === EVERYONE_VALUE ? null : memberId
    try {
      const { threeMonthAverageMinor } = await queryClient.fetchQuery(
        budgetAverageQueryOptions(slug, categoryId, member, month)
      )
      const now = form.state.values
      if (now.categoryId !== categoryId || now.memberId !== memberId) return
      setAverage(threeMonthAverageMinor)
      if (!typedAmount.current) {
        form.setFieldValue(
          'amount',
          threeMonthAverageMinor > 0 ? minorToRupees(threeMonthAverageMinor) : ''
        )
      }
    } catch {
      setAverage(null)
    }
  }

  /** Removes the budget after the second click. */
  async function deleteBudget() {
    if (budget === null) return
    if (!confirming) {
      setConfirming(true)
      return
    }
    try {
      await remove.mutateAsync(budget.id)
      toast.success('Budget deleted.')
      onDone()
    } catch (error) {
      serverErrors.capture(error)
    }
  }

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4 p-4">
      {budget === null ? (
        <>
          <FormField form={form} name="categoryId">
            {(field) => (
              <FormItem>
                <FormLabel>Category</FormLabel>
                <ChoiceSelect
                  value={fieldValue(field.state.value)}
                  choices={choices}
                  onValueChange={(next) => {
                    field.handleChange(next)
                    serverErrors.clearField('categoryId')
                    void prefillAverage()
                  }}
                />
                <FormDescription>
                  A parent category counts its children’s spending too.
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          </FormField>
          <FormField form={form} name="memberId">
            {(field) => (
              <FormItem>
                <FormLabel>Person</FormLabel>
                <ChoiceSelect
                  value={fieldValue(field.state.value)}
                  choices={personChoices}
                  onValueChange={(next) => {
                    field.handleChange(next)
                    serverErrors.clearField('memberId')
                    void prefillAverage()
                  }}
                />
                <FormMessage />
              </FormItem>
            )}
          </FormField>
        </>
      ) : (
        <p className="min-w-0 text-sm wrap-break-word">
          {budget.categoryName}
          {budget.memberName !== null && (
            <>
              {' · '}
              <Pii>{budget.memberName}</Pii>
            </>
          )}
        </p>
      )}
      <FormField form={form} name="amount">
        {(field) => (
          <FormItem>
            <FormLabel>Monthly amount (₹)</FormLabel>
            <FormControl>
              <Input
                inputMode="decimal"
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  typedAmount.current = true
                  field.handleChange(event.target.value)
                  serverErrors.clearField('amountMinor')
                }}
              />
            </FormControl>
            {budget === null && average !== null && average > 0 && (
              <FormDescription>
                The last three months averaged {formatInr(average)}.
              </FormDescription>
            )}
            {budget !== null && budget.threeMonthAverageMinor > 0 && (
              <FormDescription>
                The last three months averaged {formatInr(budget.threeMonthAverageMinor)}.{' '}
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0"
                  onClick={() => field.handleChange(minorToRupees(budget.threeMonthAverageMinor))}
                >
                  Use the average
                </Button>
              </FormDescription>
            )}
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="warnPct">
        {(field) => (
          <FormItem>
            <FormLabel>Warn at (%)</FormLabel>
            <FormControl>
              <Input
                inputMode="numeric"
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value)
                  serverErrors.clearField('warnPct')
                }}
              />
            </FormControl>
            <FormDescription>
              Everyone is told when spending reaches this share, and again at the full amount.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormError />
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={create.isPending || update.isPending} busyLabel="Saving…">
          {budget === null ? 'Add budget' : 'Save changes'}
        </BusyButton>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        {budget !== null && (
          <BusyButton
            type="button"
            variant="destructive"
            busy={remove.isPending}
            busyLabel="Deleting…"
            onClick={() => void deleteBudget()}
          >
            {confirming ? 'Confirm delete' : 'Delete'}
          </BusyButton>
        )}
      </div>
    </Form>
  )
}

/**
 * The sheet to add a budget, or to change one's amount and warning.
 */
export function BudgetSheet({
  slug,
  month,
  target,
  categories,
  members,
  onClose,
}: {
  slug: string
  /** The month on screen, `YYYY-MM`. */
  month: string
  /** `'new'` to add, a budget to edit it; the sheet is closed for `null`. */
  target: Budget | 'new' | null
  categories: readonly FinanceCategory[]
  members: readonly FinanceMember[]
  onClose: () => void
}) {
  const budget = target === 'new' ? null : target
  return (
    <Sheet open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>{target === 'new' ? 'Add budget' : 'Edit budget'}</SheetTitle>
          <SheetDescription>
            A monthly limit on a spend category, for everyone or one person.
          </SheetDescription>
        </SheetHeader>
        {target !== null && (
          <BudgetForm
            key={budget?.id ?? 'new'}
            slug={slug}
            month={month}
            budget={budget}
            categories={categories}
            members={members}
            onDone={onClose}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
