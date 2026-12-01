import { useForm } from '@tanstack/react-form'
import type { z } from 'zod'
import { ChoiceSelect, type Choice } from '@/components/features/finance/choice-select'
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
import { Switch } from '@/components/ui/switch'
import {
  FINANCE_ACCOUNT_KINDS,
  FINANCE_INSTITUTIONS,
  FINANCE_NUMBER_MASK_LENGTH,
  INSTITUTION_LABELS,
  KIND_LABELS,
  statementFormatFor,
} from '@/constants/finance'
import { useChangedFields } from '@/hooks/use-changed-fields'
import { fieldValue } from '@/hooks/use-form-field'
import { useServerErrors } from '@/hooks/use-server-errors'
import { toast } from '@/lib/toast'
import {
  useCreateFinanceAccount,
  useUpdateFinanceAccount,
} from '@/queries/finance-accounts.queries'
import {
  createFinanceAccountSchema,
  JOINT_VALUE,
  NONE_VALUE,
  updateFinanceAccountSchema,
} from '@/schemas/finance.schemas'
import type { FinanceAccount, FinanceMember } from '@/types/finance.types'

/** What the two forms offer beside their own fields. */
interface AccountFormProps {
  slug: string
  /** The household's people, for the owner select. */
  members: readonly FinanceMember[]
  /** The household's accounts, for the pays-from select. */
  accounts: readonly FinanceAccount[]
  /** Called once the account is saved, or when the reader cancels. */
  onDone: () => void
}

/** The owner select's choices: each person, or no one for a joint account. */
function ownerChoices(members: readonly FinanceMember[]): Choice[] {
  return [
    { value: JOINT_VALUE, label: 'Joint' },
    ...members.map((member) => ({ value: member.id, label: member.displayName, sensitive: true })),
  ]
}

/** The pays-from select's choices: no account, or one of the household's savings accounts. */
function paysFromChoices(accounts: readonly FinanceAccount[], self?: string): Choice[] {
  return [
    { value: NONE_VALUE, label: 'None' },
    ...accounts
      .filter((account) => account.kind === 'savings' && account.id !== self)
      .map((account) => ({
        value: account.id,
        label: `${account.name} ••••${account.numberMask}`,
      })),
  ]
}

/** The one list of fixed choices: a value of the API's and its label. */
function labelled<T extends string>(values: readonly T[], labels: Record<T, string>): Choice[] {
  return values.map((value) => ({ value, label: labels[value] }))
}

/**
 * The form to add an account. The statement format is not asked: it follows
 * from the institution and kind (an HDFC savings account or credit card has a
 * parser; every other account is tracked by hand). The pays-from select shows
 * for a credit card only, as the API allows. A 409 `ACCOUNT_EXISTS` lands at
 * form level with the API's own message.
 */
