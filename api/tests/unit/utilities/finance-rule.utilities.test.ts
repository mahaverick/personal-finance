/**
 * @file Rule matching and the seed rules: a contains rule ignores case, a
 * regex rule reads the merchant the way the prototype read the description
 * (so a space-fenced word still matches at either end), and the seed list
 * puts the sample merchants in their categories.
 */
import { describe, expect, it } from 'vite-plus/test'
import { DEFAULT_CATEGORIES } from '@/data/finance-default-categories'
import { DEFAULT_RULES } from '@/data/finance-default-rules'
import { isMatchingRule, rulePatternProblem } from '@/utilities/finance-rule.utilities'
import { normaliseMerchant } from '@/utilities/finance-transaction.utilities'

/**
 * The category the first seed rule that matches a narration names.
 * @param narration - A line's description.
 * @returns The category name, or undefined.
 */
function seedCategoryOf(narration: string): string | undefined {
  const merchant = normaliseMerchant(narration)
  return DEFAULT_RULES.find((rule) => isMatchingRule(rule, merchant))?.category
}

describe('isMatchingRule', () => {
  it('matches a contains rule without regard to case', () => {
    expect(isMatchingRule({ pattern: 'swiggy', patternType: 'contains' }, 'SWIGGY LIMITED')).toBe(
      true
    )
    expect(isMatchingRule({ pattern: 'zepto', patternType: 'contains' }, 'SWIGGY LIMITED')).toBe(
      false
    )
  })

  it('treats a contains pattern as text, not a regex', () => {
    expect(isMatchingRule({ pattern: 'A.B', patternType: 'contains' }, 'AXB')).toBe(false)
  })

  it('matches a regex rule at the ends of the merchant', () => {
    const rule = { pattern: ' AZN ', patternType: 'regex' } as const
    expect(isMatchingRule(rule, 'EC RENTBAKU AZN')).toBe(true)
    expect(isMatchingRule(rule, 'AZN HOTEL')).toBe(true)
    expect(isMatchingRule(rule, 'AZNX')).toBe(false)
  })

  it('keeps a start anchor meaning the start of the merchant', () => {
    const rule = { pattern: '^IGST', patternType: 'regex' } as const
    expect(isMatchingRule(rule, 'IGST 18 PERCENT')).toBe(true)
    expect(isMatchingRule(rule, 'PAID IGST')).toBe(false)
  })

  it('does not match when a regex is invalid', () => {
    expect(isMatchingRule({ pattern: '(', patternType: 'regex' }, 'ANYTHING')).toBe(false)
  })
})

describe('the seed rules', () => {
  it('name only seeded categories', () => {
    const names = new Set(DEFAULT_CATEGORIES.map((category) => category.name))
    for (const rule of DEFAULT_RULES) expect(names.has(rule.category)).toBe(true)
  })

  it.each([
    ['Swiggy LimitedBangalore', 'Food delivery'],
    ['EC RENTBAKU AZN', 'Travel'],
    ['HINDUSTAN PETROLEUM', 'Fuel'],
    ['ATW-4437XXXXXXXX1234-S1ABC', 'Cash withdrawal'],
    ['ZERODHA BROKING', 'Investments'],
    ['INDIANCLEARINGCORP', 'Investments'],
    ['LOANCOLLECTION ACME', 'Loan EMI'],
    ['EMI-1234567890', 'Loan EMI'],
    ['IGST-CGST AT 18', 'Interest, fees & GST'],
  ])('put %s in %s', (narration, category) => {
    expect(seedCategoryOf(narration)).toBe(category)
  })

  it('leave an unknown merchant uncategorised', () => {
    expect(seedCategoryOf('A SHOP NOBODY KNOWS')).toBeUndefined()
  })
})

describe('the seed rules on look-alike merchants', () => {
  it.each(['EMIRATES AIRLINE', 'PREMIUM FOODS', 'CHATW STORE', 'ATWOOD CAFE'])(
    'keep %s out of Loan EMI and Cash withdrawal',
    (narration) => {
      const category = seedCategoryOf(narration)
      expect(category).not.toBe('Loan EMI')
      expect(category).not.toBe('Cash withdrawal')
    }
  )
})

/**
 * Split a pattern at its top-level `|`, leaving a group's own alternatives whole.
 * @param pattern - The regex source.
 * @returns The top-level alternatives.
 */
function topLevelAlternatives(pattern: string): string[] {
  const parts: string[] = ['']
  let depth = 0
  for (const char of pattern) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === '|' && depth === 0) parts.push('')
    else parts[parts.length - 1] += char
  }
  return parts
}

describe('rulePatternProblem', () => {
  it('accepts every seed rule', () => {
    // Seed patterns are trusted and longer than a person may type, so each alternative is checked.
    for (const rule of DEFAULT_RULES) {
      for (const alternative of topLevelAlternatives(rule.pattern)) {
        expect(rulePatternProblem(rule.patternType, alternative, 'seed')).toBeNull()
      }
    }
  })

  it('accepts a plain regex and a contains text kept as typed', () => {
    expect(rulePatternProblem('regex', String.raw`^SWIGGY\b|ZOMATO`, 'seed')).toBeNull()
    expect(rulePatternProblem('contains', 'any (text) a+ [here]', 'seed')).toBeNull()
  })

  it.each([
    '(a+)+$',
    '(a*)*',
    '(ab+)*c',
    '(a|b)+',
    '(a{2,})+',
    '(.*a){20}',
    '(a+){5}',
    '(a|b){3}',
    '(ab*){2,4}',
    String.raw`(\w+\s?)+`,
  ])('rejects the nested repeat %s', (pattern) => {
    expect(rulePatternProblem('regex', pattern, 'seed')).not.toBeNull()
  })

  it.each([String.raw`(a)\1`, String.raw`(?<x>a)\k<x>`, '(?=a)b', '(?!a)b', '(?<=a)b', '(?<!a)b'])(
    'rejects the backreference or lookaround %s',
    (pattern) => {
      expect(rulePatternProblem('regex', pattern, 'seed')).not.toBeNull()
    }
  )

  it('rejects a regex that does not compile', () => {
    expect(rulePatternProblem('regex', '(', 'seed')).not.toBeNull()
  })

  it('rejects an empty or over-long pattern of either type', () => {
    expect(rulePatternProblem('regex', '   ', 'seed')).not.toBeNull()
    expect(rulePatternProblem('regex', 'a'.repeat(101), 'seed')).not.toBeNull()
    expect(rulePatternProblem('contains', 'a'.repeat(101), 'seed')).not.toBeNull()
    expect(rulePatternProblem('contains', 'a'.repeat(100), 'seed')).toBeNull()
  })
})

describe('who may write a regex rule', () => {
  it.each(['user', 'agent'] as const)('refuses a regex from %s', (source) => {
    expect(rulePatternProblem('regex', 'SWIGGY', source)).toBe(
      'Rules match text, not patterns. Enter the words the merchant name contains.'
    )
  })

  it.each(['user', 'agent', 'seed'] as const)('accepts contains text from %s', (source) => {
    expect(rulePatternProblem('contains', 'SWIGGY', source)).toBeNull()
  })
})
