/**
 * @file The AI categoriser with the Anthropic client stubbed: nothing is
 * sent when no key is set, the request body holds only merchant strings and
 * category names, and an answer is read as `{merchant, category, confidence}`
 * or dropped.
 */
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const state = vi.hoisted(() => ({
  apiKey: undefined as string | undefined,
  parse: vi.fn(),
  constructed: [] as unknown[],
}))

vi.mock('@anthropic-ai/sdk', () => ({
  default: class FakeAnthropic {
    messages = { parse: state.parse }
    constructor(options: unknown) {
      state.constructed.push(options)
    }
  },
}))

vi.mock('@/configs/env.config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configs/env.config')>()
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), ANTHROPIC_API_KEY: state.apiKey }),
  }
})

const { isAiCategorisationEnabled, suggestCategories } =
  await import('@/services/finance/ai-categoriser.service')

beforeEach(() => {
  state.apiKey = 'sk-test-key'
  state.parse.mockReset()
  state.constructed.length = 0
})

describe('isAiCategorisationEnabled', () => {
  it('is on only while a key is set', () => {
    expect(isAiCategorisationEnabled()).toBe(true)
    state.apiKey = undefined
    expect(isAiCategorisationEnabled()).toBe(false)
  })
})

describe('suggestCategories', () => {
  it('does not call the API when the key is unset', async () => {
    state.apiKey = undefined
    expect(await suggestCategories(['SWIGGY'], ['Food delivery'])).toEqual([])
    expect(state.parse).not.toHaveBeenCalled()
    expect(state.constructed).toHaveLength(0)
  })

  it('sends only merchants and category names', async () => {
    state.parse.mockResolvedValue({ parsed_output: { results: [] } })
    await suggestCategories(['CORNER CAFE', 'MYSTERY STORE'], ['Dining out', 'Other'])
    expect(state.parse).toHaveBeenCalledOnce()
    const body = JSON.stringify(state.parse.mock.calls[0]?.[0])
    expect(body).toContain('CORNER CAFE')
    expect(body).toContain('MYSTERY STORE')
    expect(body).toContain('Dining out')
    expect(body).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(body).not.toMatch(/amount|rupee|balance|account/i)
    expect(state.parse.mock.calls[0]?.[0]).toMatchObject({ model: 'claude-sonnet-5-5' })
  })

  it('returns the answers it can read', async () => {
    state.parse.mockResolvedValue({
      parsed_output: {
        results: [
          { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.9 },
          { merchant: 'MYSTERY STORE', category: 'Other', confidence: 0.4 },
        ],
      },
    })
    expect(
      await suggestCategories(['CORNER CAFE', 'MYSTERY STORE'], ['Dining out', 'Other'])
    ).toEqual([
      { merchant: 'CORNER CAFE', category: 'Dining out', confidence: 0.9 },
      { merchant: 'MYSTERY STORE', category: 'Other', confidence: 0.4 },
    ])
  })

  it('drops an answer for a merchant that was not asked about', async () => {
    state.parse.mockResolvedValue({
      parsed_output: { results: [{ merchant: 'INVENTED', category: 'Dining out', confidence: 1 }] },
    })
    expect(await suggestCategories(['CORNER CAFE'], ['Dining out'])).toEqual([])
  })

  it('returns nothing when the answer could not be parsed', async () => {
    state.parse.mockResolvedValue({ parsed_output: null })
    expect(await suggestCategories(['CORNER CAFE'], ['Dining out'])).toEqual([])
  })
})
