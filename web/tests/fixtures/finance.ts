/**
 * @file Household finance fixtures, shaped like `presentFinanceMember`,
 * `presentFinanceAccount` and `presentFinanceStatement` in express.
 */
import type {
  BudgetsOverview,
  ExpectedItem,
  FinanceAccount,
  FinanceCategory,
  FinanceMember,
  FinanceStatement,
  FinanceSummary,
  FinanceTransaction,
  Forecast,
  ForecastDay,
  ForecastEvent,
  HoldingsView,
  SpendTargetsView,
} from '@/types/finance.types'

/** Ada, who owns the savings account. */
const MEMBER_ADA_ID = '80000000-0000-4000-8000-000000000001'
/** Cleo, who owns the card. */
const MEMBER_CLEO_ID = '80000000-0000-4000-8000-000000000002'
/** The HDFC savings account, with a password saved. */
export const ACCOUNT_SAVINGS_ID = '81000000-0000-4000-8000-000000000001'
/** The HDFC credit card, with no password saved. */
export const ACCOUNT_CARD_ID = '81000000-0000-4000-8000-000000000002'

const CREATED = '2026-11-01T00:00:00.000Z'

/** Two people. */
export const FINANCE_MEMBERS: FinanceMember[] = [
  {
    id: MEMBER_ADA_ID,
    userId: null,
    displayName: 'Ada Lovelace',
    statementNames: ['MS ADA LOVELACE'],
    createdAt: CREATED,
    updatedAt: CREATED,
  },
  {
    id: MEMBER_CLEO_ID,
    userId: null,
    displayName: 'Cleo Dane',
    statementNames: [],
    createdAt: CREATED,
    updatedAt: CREATED,
  },
]

/** A savings account with a password, and a card without one. */
export const FINANCE_ACCOUNTS: FinanceAccount[] = [
  {
    id: ACCOUNT_SAVINGS_ID,
    institution: 'hdfc',
    kind: 'savings',
    statementFormat: 'hdfc_savings',
    name: 'Salary account',
    numberMask: '1234',
    ownerMemberId: MEMBER_ADA_ID,
    paysFromAccountId: null,
    statementRemindersEnabled: true,
    hasPassword: true,
    createdAt: CREATED,
    updatedAt: CREATED,
  },
  {
    id: ACCOUNT_CARD_ID,
    institution: 'hdfc',
    kind: 'credit_card',
    statementFormat: 'hdfc_credit_card',
    name: 'Regalia',
    numberMask: '9876',
    ownerMemberId: null,
    paysFromAccountId: ACCOUNT_SAVINGS_ID,
    statementRemindersEnabled: true,
    hasPassword: false,
    createdAt: CREATED,
    updatedAt: CREATED,
  },
]

/**
 * One statement row.
 * @param id - The statement's id.
 * @param overrides - What differs from an imported statement of the savings account.
 */
export function testStatement(
  id: string,
  overrides: Partial<FinanceStatement> = {}
): FinanceStatement {
  return {
    id,
    accountId: ACCOUNT_SAVINGS_ID,
    uploadedByUserId: null,
    byteSize: 2048,
    status: 'imported',
    statusDetail: null,
    periodStart: '2026-10-01',
    periodEnd: '2026-10-31',
    importedCount: 12,
    superseded: false,
    createdAt: '2026-11-02T10:00:00.000Z',
    updatedAt: '2026-11-02T10:05:00.000Z',
    ...overrides,
  }
}

/** The statement ids the tests name. */
export const STATEMENT_IDS = {
  imported: '82000000-0000-4000-8000-000000000001',
  password: '82000000-0000-4000-8000-000000000002',
  failed: '82000000-0000-4000-8000-000000000003',
  review: '82000000-0000-4000-8000-000000000004',
  parsing: '82000000-0000-4000-8000-000000000005',
  uploaded: '82000000-0000-4000-8000-000000000006',
} as const

/** The category ids the tests name. */
export const CATEGORY_IDS = {
  groceries: '83000000-0000-4000-8000-000000000001',
  dining: '83000000-0000-4000-8000-000000000002',
  salary: '83000000-0000-4000-8000-000000000003',
} as const

