import { useForm } from '@tanstack/react-form'
import { BusyButton } from '@/components/shared/busy-button'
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
import { fieldValue } from '@/hooks/use-form-field'
import { useServerErrors } from '@/hooks/use-server-errors'
import { toast } from '@/lib/toast'
import { useSetAccountPassword } from '@/queries/finance-accounts.queries'
import { accountPasswordSchema } from '@/schemas/finance.schemas'
import type { FinanceAccount } from '@/types/finance.types'

/**
 * The statement password's form for one account. The field is write-only: the
 * API never returns a password, so the form has nothing to fill it with and
 * says only whether one is saved. A save clears the field. The password is
 * sent as typed (never trimmed), and `Remove password` sends `null`.
 */
export function AccountPasswordForm({ slug, account }: { slug: string; account: FinanceAccount }) {
  const setPassword = useSetAccountPassword(slug)
  const serverErrors = useServerErrors()

  const form = useForm({
    defaultValues: { password: '' },
    validators: { onSubmit: accountPasswordSchema },
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      try {
        const { password } = accountPasswordSchema.parse(value)
        await setPassword.mutateAsync({ id: account.id, password })
        toast.success('Statement password saved.')
        form.reset()
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  /** Removes the saved password by sending `null`. */
  const remove = async () => {
    serverErrors.reset()
    try {
      await setPassword.mutateAsync({ id: account.id, password: null })
      toast.success('Statement password removed.')
      form.reset()
    } catch (error) {
      serverErrors.capture(error)
    }
  }

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-3">
      <p className="text-sm">
        Password on file:{' '}
        <span className="font-medium">{account.hasPassword ? 'Saved' : 'Not saved'}</span>
      </p>
      <FormField form={form} name="password">
        {(field) => (
          <FormItem>
            <FormLabel>Statement password</FormLabel>
            <FormControl>
              <Input
                type="password"
                autoComplete="new-password"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            </FormControl>
            <FormDescription>
              {account.hasPassword
                ? 'Typing a new password replaces the saved one. It is never shown again.'
                : 'The password the bank set on this account’s statement PDFs. It is never shown again.'}
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormError />
      <div className="flex flex-wrap gap-2">
        <BusyButton type="submit" busy={setPassword.isPending} busyLabel="Saving…">
          Save password
        </BusyButton>
        {account.hasPassword && (
          <BusyButton
            type="button"
            variant="outline"
            busy={setPassword.isPending}
            busyLabel="Removing…"
            onClick={() => void remove()}
          >
            Remove password
          </BusyButton>
        )}
      </div>
    </Form>
  )
}
