/**
 * @file The rules every household starts with: the merchant patterns of
 * `prototype/categorise.py`, in its order (the first match wins), plus four
 * more. They read the normalised merchant, so a separator the narration
 * printed is a space here: `ATW-` and `EMI-` are word-bounded `ATW` and
 * `EMI`. The prototype's category names `Software, AI & cloud`, `Dining out
 * & drinks` and `Health & medical` are the household categories
 * `Software & cloud`, `Dining out` and `Medical`. Merchant patterns only;
 * no statement text lives here, and no pattern names a person, a locality or
 * a single local shop: those are a household's own rules to add.
 */

/**
 * One seeded rule; a seed rule is always a regular expression.
 */
export interface DefaultRule {
  pattern: string
  patternType: 'regex'
  category: string
}

/**
 * The rules as category and pattern, in the order they are tried.
 */
const RULES: readonly (readonly [category: string, pattern: string])[] = [
  ['Interest, fees & GST', String.raw`FINANCE CHARGE|^IGST|FCY MARKUP|DCC Transaction|LoungeFee`],
  ['Rent', 'PZRENT'],
  ['Bills & utilities', 'PZELECTRICITY|PZGAS|AIRTEL|PZRECHARGE|PZFASTAG|TransportComm|CBDT'],
  ['Health insurance', 'CARE HEALTH'],
  [
    'Software & cloud',
    'GOOGLE CLOUD|ANTHROPIC|CLAUDE|OPENAI|CURSOR|SQSP|CLOUDFLARE|PROTON|GOOGLE WORKSPACE|LINKEDIN|GITHUB|SHOPIFY|MEDIUM',
  ],
  ['Groceries', 'INSTAMART|BLINK|ZEPTO'],
  ['Food delivery', 'SWIGGY|BUNDL'],
  ['Travel', ' AZN | OMR |CLEARTRIP|AIRINDIA|CT FLIGHT|REDBUS|Makemytrip|ATLYS|HOTEL|RESORTS'],
  ['Fuel', 'PETRO|HPCL|HP PAY|SERVICE STATION|HINDUSTAN PE'],
  ['Car', 'AUTO SERVICE|AUTO DETAILING'],
  [
    'Entertainment & subscriptions',
    'NETFLIX|YOUTUBE|SPOTIFY|PLAYSTATION|APPLE|HOTSTAR|ZEEENT|GOOGLE PLAY|BOOKMYSHOW|CINEPOLIS|Delhi Press',
  ],
  ['Dining out', 'LIQUOR|SWEETS'],
  ['Shopping', 'WESTSIDE|ADITYA BIRLA|LIFE STYLE|SNITCH|FOREST ESS|Flipkart|Furlenco'],
  ['Medical', 'PHARMACY|HOSPITAL|CLINIC'],
  ['Personal care', 'SALON|URBANCLAP'],
  ['Cash withdrawal', String.raw`\bATW\b`],
  ['Investments', 'ZERODHA|INDIANCLEARINGCORP'],
  ['Loan EMI', String.raw`LOANCOLLECTION|(?:\b|_)EMI(?:\b|_)`],
]

/**
 * The seed rules, in the order they are tried.
 */
export const DEFAULT_RULES: readonly DefaultRule[] = RULES.map(
  ([category, pattern]): DefaultRule => ({ pattern, patternType: 'regex', category })
)
