import { useForm } from '@tanstack/react-form'
import type { z } from 'zod'
import { BusyButton } from '@/components/shared/busy-button'
import { Pii } from '@/components/shared/pii'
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
import { Textarea } from '@/components/ui/textarea'
import { FINANCE_STATEMENT_NAMES_MAX } from '@/constants/finance'
import { useChangedFields } from '@/hooks/use-changed-fields'
import { fieldValue } from '@/hooks/use-form-field'
import { useServerErrors } from '@/hooks/use-server-errors'
import { toast } from '@/lib/toast'
import { PII_CLASS_NAME } from '@/observability/telemetry'
import { useUpdateFinanceMember } from '@/queries/finance-accounts.queries'
import { updateFinanceMemberSchema } from '@/schemas/finance.schemas'
import type { FinanceMember } from '@/types/finance.types'

/**
 * One person's name and the names their statements print, which is how an
 * import tells whose a transaction is. One name per line; each is saved
 * upper-case with its spaces collapsed, as banks print them. It sends only
 * what changed.
 */
export function MemberNamesForm({ slug, member }: { slug: string; member: FinanceMember }) {
  const update = useUpdateFinanceMember(slug)
  const serverErrors = useServerErrors()
  const loaded: z.input<typeof updateFinanceMemberSchema> = {
    displayName: member.displayName,
    statementNames: member.statementNames.join('\n'),
  }
  const fields = useChangedFields(
    updateFinanceMemberSchema,
    loaded,
    serverErrors,
    'Change a name before saving.'
  )

  const form = useForm({
    defaultValues: fields.baseline,
    validators: { onSubmit: fields.changes },
    listeners: fields.listeners,
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      try {
        const body = fields.changedBody(value)
        if (body === null) return
        await update.mutateAsync({ id: member.id, body })
        toast.success('Names saved.')
        fields.rebase(value)
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4">
      <FormField form={form} name="displayName">
        {(field) => (
          <FormItem>
            <FormLabel>Display name</FormLabel>
            <FormControl>
              <Input
                autoComplete="off"
                className={PII_CLASS_NAME}
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="statementNames">
        {(field) => (
          <FormItem>
            <FormLabel>Names on statements</FormLabel>
            <FormControl>
              <Textarea
                rows={2}
                className={PII_CLASS_NAME}
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            </FormControl>
            <FormDescription>
              One name per line, as the bank prints it, up to {FINANCE_STATEMENT_NAMES_MAX}.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormError />
      <div>
        <BusyButton type="submit" busy={update.isPending} busyLabel="Saving…">
          Save names
        </BusyButton>
      </div>
    </Form>
  )
}

/** A person's names for someone who may not change them: the same facts as read-only text. */
export function MemberNamesReadOnly({ member }: { member: FinanceMember }) {
  return (
    <div className="grid gap-1 text-sm">
      <p className="font-medium">
        <Pii>{member.displayName}</Pii>
      </p>
      {member.statementNames.length === 0 ? (
        <p className="text-muted-foreground">No names on statements yet.</p>
      ) : (
        <ul className="text-muted-foreground">
          {member.statementNames.map((name) => (
            <li key={name}>
              <Pii>{name}</Pii>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
