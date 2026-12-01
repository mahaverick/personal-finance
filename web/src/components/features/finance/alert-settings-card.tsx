import { useForm } from '@tanstack/react-form'
import { useId } from 'react'
import { BusyButton } from '@/components/shared/busy-button'
import { QueryState } from '@/components/shared/query-state'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import { Skeleton } from '@/components/ui/skeleton'
import { fieldValue } from '@/hooks/use-form-field'
import { useServerErrors } from '@/hooks/use-server-errors'
import { minorToRupees, rupeesToMinor } from '@/lib/finance-budgets'
import { formatInr } from '@/lib/finance-format'
import { toast } from '@/lib/toast'
import { useFinanceSettings, useUpdateFinanceSettings } from '@/queries/finance-settings.queries'
import {
  alertSettingsFormSchema,
  OVERDUE_DAYS_MAX,
  OVERDUE_DAYS_MIN,
} from '@/schemas/finance-settings.schemas'
import type { FinanceSettings, FinanceSettingsChanges } from '@/types/finance.types'

/** The form: three boxes, saving only the ones changed. */
function AlertSettingsForm({ slug, settings }: { slug: string; settings: FinanceSettings }) {
  const update = useUpdateFinanceSettings(slug)
  const serverErrors = useServerErrors()
  const form = useForm({
    defaultValues: {
      largeTransaction: minorToRupees(settings.largeTransactionMinor),
      newMerchant: minorToRupees(settings.newMerchantMinor),
      overdueDays: String(settings.statementOverdueDays),
    },
    validators: { onSubmit: alertSettingsFormSchema },
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      const large = rupeesToMinor(value.largeTransaction)
      const merchant = rupeesToMinor(value.newMerchant)
      if (large === null || merchant === null) return
      const body: FinanceSettingsChanges = {
        ...(large !== settings.largeTransactionMinor && { largeTransactionMinor: large }),
        ...(merchant !== settings.newMerchantMinor && { newMerchantMinor: merchant }),
        ...(Number(value.overdueDays) !== settings.statementOverdueDays && {
          statementOverdueDays: Number(value.overdueDays),
        }),
      }
      if (Object.keys(body).length === 0) {
        toast.warning('Change a value before saving.')
        return
      }
      try {
        await update.mutateAsync(body)
        toast.success('Alert settings saved.')
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4">
      <FormField form={form} name="largeTransaction">
        {(field) => (
          <FormItem>
            <FormLabel>Large payment (₹)</FormLabel>
            <FormControl>
              <Input
                inputMode="decimal"
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value)
                  serverErrors.clearField('largeTransactionMinor')
                }}
              />
            </FormControl>
            <FormDescription>A payment this size or more raises an alert.</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="newMerchant">
        {(field) => (
          <FormItem>
            <FormLabel>New merchant (₹)</FormLabel>
            <FormControl>
              <Input
                inputMode="decimal"
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value)
                  serverErrors.clearField('newMerchantMinor')
                }}
              />
            </FormControl>
            <FormDescription>
              A payment this size or more to a merchant not seen in a year raises a notice.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="overdueDays">
        {(field) => (
          <FormItem>
            <FormLabel>Statement overdue after (days)</FormLabel>
            <FormControl>
              <Input
                inputMode="numeric"
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(event) => {
                  field.handleChange(event.target.value)
                  serverErrors.clearField('statementOverdueDays')
                }}
              />
            </FormControl>
            <FormDescription>
              Days after a statement ends before the account counts as overdue, from{' '}
              {OVERDUE_DAYS_MIN} to {OVERDUE_DAYS_MAX}. Cards use their own rule.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormError />
      <div>
        <BusyButton type="submit" busy={update.isPending} busyLabel="Saving…">
          Save alert settings
        </BusyButton>
      </div>
    </Form>
  )
}

/** The thresholds as text, for someone who may not change them. */
function AlertSettingsReadOnly({ settings }: { settings: FinanceSettings }) {
  return (
    <dl className="grid gap-3 text-sm">
      <div>
        <dt className="font-medium">Large payment</dt>
        <dd className="text-muted-foreground">{formatInr(settings.largeTransactionMinor)}</dd>
      </div>
      <div>
        <dt className="font-medium">New merchant</dt>
        <dd className="text-muted-foreground">{formatInr(settings.newMerchantMinor)}</dd>
      </div>
      <div>
        <dt className="font-medium">Statement overdue after</dt>
        <dd className="text-muted-foreground">{settings.statementOverdueDays} days</dd>
      </div>
    </dl>
  )
}

/**
 * The household's alert thresholds: what counts as a large payment, what
 * counts as a new merchant worth a notice, and how late a statement may be.
 * Editors change them; a viewer reads them.
 */
export function AlertSettingsCard({ slug, canWrite }: { slug: string; canWrite: boolean }) {
  const settings = useFinanceSettings(slug)
  const titleId = useId()
  return (
    <Card role="region" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle>
          <h2 id={titleId}>Alert settings</h2>
        </CardTitle>
        <CardDescription>
          When the household is told about an unusual payment or a missing statement. Alerts already
          raised stay as they are; the next check uses these values.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState
          query={settings}
          name="Alert settings"
          skeleton={<Skeleton className="h-24 w-full" />}
        >
          {(data) =>
            canWrite ? (
              <AlertSettingsForm key={data.updatedAt} slug={slug} settings={data} />
            ) : (
              <AlertSettingsReadOnly settings={data} />
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  )
}