/** Three categories. */
export const FINANCE_CATEGORIES: FinanceCategory[] = [
  {
    id: CATEGORY_IDS.groceries,
    name: 'Groceries',
    parentId: null,
    kind: 'spend',
    isSystem: true,
    createdAt: CREATED,
  },
  {
    id: CATEGORY_IDS.dining,
    name: 'Dining',
    parentId: null,
    kind: 'spend',
    isSystem: true,
    createdAt: CREATED,
  },
  {
    id: CATEGORY_IDS.salary,
    name: 'Salary',
    parentId: null,
    kind: 'income',
    isSystem: true,
    createdAt: CREATED,
  },
]

/** The transaction ids the tests name. */
export const TRANSACTION_IDS = {
  swiggy: '84000000-0000-4000-8000-000000000001',
  transfer: '84000000-0000-4000-8000-000000000002',
  salary: '84000000-0000-4000-8000-000000000003',
} as const

/**
 * One transaction row.
 * @param id - The transaction's id.
 * @param overrides - What differs from an uncategorised debit on the savings account.
 */
function testTransaction(
  id: string,
  overrides: Partial<FinanceTransaction> = {}
): FinanceTransaction {
  return {
    id,
    accountId: ACCOUNT_SAVINGS_ID,
    statementId: STATEMENT_IDS.imported,
    memberId: null,
    postedOn: '2026-11-10',
    postedAt: null,
    description: 'UPI-SWIGGY-ORDER 123',
    merchant: 'SWIGGY',
    amountMinor: 45050,
    direction: 'debit',
    reference: null,
    balanceMinor: null,
    isInternational: false,
    flags: [],
    transferGroupId: null,
    notTransfer: false,
    categoryId: null,
    categorySource: null,
    note: null,
    createdAt: '2026-11-11T00:00:00.000Z',
    updatedAt: '2026-11-11T00:00:00.000Z',
    ...overrides,
  }
}

/** An uncategorised debit, a transfer between the household's accounts, and a salary credit. */
export const FINANCE_TRANSACTIONS: FinanceTransaction[] = [
  testTransaction(TRANSACTION_IDS.swiggy),
  testTransaction(TRANSACTION_IDS.transfer, {
    description: 'NEFT TO CARD',
    merchant: 'OWN ACCOUNT',
    amountMinor: 1000000,
    flags: ['transfer'],
    transferGroupId: '85000000-0000-4000-8000-000000000001',
    postedOn: '2026-11-09',
  }),
  testTransaction(TRANSACTION_IDS.salary, {
    description: 'SALARY NOVEMBER',
    merchant: 'ACME PAYROLL',
    amountMinor: 12955690,
    direction: 'credit',
    categoryId: CATEGORY_IDS.salary,
    categorySource: 'rule',
    postedOn: '2026-11-01',
    memberId: MEMBER_ADA_ID,
  }),
]

/** A November summary: interest and fees are charged. */
export const FINANCE_SUMMARY: FinanceSummary = {
  incomeMinor: 12955690,
  spendMinor: 4550000,
  savingsMinor: 8405690,
  interestAndFeesMinor: 35000,
  byCategory: [
    { categoryId: CATEGORY_IDS.groceries, name: 'Groceries', amountMinor: 2500000 },
    { categoryId: CATEGORY_IDS.dining, name: 'Dining', amountMinor: 1550000 },
    { categoryId: null, name: null, amountMinor: 500000 },
  ],
  byMember: [
    { memberId: MEMBER_ADA_ID, name: 'Ada Lovelace', spendMinor: 3000000, incomeMinor: 12955690 },
    { memberId: null, name: null, spendMinor: 1550000, incomeMinor: 0 },
  ],
  byAccount: [
    {
      accountId: ACCOUNT_SAVINGS_ID,
      name: 'Salary account',
      kind: 'savings',
      spendMinor: 4550000,
      incomeMinor: 12955690,
    },
  ],
  byMonth: [
    { month: '2026-10', spendMinor: 3900000, incomeMinor: 12955690 },
    { month: '2026-11', spendMinor: 4550000, incomeMinor: 12955690 },
  ],
  topMerchants: [
    { merchant: 'BIGBASKET', amountMinor: 1800000, count: 6 },
    { merchant: 'SWIGGY', amountMinor: 900000, count: 14 },
  ],
}

