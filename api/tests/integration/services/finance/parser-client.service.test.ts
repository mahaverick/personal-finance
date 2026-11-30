/**
 * @file The parser client against a fake parser on 127.0.0.1: it posts the
 * PDF as base64 with the password and expected layout, reads a checked
 * `ParseResult`, maps each contract error code to a rejection, and reads a
 * 500, an unknown answer, a dropped connection and a timeout as unavailable.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { parseStatement, type ParseResult } from '@/services/finance/parser-client.service'

/**
 * What the fake parser answers next, and what it last received.
 */
const fake: {
  answer: (response: ServerResponse) => void
  lastBody: unknown
} = { answer: () => {}, lastBody: undefined }

let server: Server
let baseUrl = ''

beforeAll(async () => {
  server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      fake.lastBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
      fake.answer(response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

/**
 * Answer the next request with a status and a JSON body.
 * @param status - The HTTP status.
 * @param body - The body, serialised as JSON (or sent as is when a string).
 */
function answerWith(status: number, body: unknown): void {
  fake.answer = (response) => {
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(typeof body === 'string' ? body : JSON.stringify(body))
  }
}

/**
 * A minimal synthetic savings result.
 */
const RESULT: ParseResult = {
  kind: 'statement',
  format: 'hdfc_savings',
  account_mask: '1234',
  period: { start: '2026-01-01', end: '2026-01-31' },
  summary: { opening_minor: 100, closing_minor: 80 },
  transactions: [
    {
      date: '2026-01-02',
      time: null,
      description: 'CORNER TEA',
      amount_minor: 20,
      direction: 'debit',
      reference: 'R1',
      balance_minor: 80,
      cardholder: null,
      is_international: false,
      line_no: 1,
    },
  ],
  reconciliation: { ok: true, checks: [] },
}

const REQUEST = {
  file: Buffer.from('%PDF-1.7 synthetic'),
  password: 'pass-word',
  expectedFormat: 'hdfc_savings',
}

describe('parseStatement', () => {
  it('posts the PDF as base64 with the password and layout, and reads the result', async () => {
    answerWith(200, RESULT)

    const outcome = await parseStatement(REQUEST, { baseUrl })

    expect(outcome).toEqual({ kind: 'parsed', result: RESULT })
    expect(fake.lastBody).toEqual({
      file_b64: REQUEST.file.toString('base64'),
      password: 'pass-word',
      expected_format: 'hdfc_savings',
    })
  })

  it('accepts an IDFC savings result', async () => {
    answerWith(200, { ...RESULT, format: 'idfc_savings' })

    const outcome = await parseStatement(REQUEST, { baseUrl })

    expect(outcome.kind).toBe('parsed')
  })

  it('reads an answer without kind as a statement', async () => {
    const { kind: _kind, ...withoutKind } = RESULT
    answerWith(200, withoutKind)

    const outcome = await parseStatement(REQUEST, { baseUrl })

    expect(outcome.kind === 'parsed' && outcome.result.kind).toBe('statement')
  })

  it('reads a holdings answer, and refuses one with a bad quantity', async () => {
    const totals = { invested_minor: 1, present_minor: 2, pnl_minor: 1 }
    const holdings = {
      kind: 'holdings',
      format: 'zerodha_holdings',
      account_ref: 'AB1234',
      as_of: '2026-11-20',
      summary: { equity: totals, mutual_funds: totals, total: totals },
      holdings: [
        {
          asset_class: 'equity',
          symbol: 'TESTCO',
          isin: 'INE000000001',
          sector: null,
          instrument_type: null,
          quantity: '10.5',
          quantity_available: '10',
          quantity_long_term: null,
          quantity_pledged_margin: '0',
          quantity_pledged_loan: '0',
          quantity_discrepant: '0',
          average_price_minor: 1,
          last_price_minor: 2,
          invested_minor: 1,
          present_minor: 2,
          pnl_minor: 1,
          line_no: 1,
        },
      ],
      reconciliation: { ok: true, checks: [], quantity_basis: 'held' },
    }
    answerWith(200, holdings)
    const good = await parseStatement(REQUEST, { baseUrl })
    answerWith(200, {
      ...holdings,
      holdings: [{ ...holdings.holdings[0], quantity: '1e3' }],
    })
    const bad = await parseStatement(REQUEST, { baseUrl })

    expect(good.kind === 'parsed' && good.result.kind).toBe('holdings')
    expect(bad).toEqual({ kind: 'rejected', code: 'invalid', status: 200 })
  })

  it('fills the optional line fields the parser may leave out', async () => {
    const [line] = RESULT.transactions
    answerWith(200, {
      ...RESULT,
      transactions: [
        { date: line?.date, description: 'X', amount_minor: 5, direction: 'credit', line_no: 1 },
      ],
    })

    const outcome = await parseStatement(REQUEST, { baseUrl })

    expect(
      outcome.kind === 'parsed' &&
        'transactions' in outcome.result &&
        outcome.result.transactions[0]
    ).toEqual({
      date: line?.date,
      time: null,
      description: 'X',
      amount_minor: 5,
      direction: 'credit',
      reference: null,
      balance_minor: null,
      cardholder: null,
      is_international: false,
      line_no: 1,
    })
  })

  it.each([
    [422, 'password_required'],
    [422, 'password_incorrect'],
    [422, 'unsupported_format'],
    [422, 'unreadable_pdf'],
    [422, 'too_many_pages'],
    [422, 'parse_timeout'],
    [413, 'file_too_large'],
  ] as const)('a %i %s is a rejection with that code', async (status, code) => {
    answerWith(status, { error: code })

    await expect(parseStatement(REQUEST, { baseUrl })).resolves.toEqual({
      kind: 'rejected',
      code,
      status,
    })
  })

  it('a 400, or a 200 that is not a ParseResult, is an invalid rejection', async () => {
    answerWith(400, { error: 'invalid_request' })
    await expect(parseStatement(REQUEST, { baseUrl })).resolves.toEqual({
      kind: 'rejected',
      code: 'invalid',
      status: 400,
    })

    answerWith(200, { ...RESULT, transactions: [{ amount_minor: -1 }] })
    await expect(parseStatement(REQUEST, { baseUrl })).resolves.toEqual({
      kind: 'rejected',
      code: 'invalid',
      status: 200,
    })
  })

  it.each([
    [500, { error: 'internal_error' }],
    [422, { error: 'no_such_code' }],
    [502, 'not json'],
  ] as const)('a %i answer is unavailable', async (status, body) => {
    answerWith(status, body)

    await expect(parseStatement(REQUEST, { baseUrl })).resolves.toEqual({
      kind: 'unavailable',
      reason: `status ${String(status)}`,
    })
  })

  it('a parser that does not answer in time is unavailable', async () => {
    fake.answer = () => {}

    await expect(parseStatement(REQUEST, { baseUrl, timeoutMs: 50 })).resolves.toEqual({
      kind: 'unavailable',
      reason: 'timeout',
    })
  })

  it('a dropped connection is unavailable', async () => {
    fake.answer = (response) => {
      response.socket?.destroy()
    }

    await expect(parseStatement(REQUEST, { baseUrl })).resolves.toEqual({
      kind: 'unavailable',
      reason: 'network',
    })
  })
})
