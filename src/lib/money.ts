// Dollars and amounts, exactly. A value in dollars is a bigint of 10⁻¹⁸
// dollars, and a price is its digits and how many of them are decimals: token
// prices run from a hundred thousand dollars to a trillionth of a cent, so
// the scale isn't fixed. No floating point touches a value.

export const USD_DECIMALS = 18
const ONE_USD = 10n ** BigInt(USD_DECIMALS)
const CENT = ONE_USD / 100n

/** Dollars for one whole unit of an asset: digits / 10^scale. */
export type Price = { digits: bigint; scale: number }

/** A price from a decimal such as "1976.4994" or "3.7618e-6". Undefined for anything else, or below zero. */
export function parsePrice(text: string): Price | undefined {
  const parts = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/i.exec(text)
  if (!parts) return undefined
  const [, whole = '', fraction = '', exponent = '0'] = parts
  const digits = BigInt(whole + fraction)
  const scale = fraction.length - Number(exponent)
  return scale >= 0 ? { digits, scale } : { digits: digits * 10n ** BigInt(-scale), scale: 0 }
}

/** What an amount in the asset's smallest unit is worth, in 10⁻¹⁸ dollars, rounded down. */
export function valueOf(amount: bigint, decimals: number, price: Price): bigint {
  return (amount * price.digits * ONE_USD) / 10n ** BigInt(decimals + price.scale)
}

/** The price of one whole unit, in 10⁻¹⁸ dollars. */
export const perUnit = (price: Price): bigint => valueOf(1n, 0, price)

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+$)/g, ',')

function split(value: bigint, decimals: number): { whole: string; fraction: string } {
  const text = value.toString().padStart(decimals + 1, '0')
  return decimals === 0 ? { whole: text, fraction: '' } : { whole: text.slice(0, -decimals), fraction: text.slice(-decimals) }
}

const trimZeros = (fraction: string) => fraction.replace(/0+$/, '')

/** The exact decimal: 1500000 with 6 decimals is "1.5". For fields, never grouped or rounded. */
export function exact(value: bigint, decimals: number): string {
  const { whole, fraction } = split(value, decimals)
  const rest = trimZeros(fraction)
  return rest ? `${whole}.${rest}` : whole
}

/**
 * A short amount for a list: "8,250.4". It rounds down, so a balance is never
 * overstated, and one too small to show reads "<0.000001".
 */
export function shortAmount(value: bigint, decimals: number, digits = 6): string {
  const { whole, fraction } = split(value, decimals)
  // A big holding doesn't need six decimals: about eight figures in all, but at least two decimals.
  const kept = whole === '0' ? digits : Math.max(2, Math.min(digits, digits + 2 - whole.length))
  const rest = trimZeros(fraction.slice(0, kept))
  if (whole === '0' && !rest && value > 0n) return `<0.${'0'.repeat(kept - 1)}1`
  return rest ? `${group(whole)}.${rest}` : group(whole)
}

/** "$1,234.57", to the nearest cent. Something under half a cent reads "<$0.01", not zero. */
export function dollars(value: bigint): string {
  const cents = (value + CENT / 2n) / CENT
  if (cents === 0n && value > 0n) return '<$0.01'
  const { whole, fraction } = split(cents, 2)
  return `$${group(whole)}.${fraction}`
}

/** A unit price: to the cent from a dollar up, to four significant figures below, so a small one doesn't read as nothing. */
export function priceText(price: Price): string {
  if (price.digits === 0n) return '$0'
  const { whole, fraction } = split(price.digits, price.scale)
  if (whole !== '0') return dollars(perUnit(price))
  const keep = (/^0*/.exec(fraction)?.[0].length ?? 0) + 4
  if (fraction.length <= keep) return `$0.${trimZeros(fraction).padEnd(2, '0')}`
  const divisor = 10n ** BigInt(price.scale - keep)
  const rounded = split((price.digits + divisor / 2n) / divisor, keep)
  return `$${rounded.whole}.${trimZeros(rounded.fraction).padEnd(2, '0')}`
}

/** A part of a total in percent, to so many decimals: "33.3333". Null without a total. */
export function percent(part: bigint, total: bigint, decimals = 4): string | null {
  if (total <= 0n) return null
  return exact((part * 100n * 10n ** BigInt(decimals) + total / 2n) / total, decimals)
}

/** A share for a list: "33.3%", and "<0.1%" for one that's small but there. */
export function shareText(part: bigint, total: bigint): string {
  const share = percent(part, total, 1)
  return share === '0' && part > 0n ? '<0.1%' : share === null ? '' : `${share}%`
}
