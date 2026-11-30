/**
 * @file The client of the internal statement parser (parser/README.md is the
 * contract). One call posts the PDF, its password and the expected layout,
 * and comes back as one of three outcomes: a checked `ParseResult`, a
 * rejection whose code decides the statement's status, or an
 * unavailability the import job retries. The request body holds the PDF and
 * password, so nothing here logs it, and an error never carries it.
 */
import { z } from 'zod'
import { getEnv } from '@/configs/env.config'
import {
  FINANCE_STATEMENT_FORMATS,
  HOLDING_ASSET_CLASSES,
  HOLDINGS_FORMATS,
  PARSER_DECISIVE_CODES,
  PARSER_REQUEST_TIMEOUT_MS,
  type ParserDecisiveCode,
} from '@/constants/finance.constants'

/**
 * One reconciliation check as the parser reports it, in paise.
 */
const checkSchema = z.object({
  name: z.string().min(1).max(64),
  expected_minor: z.number().int(),
  actual_minor: z.number().int(),
  difference_minor: z.number().int(),
})

/**
 * A time of day: `HH:MM`, optionally `:SS` and a fraction, each part in range.
 */
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/

/**
 * One parsed statement line. `amount_minor` is positive paise; `time` is
 * `HH:MM` or `HH:MM:SS` when the statement prints one.
 */
const transactionSchema = z.object({
  date: z.iso.date(),
  time: z.string().regex(TIME_PATTERN).nullable().default(null),
  description: z.string(),
  amount_minor: z.number().int().positive(),
  direction: z.enum(['debit', 'credit']),
  reference: z.string().nullable().default(null),
  balance_minor: z.number().int().nullable().default(null),
  cardholder: z.string().nullable().default(null),
  is_international: z.boolean().default(false),
  line_no: z.number().int(),
})

/**
 * One summary field: paise or a count, a date or label, or null.
 */
const summaryValueSchema = z.union([z.number().int(), z.string(), z.null()])

/**
 * The statement formats a PDF parse answers with: every format but the holdings exports.
 */
const statementResultSchema = z.object({
  // Absent in a statement answer from before holdings existed.
  kind: z.literal('statement').default('statement'),
  format: z.enum(FINANCE_STATEMENT_FORMATS).exclude(HOLDINGS_FORMATS),
  account_mask: z.string().max(32),
  period: z.object({ start: z.iso.date(), end: z.iso.date() }),
  summary: z.record(z.string(), summaryValueSchema),
  transactions: z.array(transactionSchema),
  reconciliation: z.object({ ok: z.boolean(), checks: z.array(checkSchema) }),
})

/**
 * A quantity as the parser serialises it: a non-negative decimal string.
 */
const quantitySchema = z.string().regex(/^\d+(\.\d+)?$/)

/**
 * One asset class's totals, in paise.
 */
const holdingsTotalsSchema = z.object({
  invested_minor: z.number().int(),
  present_minor: z.number().int(),
  pnl_minor: z.number().int(),
})

/**
 * One row of a holdings export.
 */
const holdingSchema = z.object({
  asset_class: z.enum(HOLDING_ASSET_CLASSES),
  symbol: z.string().min(1),
  isin: z.string().min(1).max(12),
  sector: z.string().nullable(),
  instrument_type: z.string().nullable(),
  quantity: quantitySchema,
  quantity_available: quantitySchema,
  quantity_long_term: quantitySchema.nullable(),
  quantity_pledged_margin: quantitySchema,
  quantity_pledged_loan: quantitySchema,
  quantity_discrepant: quantitySchema,
  average_price_minor: z.number().int(),
  last_price_minor: z.number().int(),
  invested_minor: z.number().int(),
  present_minor: z.number().int(),
  pnl_minor: z.number().int(),
  line_no: z.number().int(),
})

/**
 * The parser's answer to a holdings export.
 */
const holdingsResultSchema = z.object({
  kind: z.literal('holdings'),
  format: z.enum(HOLDINGS_FORMATS),
  account_ref: z.string().min(1).max(64),
  as_of: z.iso.date(),
  summary: z.object({
    equity: holdingsTotalsSchema,
    mutual_funds: holdingsTotalsSchema,
    total: holdingsTotalsSchema,
  }),
  holdings: z.array(holdingSchema),
  reconciliation: z.object({
    ok: z.boolean(),
    checks: z.array(checkSchema),
    quantity_basis: z.enum(['held', 'available']),
  }),
})

