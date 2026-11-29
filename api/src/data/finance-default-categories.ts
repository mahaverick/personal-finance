/**
 * @file The categories every household starts with. Their names are the
 * product's vocabulary and the AI's answer list, so a rename changes what a
 * household sees and what the model is asked for.
 */
import type { FinanceCategoryKind } from '@/constants/finance.constants'

/**
 * The category every transfer-flagged line takes.
 */
export const TRANSFERS_CATEGORY = 'Transfers'

/**
 * The category a fee or interest charge takes.
 */
export const FEES_CATEGORY = 'Interest, fees & GST'

/**
 * The category an interest credit takes.
 */
export const INTEREST_INCOME_CATEGORY = 'Interest income'

/**
 * One seeded category.
 */
export interface DefaultCategory {
  name: string
  kind: FinanceCategoryKind
}

const SPEND_NAMES = [
  'Travel',
  'Software & cloud',
  'Bills & utilities',
  'Food delivery',
  'Groceries',
  'Dining out',
  'Shopping',
  'Fuel',
  'Car',
  'Rent',
  'Health insurance',
  'Medical',
  'Personal care',
  'Entertainment & subscriptions',
  FEES_CATEGORY,
  'Cash withdrawal',
  'Investments',
  'Loan EMI',
  'Other',
]

const INCOME_NAMES = ['Salary', INTEREST_INCOME_CATEGORY, 'Refunds', 'Other income']

/**
 * The seeded categories: spending, then income, then transfers.
 */
export const DEFAULT_CATEGORIES: readonly DefaultCategory[] = [
  ...SPEND_NAMES.map((name): DefaultCategory => ({ name, kind: 'spend' })),
  ...INCOME_NAMES.map((name): DefaultCategory => ({ name, kind: 'income' })),
  { name: TRANSFERS_CATEGORY, kind: 'transfer' },
]
