import { useForm } from '@tanstack/react-form'
import { useId } from 'react'
import type { z } from 'zod'
import { ChoiceSelect, type Choice } from '@/components/features/finance/choice-select'
import { BusyButton } from '@/components/shared/busy-button'
import { Pii } from '@/components/shared/pii'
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { fieldValue } from '@/hooks/use-form-field'
import { useServerErrors } from '@/hooks/use-server-errors'
import { formatInr } from '@/lib/finance-format'
import { toast } from '@/lib/toast'
import { PII_CLASS_NAME } from '@/observability/telemetry'
import {
  useUpdateTransaction,
  type UpdateTransactionBody,
} from '@/queries/finance-transactions.queries'
import { editFinanceTransactionSchema, JOINT_VALUE, NONE_VALUE } from '@/schemas/finance.schemas'
import type { FinanceCategory, FinanceMember, FinanceTransaction } from '@/types/finance.types'

/** The edit's changes as the API takes them, or null when nothing changed. */
function bodyFor(
  transaction: FinanceTransaction,
  value: z.output<typeof editFinanceTransactionSchema>
): UpdateTransactionBody | null {
  const body: UpdateTransactionBody = {}
  const chosen = value.categoryId === NONE_VALUE ? undefined : value.categoryId
  const wantsRule = value.makeRule && chosen !== undefined
  if (chosen !== undefined && (chosen !== transaction.categoryId || wantsRule)) {
    body.categoryId = chosen
  }
  if (wantsRule) body.createRule = { pattern: transaction.merchant }
  const member = value.memberId === JOINT_VALUE ? null : value.memberId
  if (member !== transaction.memberId) body.memberId = member
  const note = value.note === '' ? null : value.note
  if (note !== transaction.note) body.note = note
  if (value.notTransfer && isTransfer(transaction)) body.notTransfer = true
  return Object.keys(body).length === 0 ? null : body
}

/** Whether the line is counted as a transfer, so a person may say it is not. */
function isTransfer(transaction: FinanceTransaction): boolean {
  return transaction.flags.includes('transfer')
}

/** The toast after a save: what the edit did beyond saving. */
function savedMessage(body: UpdateTransactionBody): string {
  if (body.notTransfer === true) return 'Saved. It counts as spending or income again.'
  return body.createRule === undefined ? 'Transaction saved.' : 'Saved, and the rule is on.'
}

/** The category select's choices; an uncategorised line may stay so. */
function categoryChoices(
  categories: readonly FinanceCategory[],
  transaction: FinanceTransaction
): Choice[] {
  return [
    ...(transaction.categoryId === null ? [{ value: NONE_VALUE, label: 'Uncategorised' }] : []),
    ...categories.map((category) => ({ value: category.id, label: category.name })),
  ]
}

/** The person select's choices: no one in particular, or one of the household's people. */
function memberChoices(members: readonly FinanceMember[]): Choice[] {
  return [
    { value: JOINT_VALUE, label: 'Joint' },
    ...members.map((member) => ({ value: member.id, label: member.displayName, sensitive: true })),
  ]
}