/**
 * The parser's 200 answer, checked before anything is stored.
 */
const parseResultSchema = z.discriminatedUnion('kind', [
  statementResultSchema,
  holdingsResultSchema,
])

/**
 * A parsed holdings export, as the parser returns it.
 */
export type HoldingsResult = z.infer<typeof holdingsResultSchema>

/**
 * A parsed statement, as the parser returns it.
 */
export type ParseResult = z.infer<typeof statementResultSchema>

/**
 * What the parser answers with: a statement or a holdings export.
 */
type ParserAnswer = z.infer<typeof parseResultSchema>

/**
 * One reconciliation check as the parser reports it.
 */
export type ParsedCheck = ParseResult['reconciliation']['checks'][number]

/**
 * What one parse request asks for.
 */
export interface ParseRequest {
  /**
   * The decrypted PDF.
   */
  file: Buffer
  /**
   * The statement password, or null when none is saved.
   */
  password: string | null
  /**
   * The layout the account's statements use, or null to let the parser detect it.
   */
  expectedFormat: string | null
}

/**
 * How one parse request ended:
 * - `parsed`: the checked result;
 * - `rejected`: an answer that will not change on a retry, its `code` one of
 *   the parser's decisive codes, or `invalid` for a request the parser
 *   refused (400) or a 200 that is not a `ParseResult`;
 * - `unavailable`: a 500, any other status, a network error or a timeout,
 *   which a retry can fix.
 */
export type ParseOutcome =
  | { kind: 'parsed'; result: ParserAnswer }
  | { kind: 'rejected'; code: ParserDecisiveCode | 'invalid'; status: number }
  | { kind: 'unavailable'; reason: string }

/**
 * The parser's error body.
 */
const errorBodySchema = z.object({ error: z.string() })

/**
 * The decisive code of an error answer, when its status and code are in the contract.
 * @param status - The HTTP status.
 * @param body - The parsed JSON body, or undefined.
 * @returns The code, or undefined for any other answer.
 */
function decisiveCode(status: number, body: unknown): ParserDecisiveCode | undefined {
  if (status !== 413 && status !== 422) return undefined
  const parsed = errorBodySchema.safeParse(body)
  if (!parsed.success) return undefined
  return PARSER_DECISIVE_CODES.find((code) => code === parsed.data.error)
}

/**
 * The response body as JSON, or undefined when it is not JSON. A body that
 * stops arriving (network, timeout) throws, so it reads as unavailable.
 * @param response - The answer.
 * @returns The value.
 */
async function jsonBody(response: Response): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/**
 * Post one statement to the parser.
 * @param request - The PDF, its password and the expected layout.
 * @param options - Overrides for tests: the parser's base URL (defaults to `PARSER_URL`) and the time limit (defaults to `PARSER_REQUEST_TIMEOUT_MS`).
 * @param options.baseUrl - The parser's base URL.
 * @param options.timeoutMs - How long to wait for the whole answer.
 * @returns How the request ended. It never throws.
 */
export async function parseStatement(
  request: ParseRequest,
  options: { baseUrl?: string; timeoutMs?: number } = {}
): Promise<ParseOutcome> {
  const baseUrl = options.baseUrl ?? getEnv().PARSER_URL
  const url = new URL('/parse', baseUrl)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_b64: request.file.toString('base64'),
        password: request.password,
        expected_format: request.expectedFormat,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? PARSER_REQUEST_TIMEOUT_MS),
    })
    const body = await jsonBody(response)
    if (response.status === 200) {
      const parsed = parseResultSchema.safeParse(body)
      return parsed.success
        ? { kind: 'parsed', result: parsed.data }
        : { kind: 'rejected', code: 'invalid', status: 200 }
    }
    if (response.status === 400) return { kind: 'rejected', code: 'invalid', status: 400 }
    const code = decisiveCode(response.status, body)
    if (code !== undefined) return { kind: 'rejected', code, status: response.status }
    return { kind: 'unavailable', reason: `status ${String(response.status)}` }
  } catch (error) {
    const name = error instanceof Error ? error.name : 'unknown'
    return { kind: 'unavailable', reason: name === 'TimeoutError' ? 'timeout' : 'network' }
  }
}