export function CreateAccountForm({ slug, members, accounts, onDone }: AccountFormProps) {
  const create = useCreateFinanceAccount(slug)
  const serverErrors = useServerErrors()

  const defaultValues: z.input<typeof createFinanceAccountSchema> = {
    institution: 'hdfc',
    kind: 'savings',
    name: '',
    numberMask: '',
    ownerMemberId: JOINT_VALUE,
    paysFromAccountId: NONE_VALUE,
  }

  const form = useForm({
    defaultValues,
    validators: { onSubmit: createFinanceAccountSchema },
    onSubmit: async ({ value }) => {
      serverErrors.reset()
      try {
        const parsed = createFinanceAccountSchema.parse(value)
        await create.mutateAsync({
          ...parsed,
          statementFormat: statementFormatFor(parsed.institution, parsed.kind),
          paysFromAccountId: parsed.kind === 'credit_card' ? parsed.paysFromAccountId : null,
        })
        toast.success('Account saved.')
        onDone()
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4 sm:grid-cols-2">
      <FormField form={form} name="institution">
        {(field) => (
          <FormItem>
            <FormLabel>Institution</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={labelled(FINANCE_INSTITUTIONS, INSTITUTION_LABELS)}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('institution')
              }}
            />
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="kind">
        {(field) => (
          <FormItem>
            <FormLabel>Type</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={labelled(FINANCE_ACCOUNT_KINDS, KIND_LABELS)}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('kind')
              }}
            />
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="name">
        {(field) => (
          <FormItem>
            <FormLabel>Name</FormLabel>
            <FormControl>
              <Input
                autoComplete="off"
                placeholder="Salary account"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="numberMask">
        {(field) => (
          <FormItem>
            <FormLabel>Last {FINANCE_NUMBER_MASK_LENGTH} digits</FormLabel>
            <FormControl>
              <Input
                autoComplete="off"
                inputMode="numeric"
                maxLength={FINANCE_NUMBER_MASK_LENGTH}
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="ownerMemberId">
        {(field) => (
          <FormItem>
            <FormLabel>Owner</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={ownerChoices(members)}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('ownerMemberId')
              }}
            />
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <form.Subscribe selector={(state) => state.values.kind}>
        {(kind) =>
          kind === 'credit_card' && (
            <FormField form={form} name="paysFromAccountId">
              {(field) => (
                <FormItem>
                  <FormLabel>Pays bills from</FormLabel>
                  <ChoiceSelect
                    value={fieldValue(field.state.value)}
                    choices={paysFromChoices(accounts)}
                    onValueChange={(next) => {
                      field.handleChange(next)
                      serverErrors.clearField('paysFromAccountId')
                    }}
                  />
                  <FormMessage />
                </FormItem>
              )}
            </FormField>
          )
        }
      </form.Subscribe>
      <div className="grid gap-2 sm:col-span-2">
        <FormError />
        <div className="flex flex-wrap gap-2">
          <BusyButton type="submit" busy={create.isPending} busyLabel="Saving…">
            Save account
          </BusyButton>
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </div>
    </Form>
  )
}

/** The kinds of account the statement-overdue reminder covers. */
const REMINDED_KINDS: readonly FinanceAccount['kind'][] = ['savings', 'credit_card']

/**
 * The form to change an account's name, owner, for a card the account that
 * pays it, and for a savings account or card whether its statements are
 * reminded. It sends only what changed; the institution, kind and number
 * identify the account, so they are not offered.
 */
export function EditAccountForm({
  slug,
  account,
  members,
  accounts,
  onDone,
}: AccountFormProps & { account: FinanceAccount }) {
  const update = useUpdateFinanceAccount(slug)
  const serverErrors = useServerErrors()
  const loaded: z.input<typeof updateFinanceAccountSchema> = {
    name: account.name,
    ownerMemberId: account.ownerMemberId ?? JOINT_VALUE,
    paysFromAccountId: account.paysFromAccountId ?? NONE_VALUE,
    statementRemindersEnabled: account.statementRemindersEnabled,
  }
  const fields = useChangedFields(
    updateFinanceAccountSchema,
    loaded,
    serverErrors,
    'Change a field before saving.'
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
        await update.mutateAsync({ id: account.id, body })
        toast.success('Account saved.')
        onDone()
      } catch (error) {
        serverErrors.capture(error)
      }
    },
  })

  return (
    <Form form={form} serverErrors={serverErrors} className="grid gap-4 sm:grid-cols-2">
      <FormField form={form} name="name">
        {(field) => (
          <FormItem>
            <FormLabel>Name</FormLabel>
            <FormControl>
              <Input
                autoComplete="off"
                value={fieldValue(field.state.value)}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      <FormField form={form} name="ownerMemberId">
        {(field) => (
          <FormItem>
            <FormLabel>Owner</FormLabel>
            <ChoiceSelect
              value={fieldValue(field.state.value)}
              choices={ownerChoices(members)}
              onValueChange={(next) => {
                field.handleChange(next)
                serverErrors.clearField('ownerMemberId')
              }}
            />
            <FormMessage />
          </FormItem>
        )}
      </FormField>
      {account.kind === 'credit_card' && (
        <FormField form={form} name="paysFromAccountId">
          {(field) => (
            <FormItem>
              <FormLabel>Pays bills from</FormLabel>
              <ChoiceSelect
                value={fieldValue(field.state.value)}
                choices={paysFromChoices(accounts, account.id)}
                onValueChange={(next) => {
                  field.handleChange(next)
                  serverErrors.clearField('paysFromAccountId')
                }}
              />
              <FormMessage />
            </FormItem>
          )}
        </FormField>
      )}
      {REMINDED_KINDS.includes(account.kind) && (
        <FormField form={form} name="statementRemindersEnabled">
          {(field) => (
            <FormItem className="sm:col-span-2">
              <div className="flex items-center justify-between gap-4">
                <div className="grid gap-1">
                  <FormLabel>Statement reminders</FormLabel>
                  <FormDescription>
                    Remind the household when this account’s statements fall behind.
                  </FormDescription>
                </div>
                <FormControl>
                  <Switch
                    checked={field.state.value === true}
                    onCheckedChange={(checked: boolean) => field.handleChange(checked)}
                  />
                </FormControl>
              </div>
              <FormMessage />
            </FormItem>
          )}
        </FormField>
      )}
      <div className="grid gap-2 sm:col-span-2">
        <FormError />
        <div className="flex flex-wrap gap-2">
          <BusyButton type="submit" busy={update.isPending} busyLabel="Saving…">
            Save changes
          </BusyButton>
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </div>
    </Form>
  )
}