/** The form inside the sheet; mounted per transaction so its values start from that line. */
function TransactionEditForm({
  slug,
  transaction,
  categories,
  members,
  onDone,
}: {
  slug: string
  transaction: FinanceTransaction
  categories: readonly FinanceCategory[]
  members: readonly FinanceMember[]
  onDone: () => void
}) {
  const update = useUpdateTransaction(slug)
  const serverErrors = useServerErrors()
  const categoryHintId = useId()
  const notTransferHintId = useId()
  const defaultValues: z.input<typeof editFinanceTransactionSchema> = {
    categoryId: transaction.categoryId ?? NONE_VALUE,
    memberId: transaction.memberId ?? JOINT_VALUE,
    note: transaction.note ?? '',
    makeRule: false,
    notTransfer: false,
  }
  const form = useForm({
    defaultValues,
    validators: { onSubmit: editFinanceTransactionSchema },
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      const body = bodyFor(transaction, editFinanceTransactionSchema.parse(value))
      if (body === null) {
        serverErrors.setFormErrors(['Change a field before saving.'])
        return
      }
      try {
        await update.mutateAsync({ id: transaction.id, body })
        toast.success(savedMessage(body))
        onDone()
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4 p-4">
      <FormField form={form} name="categoryId">
        {(field) => (
          <FormItem>
            <FormLabel>Category</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={categoryChoices(categories, transaction)}
              hintId={categoryHintId}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('categoryId')
              }}
            />
            <FormDescription id={categoryHintId}>
              Choosing Transfers takes this line out of spending; a spend category on a transfer
              counts it as spending.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <form.Subscribe selector={(state) => state.values.categoryId}>
        {(categoryId) =>
          categoryId !== NONE_VALUE && (
            <FormField form={form} name="makeRule">
              {(field) => (
                <FormItem className="flex items-start gap-2">
                  <FormControl>
                    <Checkbox
                      checked={field.state.value === true}
                      onCheckedChange={(checked) => field.handleChange(checked)}
                    />
                  </FormControl>
                  <FormLabel className="font-normal">
                    Always categorise “<Pii>{transaction.merchant}</Pii>” like this
                  </FormLabel>
                </FormItem>
              )}
            </FormField>
          )
        }
      </form.Subscribe>
      {isTransfer(transaction) && (
        <FormField form={form} name="notTransfer">
          {(field) => (
            <FormItem className="flex items-start gap-2">
              <FormControl>
                <Checkbox
                  checked={field.state.value === true}
                  aria-describedby={notTransferHintId}
                  onCheckedChange={(checked) => field.handleChange(checked === true)}
                />
              </FormControl>
              <div className="grid gap-1">
                <FormLabel className="font-normal">Not a transfer</FormLabel>
                <FormDescription id={notTransferHintId}>
                  Splits this line from the one it was paired with. Both count as spending or income
                  again, and they are never paired again.
                </FormDescription>
              </div>
            </FormItem>
          )}
        </FormField>
      )}
      <FormField form={form} name="memberId">
        {(field) => (
          <FormItem>
            <FormLabel>Person</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={memberChoices(members)}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('memberId')
              }}
            />
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="note">
        {(field) => (
          <FormItem>
            <FormLabel>Note</FormLabel>
            <FormControl>
              <Textarea
                rows={3}
                className={PII_CLASS_NAME}
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormError />
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={update.isPending} busyLabel="Saving…">
          Save changes
        </BusyButton>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </Form>
  )
}

/**
 * The sheet to change one transaction's category, person and note. A category
 * can also become a rule for the merchant (a "contains" match), which files
 * other lines the same way. A transfer can be marked as not one, which splits
 * its pair for good. Only what changed is sent. The merchant, text and
 * note are masked, since they can name people.
 */
export function TransactionEditSheet({
  slug,
  transaction,
  categories,
  members,
  onClose,
}: {
  slug: string
  /** The line being edited; the sheet is closed for `null`. */
  transaction: FinanceTransaction | null
  categories: readonly FinanceCategory[]
  members: readonly FinanceMember[]
  onClose: () => void
}) {
  return (
    <Sheet open={transaction !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right">
        <SheetHeader>
          <SheetTitle>Edit transaction</SheetTitle>
          {transaction !== null && (
            <SheetDescription>
              <Pii>{transaction.merchant}</Pii>, {formatInr(transaction.amountMinor)} on{' '}
              {transaction.postedOn}
            </SheetDescription>
          )}
        </SheetHeader>
        {transaction !== null && (
          <TransactionEditForm
            key={transaction.id}
            slug={slug}
            transaction={transaction}
            categories={categories}
            members={members}
            onDone={onClose}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
