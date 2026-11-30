import { IconUpload } from '@tabler/icons-react'
import { Link } from '@tanstack/react-router'
import { useId, useRef, useState, type DragEvent } from 'react'
import { ChoiceSelect, type Choice } from '@/components/features/finance/choice-select'
import { Note } from '@/components/shared/note'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import {
  HOLDINGS_FORMATS,
  STATEMENT_UPLOAD_MAX_BYTES,
  XLSX_CONTENT_TYPE,
} from '@/constants/finance'
import { messageFrom } from '@/lib/api-error'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useUploadStatement } from '@/queries/finance-statements.queries'
import type { FinanceAccount } from '@/types/finance.types'

/** Whether `file` is a PDF, by its type or, when the browser gave none, its name. */
function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || (file.type === '' && /\.pdf$/i.test(file.name))
}

/** Whether `file` is an `.xlsx` workbook, by its type or, when the browser gave none, its name. */
function isXlsx(file: File): boolean {
  return (
    file.type === XLSX_CONTENT_TYPE ||
    ((file.type === '' || file.type === 'application/octet-stream') && /\.xlsx$/i.test(file.name))
  )
}

/**
 * Whether the account reads holdings exports: decided by its statement
 * format, as the API decides, not by its kind.
 * @param account - The account.
 */
function takesHoldings(account: FinanceAccount | undefined): boolean {
  return HOLDINGS_FORMATS.some((format) => format === account?.statementFormat)
}

/**
 * Whether the account takes this file: an `.xlsx` holdings export for a
 * holdings account, a PDF for any other.
 * @param file - The chosen file.
 * @param account - The account it goes to.
 */
function isAcceptedFile(file: File, account: FinanceAccount | undefined): boolean {
  return takesHoldings(account) ? isXlsx(file) : isPdf(file)
}

/**
 * Why a file is not sent, or null when it may be.
 * @param file - The chosen file.
 * @param account - The account it goes to.
 * @returns The refusal's words, or null.
 */
function refusalFor(file: File, account: FinanceAccount | undefined): string | null {
  if (!isAcceptedFile(file, account)) {
    return takesHoldings(account)
      ? 'This account takes Zerodha holdings exports (.xlsx), not PDF statements.'
      : 'Only PDF files can be uploaded.'
  }
  if (file.size > STATEMENT_UPLOAD_MAX_BYTES) return 'This file is over 15 MB.'
  if (file.size === 0) return 'This file is empty.'
  return null
}

/**
 * Uploads statement PDFs, or a holdings export (`.xlsx`) for a holdings account, to one account. A real file input (several PDFs at
 * once) is the control; the dashed area around it also takes a drop. Files go
 * one after the other, since the API limits writes, and each is answered on
 * its own: a new statement and a duplicate ("Already imported") raise toasts,
 * and a file that is refused or fails is listed under the control with the
 * reason, so one bad file never stops the rest.
 */
export function StatementUpload({
  slug,
  accounts,
}: {
  slug: string
  accounts: readonly FinanceAccount[]
}) {
  const upload = useUploadStatement(slug)
  const inputId = useId()
  const accountId = useId()
  const [chosen, setChosen] = useState<string | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  /** Set for the length of a batch, so a drop or a second choice cannot start another beside it. */
  const busy = useRef(false)
  const [isOver, setIsOver] = useState(false)
  const target = chosen !== null && accounts.some((a) => a.id === chosen) ? chosen : accounts[0]?.id

  const choices: Choice[] = accounts.map((account) => ({
    value: account.id,
    label: `${account.name} ••••${account.numberMask}`,
  }))
  const account = accounts.find((a) => a.id === target)
  const holdings = takesHoldings(account)

  /** Sends each file in turn, then reports what could not be sent. */
  const send = async (files: File[]) => {
    if (target === undefined || files.length === 0 || busy.current) return
    busy.current = true
    const failed: string[] = []
    try {
      for (const [index, file] of files.entries()) {
        setProgress(`Uploading ${file.name} (${index + 1} of ${files.length})…`)
        const refusal = refusalFor(file, account)
        if (refusal !== null) {
          failed.push(`${file.name}: ${refusal}`)
          continue
        }
        try {
          const statement = await upload.mutateAsync({ accountId: target, file })
          if (statement.duplicate) toast.warning('Already imported', { description: file.name })
          else toast.success(`${file.name} uploaded.`, { description: 'We are reading it now.' })
        } catch (error) {
          failed.push(`${file.name}: ${messageFrom(error)}`)
        }
      }
    } finally {
      busy.current = false
    }
    setProgress(null)
    setProblems(failed)
  }

  /** Sends the files dropped on the area. */
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsOver(false)
    void send([...event.dataTransfer.files])
  }

  if (accounts.length === 0) {
    return (
      <Note tone="info">
        Add an account before you upload a statement.{' '}
        <Link
          to="/tenants/$slug/finance/accounts"
          params={{ slug }}
          className="underline underline-offset-4"
        >
          Add an account
        </Link>
      </Note>
    )
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-2 sm:max-w-sm">
        <Label htmlFor={accountId}>Account</Label>
        <ChoiceSelect
          id={accountId}
          value={target ?? ''}
          choices={choices}
          onValueChange={setChosen}
        />
        {account && !account.hasPassword && (
          <p className="text-sm text-muted-foreground">
            No statement password is saved for this account. A locked PDF will wait for one.
          </p>
        )}
      </div>
      <div
        onDragOver={(event) => {
          event.preventDefault()
          setIsOver(true)
        }}
        onDragLeave={() => setIsOver(false)}
        onDrop={onDrop}
        className={cn(
          'grid justify-items-center gap-2 rounded-md border border-dashed p-6 text-center text-sm',
          isOver && 'border-primary bg-muted/50'
        )}
      >
        <IconUpload aria-hidden="true" className="size-5 text-muted-foreground" />
        <Label htmlFor={inputId}>{holdings ? 'Holdings export' : 'Statement PDFs'}</Label>
        <input
          id={inputId}
          type="file"
          accept={holdings ? `.xlsx,${XLSX_CONTENT_TYPE}` : 'application/pdf'}
          multiple
          disabled={progress !== null}
          className="max-w-full text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5 file:text-sm file:font-medium"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            void send(files)
          }}
        />
        <p className="text-muted-foreground">
          {holdings
            ? 'Zerodha Console → Portfolio → Holdings → Download (XLSX)'
            : 'Choose PDFs, or drop them here. Up to 15 MB each.'}
        </p>
        {holdings && (
          <p className="text-muted-foreground">Choose the file, or drop it here. Up to 15 MB.</p>
        )}
      </div>
      <div role="status" aria-live="polite" className="grid gap-1 text-sm">
        {progress !== null && (
          <p className="flex items-center gap-2">
            <Spinner aria-hidden="true" />
            {progress}
          </p>
        )}
      </div>
      {problems.length > 0 && (
        <Note tone="warning" title="Not uploaded">
          <ul className="list-disc pl-4">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Note>
      )}
    </div>
  )
}