/** A household with no broker account: what the Holdings page reads before any export. */
export const FINANCE_HOLDINGS_EMPTY: HoldingsView = {
  asOf: null,
  dates: [],
  accounts: [],
  totals: {
    equity: { investedMinor: 0, presentMinor: 0, pnlMinor: 0, pnlPct: 0 },
    mutual_funds: { investedMinor: 0, presentMinor: 0, pnlMinor: 0, pnlPct: 0 },
    total: { investedMinor: 0, presentMinor: 0, pnlMinor: 0, pnlPct: 0 },
  },
  rows: [],
}

/**
 * A month of budgets: one on pace, one over, one for a person. As of 30 Nov
 * 2026 the salary account's statements reach only 20 Nov (partial) and the
 * card's last statement ends in October (none for November).
 */
export const FINANCE_BUDGETS: BudgetsOverview = {
  month: '2026-11',
  dataThrough: [
    { accountId: ACCOUNT_SAVINGS_ID, name: 'Salary account', periodEnd: '2026-11-20' },
    { accountId: ACCOUNT_CARD_ID, name: 'Shopping card', periodEnd: '2026-10-25' },
  ],
  uncoveredAccountIds: [ACCOUNT_CARD_ID],
  partialAccountIds: [ACCOUNT_SAVINGS_ID],
  budgets: [
    {
      id: '84000000-0000-4000-8000-000000000001',
      categoryId: CATEGORY_IDS.groceries,
      categoryName: 'Groceries',
      memberId: null,
      memberName: null,
      amountMinor: 800000,
      warnPct: 80,
      spentMinor: 410000,
      remainingMinor: 390000,
      pct: 51.3,
      expectedByTodayMinor: 450000,
      threeMonthAverageMinor: 725000,
    },
    {
      id: '84000000-0000-4000-8000-000000000002',
      categoryId: CATEGORY_IDS.dining,
      categoryName: 'Dining',
      memberId: MEMBER_ADA_ID,
      memberName: 'Ada Lovelace',
      amountMinor: 600000,
      warnPct: 80,
      spentMinor: 740000,
      remainingMinor: -140000,
      pct: 123.3,
      expectedByTodayMinor: 400000,
      threeMonthAverageMinor: 550000,
    },
  ],
}

/**
 * One spend target that is behind, with interest charged, as the API answers
 * it on 30 Nov 2026 with the card's data through 25 Oct (projection from 26 Oct).
 */
export const FINANCE_SPEND_TARGETS: SpendTargetsView = {
  targets: [
    {
      id: '85000000-0000-4000-8000-000000000001',
      name: 'Card retention',
      accountId: ACCOUNT_CARD_ID,
      accountName: 'Shopping card',
      accountKind: 'credit_card',
      amountMinor: 100000000,
      startsOn: '2026-06-01',
      endsOn: '2027-05-31',
      excludedCategoryIds: [],
      spentMinor: 40000000,
      interestMinor: 125000,
      dataThrough: '2026-10-25',
      remainingMinor: 60000000,
      pct: 40,
      monthsLeft: 6.01,
      requiredMonthlyMinor: 9980328,
      recentMonthlyMinor: 7610000,
      projectedMinor: 94500000,
      status: 'behind',
      hasPeriodData: true,
      awaitingFinalStatement: false,
    },
  ],
}

/** The day `count` days after `day`, both `YYYY-MM-DD`. */
function dayAfter(day: string, count: number): string {
  const moved = new Date(`${day}T00:00:00Z`)
  moved.setUTCDate(moved.getUTCDate() + count)
  return moved.toISOString().slice(0, 10)
}

/**
 * The Salary account's forecast as the API answers on 30 Nov 2026 with the
 * last statement on 20 Nov: ₹1,20,000 then, rent out on 5 Dec, an estimated
 * card bill on 5 Jan, everyday spending of ₹2,000 a day (the stretch up to
 * today is estimated; heavier everyday spending crosses zero before the bill). With everyday spending the bill leaves the account
 * below zero; without it the account stays positive. Built by the same rules
 * as the engine, so the series, the events and the warning agree.
 */
