/**
 * @file Reading a categorisation rule against a merchant. A rule's pattern
 * is matched without regard to case, as text for a `contains` rule and as a
 * regular expression for a `regex` rule.
 */
import {
  FINANCE_RULE_PATTERN_MAX_LENGTH,
  RULE_PATTERN_INVALID_MESSAGE,
  RULE_REGEX_NOT_ALLOWED_MESSAGE,
  RULE_REGEX_UNSAFE_MESSAGE,
  type FinanceRulePatternType,
  type FinanceRuleSource,
} from '@/constants/finance.constants'

/**
 * What matching needs of a rule.
 */
export interface MatchableRule {
  pattern: string
  patternType: FinanceRulePatternType
}

/**
 * Compiled expressions, so a pass over many rows compiles each pattern once.
 */
const compiled = new Map<string, RegExp | null>()

/**
 * The case-insensitive expression for a pattern, or null when it is not valid.
 * @param pattern - The regular expression source.
 * @returns The expression, or null.
 */
function expressionFor(pattern: string): RegExp | null {
  const known = compiled.get(pattern)
  if (known !== undefined) return known
  let expression: RegExp | null
  try {
    expression = new RegExp(pattern, 'i')
  } catch {
    expression = null
  }
  compiled.set(pattern, expression)
  return expression
}

/**
 * Whether a rule matches a merchant. A regex is tried on the merchant and on
 * the merchant fenced with a space at each end, so a space-fenced word such
 * as ` AZN ` matches at either end while `^` still means the start.
 * @param rule - The rule.
 * @param merchant - The normalised merchant.
 * @returns True when the rule matches.
 */
export function isMatchingRule(rule: MatchableRule, merchant: string): boolean {
  if (rule.patternType === 'contains') {
    return merchant.toUpperCase().includes(rule.pattern.toUpperCase())
  }
  const expression = expressionFor(rule.pattern)
  if (expression === null) return false
  return expression.test(merchant) || expression.test(` ${merchant} `)
}

/**
 * A lookaround group, which the validator refuses.
 */
const LOOKAROUND = /\(\?<?[=!]/

/**
 * A backreference by number or name, which the validator refuses.
 */
const BACKREFERENCE = /\\[1-9]|\\k</

/**
 * One open group while scanning: whether a repeat or an alternation sits inside it.
 */
interface GroupScan {
  hasRepeat: boolean
  hasAlternation: boolean
}

/**
 * Whether the text at a position starts a repeat: `*`, `+`, `{n}`, `{n,}` or `{n,m}`.
 * @param pattern - The pattern.
 * @param at - The position.
 * @returns True when a quantifier starts there.
 */
function isRepeatAt(pattern: string, at: number): boolean {
  const char = pattern[at]
  if (char === '*' || char === '+') return true
  return char === '{' && /^\{\d+(?:,\d*)?\}/.test(pattern.slice(at))
}

/**
 * Whether a regular expression repeats a group that itself repeats or
 * branches, such as `(a+)+` or `(a|b)*`: the shapes that make a match take
 * exponential time.
 * @param pattern - The expression source.
 * @returns True when such a group is found.
 */
function hasNestedRepeat(pattern: string): boolean {
  const stack: GroupScan[] = []
  let isInClass = false
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at]
    if (char === '\\') {
      at += 1
    } else if (isInClass) {
      isInClass = char !== ']'
    } else if (char === '[') {
      isInClass = true
    } else if (char === '(') {
      stack.push({ hasRepeat: false, hasAlternation: false })
    } else if (char === '|') {
      const top = stack.at(-1)
      if (top) top.hasAlternation = true
    } else if (char === ')') {
      const closed = stack.pop()
      const isRepeated = isRepeatAt(pattern, at + 1)
      if (closed && isRepeated && (closed.hasRepeat || closed.hasAlternation)) return true
      const parent = stack.at(-1)
      if (parent && closed) {
        parent.hasRepeat ||= closed.hasRepeat || isRepeated
        parent.hasAlternation ||= closed.hasAlternation
      }
    } else if (isRepeatAt(pattern, at)) {
      const top = stack.at(-1)
      if (top) top.hasRepeat = true
    }
  }
  return false
}

/**
 * What is wrong with a rule pattern, if anything. Every write of a rule goes
 * through this: a pattern is at most 100 characters; a `contains` text is
 * otherwise accepted; a regular expression must compile and must not
 * hold a lookaround, a backreference or a repeated group that repeats or
 * branches inside, so no pattern can hang the matching of a household.
 * Only a seed rule may be a regular expression; a rule from a person or an
 * agent is refused unless it is `contains`. The regex checks stay as
 * defence in depth.
 * @param patternType - How the pattern is read.
 * @param pattern - The pattern as typed.
 * @param source - Who is writing the rule.
 * @returns A message a person can act on, or null when the pattern is fine.
 */
export function rulePatternProblem(
  patternType: FinanceRulePatternType,
  pattern: string,
  source: FinanceRuleSource
): string | null {
  if (pattern.trim() === '' || pattern.length > FINANCE_RULE_PATTERN_MAX_LENGTH) {
    return RULE_PATTERN_INVALID_MESSAGE
  }
  if (patternType === 'contains') return null
  if (source !== 'seed') return RULE_REGEX_NOT_ALLOWED_MESSAGE
  if (LOOKAROUND.test(pattern) || BACKREFERENCE.test(pattern) || hasNestedRepeat(pattern)) {
    return RULE_REGEX_UNSAFE_MESSAGE
  }
  return expressionFor(pattern) === null ? RULE_REGEX_UNSAFE_MESSAGE : null
}
