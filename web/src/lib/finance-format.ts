/**
 * @file How the household finance pages show money and months. Amounts come
 * from the API as integer paise and are shown through `formatInr` only.
 */

/** Groups the digits of a whole number the Indian way: the last three, then pairs (`1,29,556`). */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits
  const head = digits.slice(0, -3).replaceAll(/\B(?=(\d{2})+(?!\d))/g, ',')
  return `${head},${digits.slice(-3)}`
}

/**
 * An amount of paise as rupees with Indian grouping and two decimals.
 * @param minor - Integer paise; negative for money out.
 * @returns "₹1,29,556.90"; "-₹0.01" for a negative amount.
 */
export function formatInr(minor: number): string {
  const sign = minor < 0 ? '-' : ''
  const absolute = Math.abs(Math.round(minor))
  const rupees = Math.floor(absolute / 100)
  const paise = String(absolute % 100).padStart(2, '0')
  return `${sign}₹${groupIndian(String(rupees))}.${paise}`
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/**
 * A `YYYY-MM` month as words.
 * @param month - From the summary's `byMonth`.
 * @returns "Nov 2026", or the input when it is not a month.
 */
export function monthLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month)
  const name = match === null ? undefined : MONTH_NAMES[Number(match[2]) - 1]
  return match === null || name === undefined ? month : `${name} ${match[1]}`
}

/**
 * An amount of paise shortened for a chart's axis: "₹1.3L", "₹2Cr", "₹950".
 * @param minor - Integer paise.
 * @returns The short form, whole rupees below a thousand.
 */
export function formatInrCompact(minor: number): string {
  const sign = minor < 0 ? '-' : ''
  const rupees = Math.abs(minor) / 100
  /** One decimal at most, with no trailing ".0". */
  const short = (value: number) => String(Math.round(value * 10) / 10)
  if (rupees >= 10_000_000) return `${sign}₹${short(rupees / 10_000_000)}Cr`
  if (rupees >= 100_000) return `${sign}₹${short(rupees / 100_000)}L`
  if (rupees >= 1000) return `${sign}₹${short(rupees / 1000)}K`
  return `${sign}₹${Math.round(rupees)}`
}