export function salaryForecast(everydayDailyMinor = 200000): Forecast['accounts'][number] {
  const startOn = '2026-11-20'
  const startBalanceMinor = 12000000
  const planned: Omit<ForecastEvent, 'balanceAfterMinor'>[] = [
    {
      on: '2026-12-05',
      kind: 'expected',
      name: 'TEST RENT',
      itemId: '86000000-0000-4000-8000-000000000001',
      cardAccountId: null,
      direction: 'outflow',
      amountMinor: 2500000,
    },
    {
      on: '2027-01-05',
      kind: 'card_bill_estimate',
      name: 'Shopping card bill',
      itemId: null,
      cardAccountId: ACCOUNT_CARD_ID,
      direction: 'outflow',
      amountMinor: 4200000,
    },
  ]
  const days: ForecastDay[] = []
  const events: ForecastEvent[] = []
  let withEveryday = startBalanceMinor
  let without = startBalanceMinor
  for (let index = 0; index <= 90; index += 1) {
    const on = dayAfter(startOn, index)
    for (const event of planned.filter((candidate) => candidate.on === on)) {
      withEveryday -= event.amountMinor
      without -= event.amountMinor
      events.push({ ...event, balanceAfterMinor: withEveryday })
    }
    if (index > 0) withEveryday -= everydayDailyMinor
    days.push({ on, balanceMinor: withEveryday, balanceWithoutEverydayMinor: without })
  }
  const lowest = days.reduce((low, day) => (day.balanceMinor < low.balanceMinor ? day : low))
  const bill = events[1]!
  return {
    accountId: ACCOUNT_SAVINGS_ID,
    name: 'Salary account',
    startBalanceMinor,
    startOn,
    lowestMinor: lowest.balanceMinor,
    lowestOn: lowest.on,
    endMinor: days.at(-1)!.balanceMinor,
    everydayDailyMinor,
    everydayMonths: 3,
    days,
    events,
    warnings: [
      {
        kind: 'card_bill_not_covered',
        on: bill.on,
        amountMinor: bill.balanceAfterMinor,
        cardAccountId: ACCOUNT_CARD_ID,
      },
    ],
  }
}

/** `GET /finance/forecast`: one account with a bill it cannot cover, one card with no paying account. */
export const FINANCE_FORECAST: Forecast = {
  today: '2026-11-30',
  incomeStatus: 'ok',
  accounts: [salaryForecast()],
  unlinkedCards: [
    {
      accountId: '81000000-0000-4000-8000-000000000009',
      name: 'Spare card',
      reason: 'no_paying_account',
    },
  ],
  stale: [],
}

/** `GET /finance/expected-items`: a confirmed rent, a detected gym that waits for a person. */
export const FINANCE_EXPECTED_ITEMS: ExpectedItem[] = [
  {
    id: '86000000-0000-4000-8000-000000000001',
    accountId: ACCOUNT_SAVINGS_ID,
    accountName: 'Salary account',
    name: 'TEST RENT',
    direction: 'outflow',
    amountMinor: 2500000,
    schedule: { kind: 'monthly', day: 5 },
    startsOn: '2026-01-01',
    endsOn: null,
    categoryId: null,
    categoryName: null,
    matchMerchant: null,
    source: 'user',
    status: 'confirmed',
    nextOn: '2026-12-05',
  },
  {
    id: '86000000-0000-4000-8000-000000000002',
    accountId: ACCOUNT_SAVINGS_ID,
    accountName: 'Salary account',
    name: 'FAKESHOP GYM',
    direction: 'outflow',
    amountMinor: 150000,
    schedule: { kind: 'monthly', day: 3 },
    startsOn: '2026-12-03',
    endsOn: null,
    categoryId: null,
    categoryName: null,
    matchMerchant: 'FAKESHOP GYM',
    source: 'detected',
    status: 'suggested',
    nextOn: '2026-12-03',
  },
]
